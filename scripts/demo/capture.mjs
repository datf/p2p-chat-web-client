import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { writeTripNotesFixture, writeMayaAvatarPNG, installSyntheticCamera } from './fixtures.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');
const PORT = Number(process.env.DEMO_PORT || 18990);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const VIEWPORT = { width: 1200, height: 620, deviceScaleFactor: 1 };
const SHOTS_DIR = path.join(ROOT_DIR, 'docs/screenshots');

function findInPath(names) {
	for (const name of names) {
		try {
			const out = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
			if (out && fs.existsSync(out)) return out;
		} catch {}
	}
	return null;
}

function resolveServerBinary() {
	const candidates = [
		process.env.COTILLA_BIN,
		process.env.COTILLA_SERVER_BIN,
		path.resolve(ROOT_DIR, '../dist/bin/cotilla'),
		path.resolve(ROOT_DIR, '../dist/bin/cotilla-server'),
		path.resolve(ROOT_DIR, '../cotilla-protocol/dist/bin/cotilla'),
		path.resolve(ROOT_DIR, '../cotilla-protocol/dist/bin/cotilla-server'),
		path.resolve(ROOT_DIR, './dist/bin/cotilla-server')
	].filter(Boolean);
	for (const c of candidates) {
		if (fs.existsSync(c)) return c;
	}
	const inPath = findInPath(['cotilla', 'cotilla-server']);
	if (inPath) return inPath;
	throw new Error(
		'Could not find cotilla-server binary. Set COTILLA_BIN or build it with `make server` from cotilla-protocol.'
	);
}

function resolveBrowserExecutable() {
	const envPath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_BIN;
	if (envPath && fs.existsSync(envPath)) return envPath;
	const candidates = [
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/usr/bin/google-chrome',
		'/usr/bin/google-chrome-stable',
		'/opt/brave-bin/brave',
		'/usr/bin/brave',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/Applications/Chromium.app/Contents/MacOS/Chromium'
	];
	for (const c of candidates) {
		if (fs.existsSync(c)) return c;
	}
	const inPath = findInPath(['chromium', 'chromium-browser', 'google-chrome', 'brave']);
	if (inPath) return inPath;
	throw new Error(
		'Could not find Chromium/Chrome executable. Install chromium or set PUPPETEER_EXECUTABLE_PATH.'
	);
}

async function waitUntil(fn, timeoutMs, desc) {
	const deadline = Date.now() + timeoutMs;
	let lastErr = null;
	while (Date.now() < deadline) {
		try {
			const res = await fn();
			if (res) return res;
		} catch (e) {
			lastErr = e;
		}
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error(`Timed out waiting for ${desc}${lastErr ? ` (${lastErr.message})` : ''}`);
}

async function waitForServer(url, timeoutMs = 15000) {
	await waitUntil(async () => {
		const res = await fetch(url);
		return res.ok;
	}, timeoutMs, `HTTP server at ${url}`);
}

async function clickButtonByText(page, substring) {
	const clicked = await page.evaluate((sub) => {
		const btns = Array.from(document.querySelectorAll('button'));
		const target = btns.find((b) => !b.disabled && b.offsetParent !== null && (b.textContent || '').includes(sub));
		if (!target) return false;
		target.click();
		return true;
	}, substring);
	if (!clicked) {
		throw new Error(`Button containing "${substring}" not found or disabled`);
	}
}

async function measureByText(page, selector, substring, pad = 6) {
	const box = await page.evaluate(
		(sel, sub, p) => {
			const els = Array.from(document.querySelectorAll(sel));
			const maxArea = window.innerWidth * window.innerHeight * 0.75;
			let best = null;
			let bestArea = Infinity;
			for (const e of els) {
				if (e.offsetParent === null) continue;
				if (sub && !(e.textContent || '').includes(sub)) continue;
				const r = e.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) continue;
				const area = r.width * r.height;
				if (area > maxArea) continue;
				if (area < bestArea) {
					bestArea = area;
					best = r;
				}
			}
			if (!best) return null;
			const x = Math.max(0, best.left - p);
			const y = Math.max(0, best.top - p);
			const w = Math.min(window.innerWidth - x, best.width + p * 2);
			const h = Math.min(window.innerHeight - y, best.height + p * 2);
			return { x, y, w, h };
		},
		selector,
		substring,
		pad
	);
	return box;
}

