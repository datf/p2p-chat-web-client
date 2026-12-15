import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Generates a deterministic ~248 KB PDF-like attachment buffer using a unique per-client seed
 * so SHA-256 FileIDs never collide across runs or peers (AGENTS.md §1).
 */
export function writeTripNotesFixture(outDir, seed = 'demo-alice-trip-notes-v1', targetBytes = 248 * 1024) {
	const filePath = path.join(outDir, 'trip-notes.pdf');
	const header = Buffer.from('%PDF-1.4\n% Cotilla Demo Fixture\n1 0 obj << /Type /Catalog >> endobj\n', 'utf8');
	const footer = Buffer.from('\n%%EOF\n', 'utf8');
	const bodyLen = Math.max(1024, targetBytes - header.length - footer.length);

	const chunks = [header];
	let produced = 0;
	let counter = 0;
	while (produced < bodyLen) {
		const block = crypto.createHash('sha256').update(`${seed}:${counter++}`).digest();
		const take = Math.min(block.length, bodyLen - produced);
		chunks.push(block.subarray(0, take));
		produced += take;
	}
	chunks.push(footer);
	fs.writeFileSync(filePath, Buffer.concat(chunks));
	return filePath;
}

/**
 * Generates a crisp 256x256 geometric SVG avatar for Maya, then renders it to PNG via
 * Chromium canvas inside a page so zero binary blobs are checked into git.
 */
export async function writeMayaAvatarPNG(page, outDir) {
	const outPath = path.join(outDir, 'maya-avatar.png');
	const base64Png = await page.evaluate(() => {
		const size = 256;
		const canvas = document.createElement('canvas');
		canvas.width = size;
		canvas.height = size;
		const ctx = canvas.getContext('2d');

		const grad = ctx.createLinearGradient(0, 0, size, size);
		grad.addColorStop(0, '#10b981');
		grad.addColorStop(1, '#6366f1');

		ctx.fillStyle = '#0f172a';
		ctx.fillRect(0, 0, size, size);

		ctx.beginPath();
		ctx.arc(size / 2, size / 2, size * 0.48, 0, Math.PI * 2);
		ctx.fillStyle = grad;
		ctx.fill();

		// Crisp white geometric diamond + inner circle
		ctx.strokeStyle = '#f8fafc';
		ctx.lineWidth = 14;
		ctx.beginPath();
		ctx.moveTo(size / 2, size * 0.2);
		ctx.lineTo(size * 0.8, size / 2);
		ctx.lineTo(size / 2, size * 0.8);
		ctx.lineTo(size * 0.2, size / 2);
		ctx.closePath();
		ctx.stroke();

		ctx.beginPath();
		ctx.arc(size / 2, size / 2, size * 0.11, 0, Math.PI * 2);
		ctx.fillStyle = '#f8fafc';
		ctx.fill();

		return canvas.toDataURL('image/png').split(',')[1];
	});
	fs.writeFileSync(outPath, Buffer.from(base64Png, 'base64'));
	return outPath;
}

/**
 * Installs a deterministic canvas-based getUserMedia override so Act 4's SFrame E2EE
 * video tiles render polished geometric portrait cards instead of Chromium beep-bars.
 */
export async function installSyntheticCamera(page, label, bgHex, accentHex, speaking = false) {
	await page.evaluateOnNewDocument(
		(lbl, bg, accent, isSpeaking) => {
			if (!navigator.mediaDevices) return;

			const makeStream = (wantVideo, wantAudio) => {
				const tracks = [];
				if (wantVideo) {
					const canvas = document.createElement('canvas');
					canvas.width = 640;
					canvas.height = 360;
					canvas.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:640px;height:360px;pointer-events:none;';
					(document.body || document.documentElement)?.appendChild(canvas);
					const ctx = canvas.getContext('2d');
					let tick = 0;

					const draw = () => {
						tick++;
						const w = canvas.width;
						const h = canvas.height;
						const cx = w / 2;
						const cy = h / 2;

						const grad = ctx.createLinearGradient(0, 0, 0, h);
						grad.addColorStop(0, bg);
						grad.addColorStop(1, '#0b1118');
						ctx.fillStyle = grad;
						ctx.fillRect(0, 0, w, h);

						// Soft radial ambient glow
						const rad = ctx.createRadialGradient(cx, cy, 10, cx, cy, 170);
						rad.addColorStop(0, accent + '44');
						rad.addColorStop(1, 'transparent');
						ctx.fillStyle = rad;
						ctx.fillRect(0, 0, w, h);

						// Animated concentric waveform rings
						const pulse = isSpeaking ? Math.sin(tick * 0.35) * 6 : Math.sin(tick * 0.12) * 2;
						for (const r of [78, 108, 138]) {
							ctx.beginPath();
							ctx.arc(cx, cy, r + pulse, 0, Math.PI * 2);
							ctx.strokeStyle = isSpeaking ? accent + '88' : accent + '38';
							ctx.lineWidth = isSpeaking ? 2.5 : 1.5;
							ctx.stroke();
						}

						// Minimal geometric portrait silhouette
						ctx.fillStyle = accent;
						ctx.beginPath();
						ctx.arc(cx, cy - 22, 34, 0, Math.PI * 2);
						ctx.fill();

						ctx.beginPath();
						ctx.ellipse(cx, cy + 56, 56, 40, 0, Math.PI, Math.PI * 2);
						ctx.fill();

						ctx.fillStyle = '#e2e8f0';
						ctx.font = '600 15px -apple-system, BlinkMacSystemFont, sans-serif';
						ctx.textAlign = 'center';
						ctx.fillText(lbl, cx, h - 22);
					};

					draw();
					const timer = setInterval(draw, 100);
					const vStream = canvas.captureStream(10);
					const vTrack = vStream.getVideoTracks()[0];
					const origStop = vTrack.stop.bind(vTrack);
					vTrack.stop = () => {
						clearInterval(timer);
						origStop();
					};
					tracks.push(vTrack);
				}

				if (wantAudio) {
					try {
						const AudioCtx = window.AudioContext || window.webkitAudioContext;
						const ac = new AudioCtx();
						const osc = ac.createOscillator();
						const gain = ac.createGain();
						gain.gain.value = 0.0001; // near-silent
						const dest = ac.createMediaStreamDestination();
						osc.connect(gain);
						gain.connect(dest);
						osc.start();
						const aTrack = dest.stream.getAudioTracks()[0];
						const origStop = aTrack.stop.bind(aTrack);
						aTrack.stop = () => {
							try {
								osc.stop();
								ac.close();
							} catch {}
							origStop();
						};
						tracks.push(aTrack);
					} catch {}
				}
				return new MediaStream(tracks);
			};

			navigator.mediaDevices.getUserMedia = async (constraints = { audio: true, video: true }) => {
				return makeStream(Boolean(constraints?.video), Boolean(constraints?.audio));
			};
			navigator.mediaDevices.enumerateDevices = async () => [
				{ deviceId: 'demo-mic', groupId: 'demo', kind: 'audioinput', label: 'Studio Mic (Demo)', toJSON() { return this; } },
				{ deviceId: 'demo-cam', groupId: 'demo', kind: 'videoinput', label: 'HD Camera (Demo)', toJSON() { return this; } },
				{ deviceId: 'demo-spk', groupId: 'demo', kind: 'audiooutput', label: 'Speakers (Demo)', toJSON() { return this; } }
			];
		},
		label,
		bgHex,
		accentHex,
		speaking
	);
}
