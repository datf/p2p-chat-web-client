import fs from 'node:fs';

const WARN_BYTES = 1_800_000;
const MAX_BYTES = 2_500_000;
const MIN_FRAME_BYTES = 5_000;

function fail(msg) {
	console.error(`SVG validation failed: ${msg}`);
	process.exit(1);
}

function main() {
	const svgPath = process.argv[2] || 'docs/demo.svg';
	if (!fs.existsSync(svgPath)) {
		fail(`file not found: ${svgPath}`);
	}

	const raw = fs.readFileSync(svgPath);
	if (raw.length > MAX_BYTES) {
		fail(`size ${raw.length} bytes exceeds hard limit ${MAX_BYTES} bytes`);
	}
	if (raw.length > WARN_BYTES) {
		console.warn(`WARNING: ${svgPath} is ${raw.length} bytes (target <= ${WARN_BYTES} bytes)`);
	}

	const text = raw.toString('utf8');
	const lower = text.toLowerCase();

	if (!/^<svg\b[^>]*\bviewBox="0 0 1280 780"/.test(text.trim())) {
		fail('root <svg> element must declare viewBox="0 0 1280 780"');
	}
	if (!text.trim().endsWith('</svg>')) {
		fail('document does not end with </svg>');
	}
	if (lower.includes('<script')) {
		fail('forbidden <script> tag detected');
	}
	if (lower.includes('javascript:')) {
		fail('forbidden javascript: URI detected');
	}
	if (/\bon[a-z]+\s*=/i.test(text)) {
		fail('forbidden inline event handler (on*=) detected');
	}
	if (/\burl\(\s*['"]?\s*(https?:|\/\/)/i.test(text)) {
		fail('forbidden external url(...) reference detected');
	}
	if (!lower.includes('prefers-reduced-motion')) {
		fail('missing prefers-reduced-motion accessibility fallback');
	}

	// Verify all href / xlink:href attributes are internal #id or embedded base64 webp/png.
	const hrefRe = /\b(?:xlink:)?href="([^"]*)"/g;
	let m;
	while ((m = hrefRe.exec(text)) !== null) {
		const val = m[1].trim();
		if (
			!val.startsWith('#') &&
			!val.startsWith('data:image/webp;base64,') &&
			!val.startsWith('data:image/png;base64,')
		) {
			fail(`forbidden href value: ${val.slice(0, 80)}`);
		}
	}

	// Verify exactly 7 <image ...> frames, each with > 5 KB decoded payload.
	const imageRe = /<image\b[^>]*\bhref="data:image\/(?:webp|png);base64,([^"]+)"[^>]*\/?>/g;
	let count = 0;
	while ((m = imageRe.exec(text)) !== null) {
		count++;
		const decoded = Buffer.from(m[1], 'base64');
		if (decoded.length < MIN_FRAME_BYTES) {
			fail(`frame #${count} decoded payload too small (${decoded.length} bytes < ${MIN_FRAME_BYTES})`);
		}
	}
	if (count !== 7) {
		fail(`expected exactly 7 embedded <image> frames, found ${count}`);
	}

	console.log(`OK: ${svgPath} (${raw.length} bytes, ${count} frames) passed all GitHub CSP & size checks.`);
}

main();
