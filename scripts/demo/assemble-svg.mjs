import fs from 'node:fs';
import path from 'node:path';

const TOTAL_SEC = 27.0;
const CROSSFADE_SEC = 0.35;

const STEP_PILLS = [
	{ act: 1, label: '1 Create', x: 40, w: 84 },
	{ act: 2, label: '2 Share', x: 132, w: 78 },
	{ act: 3, label: '3 Join', x: 218, w: 70 },
	{ act: 4, label: '4 Files & Calls', x: 296, w: 118 },
	{ act: 5, label: '5 Claim', x: 422, w: 78 }
];

function xmlEscape(str) {
	return String(str)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function pct(sec) {
	const v = Math.max(0, Math.min(100, (sec / TOTAL_SEC) * 100));
	return v.toFixed(2);
}

function buildKeyframesCSS(idx, startSec, endSec, isFirst, isLast) {
	const fadeInStart = pct(startSec);
	const fadeInEnd = pct(startSec + CROSSFADE_SEC);
	const fadeOutStart = pct(endSec);
	const fadeOutEnd = pct(endSec + CROSSFADE_SEC);

	if (isFirst) {
		return `    @keyframes show${idx} {
      0% { opacity: 1; }
      ${fadeOutStart}% { opacity: 1; }
      ${fadeOutEnd}% { opacity: 0; }
      98.70% { opacity: 0; }
      100% { opacity: 1; }
    }\n`;
	}
	if (isLast) {
		return `    @keyframes show${idx} {
      0% { opacity: 0; }
      ${fadeInStart}% { opacity: 0; }
      ${fadeInEnd}% { opacity: 1; }
      98.70% { opacity: 1; }
      100% { opacity: 0; }
    }\n`;
	}
	return `    @keyframes show${idx} {
      0% { opacity: 0; }
      ${fadeInStart}% { opacity: 0; }
      ${fadeInEnd}% { opacity: 1; }
      ${fadeOutStart}% { opacity: 1; }
      ${fadeOutEnd}% { opacity: 0; }
      100% { opacity: 0; }
    }\n`;
}

function main() {
	const rootDir = path.resolve(import.meta.dirname, '../..');
	const manifestPath = process.argv[2] || path.join(rootDir, 'docs/screenshots/manifest.json');
	const outPath = process.argv[3] || path.join(rootDir, 'docs/demo.svg');

	const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
	const frames = manifest.frames;
	if (!Array.isArray(frames) || frames.length !== 7) {
		throw new Error(`Expected 7 frames in ${manifestPath}, got ${frames?.length}`);
	}

	const lines = [];
	lines.push(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 780" width="1280" height="780" role="img" aria-label="Cotilla web client ephemeral end-to-end encrypted P2P chat walkthrough">'
	);
	lines.push('  <title>Cotilla Web Client — Ephemeral E2EE P2P Chat Demo</title>');
	lines.push(`  <defs>
    <clipPath id="viewport-clip">
      <rect x="40" y="76" width="1200" height="620" rx="12" />
    </clipPath>
    <linearGradient id="bg-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1118" />
      <stop offset="100%" stop-color="#111a24" />
    </linearGradient>
    <filter id="window-shadow" x="-5%" y="-5%" width="110%" height="110%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000000" flood-opacity="0.45" />
    </filter>
  </defs>
  <style>
    .frame { opacity: 0; }`);

	frames.forEach((fr, i) => {
		const idx = i + 1;
		lines.push(`    .f${idx} { animation: show${idx} ${TOTAL_SEC.toFixed(2)}s linear infinite; }`);
		lines.push(buildKeyframesCSS(idx, fr.startSec, fr.endSec, i === 0, i === frames.length - 1).trimEnd());
	});

	lines.push(`    .progress-fill {
      transform-origin: 40px 714px;
      animation: progress ${TOTAL_SEC.toFixed(2)}s linear infinite;
    }
    @keyframes progress {
      0% { transform: scaleX(0); }
      100% { transform: scaleX(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .frame { animation-timing-function: step-end !important; }
      .progress-fill { animation: none !important; opacity: 0.35; transform: scaleX(1); }
    }
  </style>

  <!-- Outer Dark Card Backdrop -->
  <rect width="1280" height="780" rx="20" fill="url(#bg-grad)" />

  <!-- Top Window Chrome -->
  <g filter="url(#window-shadow)">
    <rect x="40" y="34" width="1200" height="662" rx="14" fill="#0d141d" stroke="#223041" stroke-width="1.5" />
    <circle cx="64" cy="55" r="5.5" fill="#ff5f56" />
    <circle cx="82" cy="55" r="5.5" fill="#ffbd2e" />
    <circle cx="100" cy="55" r="5.5" fill="#27c93f" />
    <text x="640" y="59" text-anchor="middle" fill="#8fa3b8" font-size="13" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">Cotilla Web — End-to-End Encrypted P2P Burner Room</text>
    <rect x="1126" y="44" width="96" height="22" rx="11" fill="#112822" stroke="#4edea3" stroke-opacity="0.45" stroke-width="1" />
    <text x="1174" y="59" text-anchor="middle" fill="#4edea3" font-size="11" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif">MLS · SFrame</text>
  </g>

  <!-- Clipped App Screenshot Stack -->
  <g clip-path="url(#viewport-clip)">`);

	frames.forEach((fr, i) => {
		const idx = i + 1;
		let uri = fr.dataUri;
		if (!uri) {
			const imgPath = fr.webpPath && fs.existsSync(fr.webpPath) ? fr.webpPath : fr.pngPath;
			const mime = imgPath.endsWith('.webp') ? 'image/webp' : 'image/png';
			const b64 = fs.readFileSync(imgPath).toString('base64');
			uri = `data:${mime};base64,${b64}`;
		}
		lines.push(
			`    <image class="frame f${idx}" x="40" y="76" width="1200" height="620" preserveAspectRatio="xMidYMid slice" href="${uri}" />`
		);
	});
	lines.push('  </g>');

	lines.push(`
  <!-- Bottom Timeline Progress Bar -->
  <rect x="40" y="712" width="1200" height="4" rx="2" fill="#1e2a38" />
  <rect class="progress-fill" x="40" y="712" width="1200" height="4" rx="2" fill="#4edea3" />

  <!-- Step Pills & Synchronized Captions -->`);

	frames.forEach((fr, i) => {
		const idx = i + 1;
		lines.push(`  <g class="frame f${idx}">`);
		for (const pill of STEP_PILLS) {
			const active = pill.act === fr.actIndex;
			const fill = active ? '#133228' : '#16202c';
			const stroke = active ? '#4edea3' : '#253447';
			const txtColor = active ? '#4edea3' : '#8fa3b8';
			lines.push(
				`    <rect x="${pill.x}" y="730" width="${pill.w}" height="28" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="1" />`
			);
			lines.push(
				`    <text x="${pill.x + pill.w / 2}" y="748" text-anchor="middle" fill="${txtColor}" font-size="12" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif">${xmlEscape(pill.label)}</text>`
			);
		}
		lines.push(
			`    <text x="524" y="743" fill="#f1f5f9" font-size="15" font-weight="700" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif">${xmlEscape(fr.title)}</text>`
		);
		lines.push(
			`    <text x="524" y="762" fill="#94a3b8" font-size="13" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif">${xmlEscape(fr.subtitle)}</text>`
		);
		lines.push('  </g>');
	});

	lines.push('</svg>\n');
	fs.mkdirSync(path.dirname(outPath), { recursive: true });
	const content = lines.join('\n');
	fs.writeFileSync(outPath, content, 'utf8');
	console.log(`Assembled ${outPath} (${Buffer.byteLength(content)} bytes)`);
}

main();