async function captureFrame(page, meta) {
	const pngPath = path.join(SHOTS_DIR, `${meta.id}.png`);
	const webpPath = path.join(SHOTS_DIR, `${meta.id}.webp`);
	await page.screenshot({ path: pngPath, type: 'png' });
	const webpBuf = await page.screenshot({ type: 'webp', quality: 82 });
	fs.writeFileSync(webpPath, webpBuf);
	return {
		...meta,
		pngPath,
		webpPath,
		dataUri: `data:image/webp;base64,${Buffer.from(webpBuf).toString('base64')}`
	};
}

async function main() {
	const buildDir = path.join(ROOT_DIR, 'build');
	if (!fs.existsSync(path.join(buildDir, 'index.html'))) {
		throw new Error(`Missing Svelte build at ${buildDir}. Run \`pnpm run build\` first.`);
	}

	fs.mkdirSync(SHOTS_DIR, { recursive: true });
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cotilla-web-demo-'));
	const tripNotesPath = writeTripNotesFixture(tmpDir, 'demo-alice-trip-notes-v1', 248 * 1024);

	const serverBin = resolveServerBinary();
	const browserExec = resolveBrowserExecutable();
	console.log(`[demo] Server: ${serverBin}`);
	console.log(`[demo] Browser: ${browserExec}`);

	const serverProc = spawn(serverBin, ['-addr', `127.0.0.1:${PORT}`, '-web', buildDir], {
		env: { ...process.env, COTILLA_STUN: '' },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	serverProc.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

	let browser = null;
	try {
		await waitForServer(`${BASE_URL}/`);

		browser = await puppeteer.launch({
			executablePath: browserExec,
			headless: 'new',
			defaultViewport: VIEWPORT,
			args: [
				'--no-sandbox',
				'--disable-setuid-sandbox',
				'--disable-dev-shm-usage',
				'--disable-gpu',
				'--autoplay-policy=no-user-gesture-required',
				`--unsafely-treat-insecure-origin-as-secure=${BASE_URL}`,
				'--use-fake-ui-for-media-stream',
				'--use-fake-device-for-media-stream',
				'--disable-background-timer-throttling',
				'--disable-backgrounding-occluded-windows',
				'--disable-renderer-backgrounding'
			]
		});

		const openPeer = async (label, bg, accent, speaking) => {
			const ctx = await browser.createBrowserContext();
			await ctx.overridePermissions(BASE_URL, ['clipboard-read', 'clipboard-write', 'microphone', 'camera']);
			const page = await ctx.newPage();
			await page.setViewport(VIEWPORT);
			await installSyntheticCamera(page, label, bg, accent, speaking);
			page.on('pageerror', (err) => console.error(`[${label} pageerror]`, err.message));
			page.on('console', (msg) => {
				if (msg.type() === 'error') console.error(`[${label} console.error]`, msg.text());
			});
			await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle0' });
			await waitUntil(
				() => page.evaluate(() => document.body.innerText.includes('ONLINE')),
				20000,
				`${label} ONLINE badge`
			);
			return { ctx, page };
		};

		const frames = [];

		// ---------------------------------------------------------------------
		// Frame 1 (Act 1): WelcomeView with "Weekend Plan" filled in
		// ---------------------------------------------------------------------
		console.log('[demo] Act 1: Opening Alice on WelcomeView...');
		const alice = await openPeer('Alice', '#162c46', '#4edea3', false);
		await alice.page.type('input[placeholder="Optional room name"]', 'Weekend Plan');
		await alice.page.type('input[placeholder="Optional description"]', 'Trip notes & encrypted weekend hangout');
		await new Promise((r) => setTimeout(r, 250));

		const f1Callout = await measureByText(alice.page, 'button', 'Create Burner Room', 6);
		frames.push(
			await captureFrame(alice.page, {
				id: '01-welcome-create',
				actIndex: 1,
				startSec: 0.0,
				endSec: 4.5,
				title: '1. Create a burner room',
				subtitle: 'No signup. No server database.',
				callout: f1Callout
			})
		);

		// ---------------------------------------------------------------------
		// Frame 2 (Act 2a): Newly created #Weekend Plan + E2EE Notice
		// ---------------------------------------------------------------------
		console.log('[demo] Act 2a: Creating burner room...');
		await clickButtonByText(alice.page, 'Create Burner Room');
		await waitUntil(
			() => alice.page.evaluate(() => document.body.innerText.includes('Ephemeral End-to-End Encryption')),
			15000,
			'E2EE notice in room'
		);
		await new Promise((r) => setTimeout(r, 400));

		const f2Callout = await measureByText(alice.page, 'div', 'Ephemeral End-to-End Encryption', 4);
		frames.push(
			await captureFrame(alice.page, {
				id: '02-chat-e2ee',
				actIndex: 2,
				startSec: 4.5,
				endSec: 7.0,
				title: '2. Encrypted & ephemeral',
				subtitle: 'Forward-secret MLS keys live only in RAM.',
				callout: f2Callout
			})
		);

		// ---------------------------------------------------------------------
		// Frame 3 (Act 2b): Trigger Invite -> Copied toast + signed URL
		// ---------------------------------------------------------------------
		console.log('[demo] Act 2b: Copying signed invite link...');
		await clickButtonByText(alice.page, 'Invite');
		await waitUntil(
			() => alice.page.evaluate(() => document.body.innerText.includes('Copied')),
			8000,
			'Invite Copied state'
		);
		const inviteLink = await alice.page.evaluate(async () => {
			try {
				const txt = await navigator.clipboard.readText();
				if (txt && txt.includes('#room=')) return txt;
			} catch {}
			return window.location.href;
		});
		if (!inviteLink || !inviteLink.includes('#room=')) {
			throw new Error(`Failed to capture signed invite link, got: ${inviteLink}`);
		}
		await new Promise((r) => setTimeout(r, 200));

		const f3Callout = await measureByText(alice.page, 'button', 'Copied', 6);
		frames.push(
			await captureFrame(alice.page, {
				id: '03-share-invite',
				actIndex: 2,
				startSec: 7.0,
				endSec: 9.5,
				title: '2. Share a signed invite',
				subtitle: 'Keys stay in the URL fragment, never sent to servers.',
				callout: f3Callout
			})
		);

		// ---------------------------------------------------------------------
		// Frame 4 (Act 3): Second peer (Bob) pasting signed invite link
		// ---------------------------------------------------------------------
		console.log('[demo] Act 3: Opening Bob & Charlie (3-peer mesh)...');
		const bob = await openPeer('Bob', '#1e1b4b', '#818cf8', true);
		const charlie = await openPeer('Charlie', '#2b1e3a', '#f472b6', false);

		await bob.page.type('input[placeholder*="Paste room link"]', inviteLink);
		await new Promise((r) => setTimeout(r, 250));

		const f4Callout = await measureByText(bob.page, 'button', 'Connect', 6);
		frames.push(
			await captureFrame(bob.page, {
				id: '04-join-invite',
				actIndex: 3,
				startSec: 9.5,
				endSec: 14.0,
				title: '3. Join with one link',
				subtitle: 'Direct WebRTC mesh connects peer-to-peer.',
				callout: f4Callout
			})
		);

		// Connect Bob and Charlie into the 3-peer mesh
		await clickButtonByText(bob.page, 'Connect');
		await charlie.page.type('input[placeholder*="Paste room link"]', inviteLink);
		await clickButtonByText(charlie.page, 'Connect');

		await waitUntil(
			() =>
				alice.page.evaluate(() => {
					const m = document.body.innerText.match(/(\d+)\s+online/);
					return m && Number(m[1]) >= 2;
				}),
			25000,
			'3-peer mesh convergence (2+ peers online)'
		);
		await new Promise((r) => setTimeout(r, 800));

		// ---------------------------------------------------------------------
		// Frame 5 (Act 4): On-demand P2P attachment + SFrame E2EE Video Call
		// ---------------------------------------------------------------------
		console.log('[demo] Act 4: Sending chat, trip-notes.pdf attachment, and starting SFrame E2EE call...');
		const sendChat = async (p, text) => {
			await p.click('#chat-composer-input');
			await p.type('#chat-composer-input', text);
			await p.keyboard.press('Enter');
		};

		await sendChat(alice.page, 'Hey everyone — room is live!');
		await new Promise((r) => setTimeout(r, 300));
		await sendChat(alice.page, 'downloads come straight from my machine without intermediary servers');
		await new Promise((r) => setTimeout(r, 300));

		const fileInput = await alice.page.$('input[type="file"]');
		await fileInput.uploadFile(tripNotesPath);

		await waitUntil(
			() =>
				bob.page.evaluate(
					() =>
						document.body.innerText.includes('trip-notes.pdf') &&
						document.body.innerText.includes('Download') &&
						document.body.innerText.includes('downloads come straight from my machine without intermediary servers')
				),
			20000,
			'Bob receiving on-demand trip-notes.pdf card'
		);

		await sendChat(charlie.page, 'Got the link — hopping into the encrypted call now!');
		await new Promise((r) => setTimeout(r, 400));

		// Join SFrame E2EE call on Alice, Bob & Charlie and enable cameras
		const joinCallWithCam = async (p) => {
			await clickButtonByText(p, 'Group Call');
			await waitUntil(
				() => p.evaluate(() => Boolean(document.querySelector('button[title="Turn On Camera"], button[title="Turn Off Camera"]'))),
				15000,
				'MediaStage call controls'
			);
			const turnOnBtn = await p.$('button[title="Turn On Camera"]');
			if (turnOnBtn) {
				await turnOnBtn.click();
			}
			const enableMicBtn = await p.$('button[title="Enable Microphone"]');
			if (enableMicBtn) {
				await enableMicBtn.click();
			}
		};

		await joinCallWithCam(alice.page);
		await joinCallWithCam(bob.page);
		await joinCallWithCam(charlie.page);
		await waitUntil(
			() =>
				bob.page.evaluate(() => {
					const vids = Array.from(document.querySelectorAll('video'));
					return vids.filter((v) => v.videoWidth > 0).length >= 2;
				}),
			20000,
			'live SFrame E2EE video frames rendering (2+ tiles)'
		);
		await new Promise((r) => setTimeout(r, 700));

		const f5Callout = await measureByText(bob.page, 'div, span', 'Encrypted E2E', 6);
		frames.push(
			await captureFrame(bob.page, {
				id: '05-attachments-call',
				actIndex: 4,
				startSec: 14.0,
				endSec: 21.0,
				title: '4. Direct files & E2EE calls',
				subtitle: 'On-demand P2P downloads and SFrame-encrypted A/V.',
				callout: f5Callout
			})
		);

		// ---------------------------------------------------------------------
		// Frame 6 (Act 5a): Return to chat showing on-demand attachment + temp hex handles
		// ---------------------------------------------------------------------
		console.log('[demo] Act 5a: Capturing ephemeral hex handles & on-demand attachment card...');
		await clickButtonByText(bob.page, 'Weekend Plan');
		await waitUntil(
			() => bob.page.evaluate(() => document.body.innerText.includes('trip-notes.pdf')),
			8000,
			'Bob back in ChatFeed'
		);
		await new Promise((r) => setTimeout(r, 400));

		const f6Callout = await measureByText(bob.page, '[data-msg-id]', 'downloads come straight', 4);
		frames.push(
			await captureFrame(bob.page, {
				id: '06-temp-names',
				actIndex: 5,
				startSec: 21.0,
				endSec: 23.5,
				title: '5. Stay anonymous — or claim an identity',
				subtitle: 'Start with temp keys; upgrade anytime.',
				callout: f6Callout
			})
		);

		// ---------------------------------------------------------------------
		// Frame 7 (Act 5b): Alice claims account -> Maya + geometric avatar -> live update on Bob
		// ---------------------------------------------------------------------
		console.log('[demo] Act 5b: Alice claiming account as Maya with avatar...');
		const avatarPath = await writeMayaAvatarPNG(alice.page, tmpDir);

		// Open Settings -> Accounts tab
		await alice.page.click('button[aria-label="Device settings"]');
		await waitUntil(
			() => alice.page.evaluate(() => document.body.innerText.includes('Preferences')),
			5000,
			'Settings modal'
		);
		await clickButtonByText(alice.page, 'Accounts');
		await waitUntil(
			() => alice.page.evaluate(() => document.body.innerText.includes('Claim Account')),
			5000,
			'Claim Account button'
		);
		await clickButtonByText(alice.page, 'Claim Account');
		await waitUntil(
			() => alice.page.evaluate(() => document.body.innerText.includes('I have saved it')),
			10000,
			'24-word recovery phrase banner'
		);
		await clickButtonByText(alice.page, 'I have saved it');

		// Set Display Name to Maya & upload geometric avatar
		await alice.page.click('#acct-display-name', { clickCount: 3 });
		await alice.page.type('#acct-display-name', 'Maya');
		await clickButtonByText(alice.page, 'Save Profile');
		await new Promise((r) => setTimeout(r, 400));

		const avatarInput = await alice.page.$('input[type="file"][accept="image/*"]');
		if (avatarInput) {
			await avatarInput.uploadFile(avatarPath);
			await new Promise((r) => setTimeout(r, 600));
		}

		// Close Settings modal
		await alice.page.keyboard.press('Escape');
		await new Promise((r) => setTimeout(r, 300));
		// Switch Alice back to chat and send follow-up message
		await clickButtonByText(alice.page, 'Weekend Plan');
		await new Promise((r) => setTimeout(r, 300));
		await sendChat(alice.page, 'Just claimed my account — name & avatar updated live!');

		// Wait for Maya + Claimed to propagate to Bob's chat feed
		await waitUntil(
			() =>
				bob.page.evaluate(
					() =>
						document.body.innerText.includes('Maya') &&
						document.body.innerText.includes('Just claimed my account')
				),
			15000,
			'Bob seeing Maya claimed identity update'
		);
		await new Promise((r) => setTimeout(r, 500));

		const f7Callout = await measureByText(bob.page, '[data-author-name="Maya"]', 'Just claimed my account', 4);
		frames.push(
			await captureFrame(bob.page, {
				id: '07-claimed-updated',
				actIndex: 5,
				startSec: 23.5,
				endSec: 27.0,
				title: '5. Instant identity upgrade',
				subtitle: 'Name and avatar update live across the room.',
				callout: f7Callout
			})
		);

		const manifestPath = path.join(SHOTS_DIR, 'manifest.json');
		fs.writeFileSync(
			manifestPath,
			JSON.stringify({ generatedAt: new Date().toISOString(), viewport: VIEWPORT, frames }, null, 2),
			'utf8'
		);
		console.log(`[demo] Wrote ${frames.length} frames and manifest to ${manifestPath}`);
	} finally {
		if (browser) {
			await browser.close().catch(() => {});
		}
		serverProc.kill('SIGTERM');
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error('[demo] Capture failed:', err);
	process.exit(1);
});
