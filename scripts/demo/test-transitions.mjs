import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

// Midpoints (in seconds) of the 7 frames in the 27s loop:
// f1: 0.0-4.5, f2: 4.5-7.0, f3: 7.0-9.5, f4: 9.5-14.0, f5: 14.0-21.0, f6: 21.0-23.5, f7: 23.5-27.0
const SAMPLE_TIMES_SEC = [1.0, 5.8, 8.3, 11.5, 16.5, 22.3, 25.3];

function resolveBrowserExecutable() {
	const envPath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_BIN;
	if (envPath && fs.existsSync(envPath)) return envPath;
	for (const c of [
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/usr/bin/google-chrome',
		'/opt/brave-bin/brave',
		'/usr/bin/brave'
	]) {
		if (fs.existsSync(c)) return c;
	}
	for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'brave']) {
		try {
			const out = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
			if (out && fs.existsSync(out)) return out;
		} catch {}
	}
	throw new Error('Chromium/Brave executable not found');
}

function startGitHubCSPServer(svgFiles) {
	return new Promise((resolve) => {
		const server = http.createServer((req, res) => {
			const u = new URL(req.url, 'http://127.0.0.1');
			const match = u.pathname.match(/^\/svg\/(\d+)\.svg$/);
			if (match) {
				const idx = Number(match[1]);
				const filePath = svgFiles[idx];
				if (!filePath || !fs.existsSync(filePath)) {
					res.writeHead(404);
					res.end('Not found');
					return;
				}
				// Exact GitHub CSP for rendered SVGs (data: images + inline style, zero scripts)
				res.writeHead(200, {
					'Content-Type': 'image/svg+xml; charset=utf-8',
					'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
				});
				res.end(fs.readFileSync(filePath));
				return;
			}
			if (u.pathname === '/preview') {
				const imgs = svgFiles
					.map((_, idx) => `<img id="demo-${idx}" src="/svg/${idx}.svg" width="1280" height="780" style="display:block;" />`)
					.join('\n');
				res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
				res.end(`<!doctype html><html><body style="margin:0;background:#0d1117;">${imgs}</body></html>`);
				return;
			}
			res.writeHead(404);
			res.end('Not found');
		});
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
		});
	});
}

async function main() {
	const svgPaths = process.argv.slice(2).map((p) => path.resolve(p));
	if (svgPaths.length === 0) {
		svgPaths.push(path.resolve(import.meta.dirname, '../../docs/demo.svg'));
	}

	const { server, baseUrl } = await startGitHubCSPServer(svgPaths);
	const browser = await puppeteer.launch({
		executablePath: resolveBrowserExecutable(),
		headless: 'new',
		defaultViewport: { width: 1280, height: 780, deviceScaleFactor: 1 },
		args: [
			'--no-sandbox',
			'--disable-setuid-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
			'--disable-background-timer-throttling',
			'--disable-backgrounding-occluded-windows',
			'--disable-renderer-backgrounding'
		]
	});

	try {
		// 1. Direct SVG CSS & reduced-motion assertion for each SVG
		for (let i = 0; i < svgPaths.length; i++) {
			const label = path.basename(path.dirname(path.dirname(svgPaths[i]))) + '/' + path.basename(svgPaths[i]);
			for (const mode of ['no-preference', 'reduce']) {
				const page = await browser.newPage();
				await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: mode }]);
				await page.goto(`${baseUrl}/svg/${i}.svg`, { waitUntil: 'load' });
				const check = await page.evaluate(() => {
					const matchesReduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
					const prog = document.querySelector('.progress-fill');
					const f1 = document.querySelector('.f1');
					return {
						matchesReduce,
						progAnim: prog ? getComputedStyle(prog).animationName : null,
						f1Anim: f1 ? getComputedStyle(f1).animationName : null,
						f1Timing: f1 ? getComputedStyle(f1).animationTimingFunction : null
					};
				});

				if (mode === 'reduce') {
					if (!check.matchesReduce) throw new Error(`${label}: failed to emulate prefers-reduced-motion: reduce`);
					if (check.progAnim !== 'none') throw new Error(`${label} [reduce]: progress-fill still animating (${check.progAnim})`);
					if (check.f1Anim !== 'show1') throw new Error(`${label} [reduce]: .f1 animation disabled (${check.f1Anim})`);
					if (!check.f1Timing.includes('steps(1')) {
						throw new Error(`${label} [reduce]: expected step-end timing, got ${check.f1Timing}`);
					}
				} else {
					if (check.matchesReduce) throw new Error(`${label}: failed to emulate prefers-reduced-motion: no-preference`);
					if (check.progAnim !== 'progress') throw new Error(`${label} [no-preference]: expected progress, got ${check.progAnim}`);
					if (check.f1Anim !== 'show1') throw new Error(`${label} [no-preference]: expected show1, got ${check.f1Anim}`);
				}
				console.log(`✓ [CSS] ${label} (${mode}): anim=${check.f1Anim} timing=${check.f1Timing} prog=${check.progAnim}`);
				await page.close();
			}
		}

		// 2. Real-time visual pixel-transition test inside <img src="/svg/i.svg"> under GitHub CSP
		// Launch one foreground headless browser window per mode so neither page is background-throttled.
		const totalHeight = 780 * svgPaths.length;
		const runMode = async (mode) => {
			const b = await puppeteer.launch({
				executablePath: resolveBrowserExecutable(),
				headless: 'new',
				defaultViewport: { width: 1280, height: totalHeight, deviceScaleFactor: 1 },
				args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
			});
			try {
				const page = await b.newPage();
				await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: mode }]);
				const t0 = Date.now();
				await page.goto(`${baseUrl}/preview`, { waitUntil: 'networkidle0' });

				const perSvgHashes = svgPaths.map(() => []);
				for (let sIdx = 0; sIdx < SAMPLE_TIMES_SEC.length; sIdx++) {
					const targetMs = SAMPLE_TIMES_SEC[sIdx] * 1000;
					const waitMs = targetMs - (Date.now() - t0);
					if (waitMs > 0) {
						await new Promise((r) => setTimeout(r, waitMs));
					}
					for (let i = 0; i < svgPaths.length; i++) {
						const el = await page.$(`#demo-${i}`);
						const buf = await el.screenshot({ type: 'png' });
						const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
						perSvgHashes[i].push(hash);
					}
					if (mode === 'no-preference') {
						console.log(`  sampled frame ${sIdx + 1}/7 at t=${((Date.now() - t0) / 1000).toFixed(1)}s`);
					}
				}

				for (let i = 0; i < svgPaths.length; i++) {
					const label = path.basename(path.dirname(path.dirname(svgPaths[i]))) + '/' + path.basename(svgPaths[i]);
					const hashes = perSvgHashes[i];
					const unique = new Set(hashes);
					if (unique.size !== 7) {
						throw new Error(
							`${label} [${mode}]: expected 7 visually distinct rendered frames inside <img>, got ${unique.size} (${hashes.join(', ')})`
						);
					}
					console.log(`✓ [IMG/CSP] ${label} (${mode}): 7/7 visually distinct frames rendered (${hashes.join(' -> ')})`);
				}
			} finally {
				await b.close();
			}
		};

		await Promise.all([runMode('no-preference'), runMode('reduce')]);
		console.log('\nALL VISUAL TRANSITION & GITHUB-CSP TESTS PASSED!');
	} finally {
		await browser.close();
		server.close();
	}
}

main().catch((err) => {
	console.error('Transition test failed:', err);
	process.exit(1);
});
