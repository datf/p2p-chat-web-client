/**
 * Compact zero-dependency QR Code (Byte mode, ECC Level M, Versions 1–24) SVG renderer
 * plus BarcodeDetector camera scanning wrapper with graceful fallback.
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
	let x = 1;
	for (let i = 0; i < 255; i++) {
		GF_EXP[i] = x;
		GF_LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
	return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
	let poly = new Uint8Array([1]);
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(poly.length + 1);
		const factor = GF_EXP[i];
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], factor);
		}
		poly = next;
	}
	return poly;
}

function rsEncode(data: Uint8Array, ecLen: number): Uint8Array {
	const gen = rsGeneratorPoly(ecLen);
	const res = new Uint8Array(ecLen);
	for (let i = 0; i < data.length; i++) {
		const factor = data[i] ^ res[0];
		res.copyWithin(0, 1);
		res[ecLen - 1] = 0;
		if (factor !== 0) {
			for (let j = 0; j < ecLen; j++) {
				res[j] ^= gfMul(gen[j + 1], factor);
			}
		}
	}
	return res;
}

// [totalDataBytes, ecBytesPerBlock, numBlocksGroup1, dataBytesGroup1, numBlocksGroup2, dataBytesGroup2] for ECC Level M, Versions 1..24
const ECC_M_TABLE: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
	[0, 0, 0, 0, 0, 0], // dummy v0
	[16, 10, 1, 16, 0, 0],
	[28, 16, 1, 28, 0, 0],
	[44, 26, 1, 44, 0, 0],
	[64, 18, 2, 32, 0, 0],
	[86, 24, 2, 43, 0, 0],
	[108, 16, 4, 27, 0, 0],
	[124, 18, 4, 31, 0, 0],
	[154, 22, 2, 38, 2, 39],
	[182, 22, 3, 36, 2, 37],
	[216, 26, 4, 43, 1, 44],
	[254, 30, 1, 50, 4, 51],
	[290, 22, 6, 36, 2, 37],
	[334, 22, 8, 37, 1, 38],
	[365, 24, 4, 40, 5, 41],
	[415, 24, 5, 41, 5, 42],
	[453, 28, 7, 45, 3, 46],
	[507, 28, 10, 46, 1, 47],
	[563, 26, 9, 43, 4, 44],
	[627, 26, 3, 44, 11, 45],
	[669, 26, 3, 41, 13, 42],
	[714, 26, 17, 42, 0, 0],
	[782, 28, 17, 46, 0, 0],
	[860, 28, 4, 47, 14, 48],
	[914, 28, 6, 45, 14, 46]
];

const ALIGNMENT_PATTERNS: ReadonlyArray<readonly number[]> = [
	[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
	[6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
	[6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66],
	[6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
	[6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
	[6, 28, 50, 72, 94], [6, 26, 50, 74, 98],
	[6, 30, 54, 78, 102], [6, 28, 54, 80, 106]
];

// Format info bits for ECC M (00) + mask 0..7, pre-masked with 0x5412
const FORMAT_BITS_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];

const VERSION_INFO_BITS: Record<number, number> = {
	7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3, 11: 0x0bbf6,
	12: 0x0c762, 13: 0x0d847, 14: 0x0e60d, 15: 0x0f928, 16: 0x10b78,
	17: 0x1145d, 18: 0x12a17, 19: 0x13532, 20: 0x149a6, 21: 0x15683,
	22: 0x168c9, 23: 0x177ec, 24: 0x18ec4
};

export interface QRMatrix {
	size: number;
	modules: Uint8Array; // 1 = dark, 0 = light, indexed [y * size + x]
}

export function encodeQRMatrix(text: string): QRMatrix {
	const bytes = new TextEncoder().encode(text);
	let ver = 0;
	for (let v = 1; v <= 24; v++) {
		const headerBits = v >= 10 ? 20 : 12; // 4-bit mode + 8/16-bit len
		const capBytes = ECC_M_TABLE[v][0];
		if (Math.ceil((headerBits + bytes.length * 8) / 8) <= capBytes) {
			ver = v;
			break;
		}
	}
	if (ver === 0) {
		throw new Error(`QR payload too large (${bytes.length} bytes > v24 ECC-M capacity)`);
	}

	const [totalData, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = ECC_M_TABLE[ver];
	const bitBuf: number[] = [];
	const pushBits = (val: number, len: number) => {
		for (let i = len - 1; i >= 0; i--) bitBuf.push((val >> i) & 1);
	};
	pushBits(0b0100, 4); // Byte mode
	pushBits(bytes.length, ver >= 10 ? 16 : 8);
	for (const b of bytes) pushBits(b, 8);
	const totalDataBits = totalData * 8;
	const termLen = Math.min(4, totalDataBits - bitBuf.length);
	for (let i = 0; i < termLen; i++) bitBuf.push(0);
	while (bitBuf.length % 8 !== 0) bitBuf.push(0);
	let padToggle = 0;
	while (bitBuf.length < totalDataBits) {
		pushBits(padToggle === 0 ? 0xec : 0x11, 8);
		padToggle ^= 1;
	}

	const dataBytes = new Uint8Array(totalData);
	for (let i = 0; i < totalData; i++) {
		let b = 0;
		for (let j = 0; j < 8; j++) b = (b << 1) | bitBuf[i * 8 + j];
		dataBytes[i] = b;
	}

	// Split into RS blocks & interleave
	const blocks: Uint8Array[] = [];
	const ecBlocks: Uint8Array[] = [];
	let offset = 0;
	for (let i = 0; i < g1Blocks; i++) {
		const blk = dataBytes.subarray(offset, offset + g1Data);
		blocks.push(blk);
		ecBlocks.push(rsEncode(blk, ecPerBlock));
		offset += g1Data;
	}
	for (let i = 0; i < g2Blocks; i++) {
		const blk = dataBytes.subarray(offset, offset + g2Data);
		blocks.push(blk);
		ecBlocks.push(rsEncode(blk, ecPerBlock));
		offset += g2Data;
	}

	const codewords: number[] = [];
	const maxDataLen = Math.max(g1Data, g2Data);
	for (let i = 0; i < maxDataLen; i++) {
		for (const blk of blocks) {
			if (i < blk.length) codewords.push(blk[i]);
		}
	}
	for (let i = 0; i < ecPerBlock; i++) {
		for (const ec of ecBlocks) codewords.push(ec[i]);
	}

	const size = ver * 4 + 17;
	const modules = new Uint8Array(size * size);
	const isFunc = new Uint8Array(size * size);
	const setFunc = (x: number, y: number, dark: boolean) => {
		if (x < 0 || y < 0 || x >= size || y >= size) return;
		modules[y * size + x] = dark ? 1 : 0;
		isFunc[y * size + x] = 1;
	};

	const drawFinder = (cx: number, cy: number) => {
		for (let dy = -4; dy <= 4; dy++) {
			for (let dx = -4; dx <= 4; dx++) {
				const d = Math.max(Math.abs(dx), Math.abs(dy));
				setFunc(cx + dx, cy + dy, d !== 2 && d !== 4);
			}
		}
	};
	drawFinder(3, 3);
	drawFinder(size - 4, 3);
	drawFinder(3, size - 4);

	for (let i = 8; i < size - 8; i++) {
		setFunc(i, 6, i % 2 === 0);
		setFunc(6, i, i % 2 === 0);
	}
	setFunc(8, size - 8, true);

	const alignPos = ALIGNMENT_PATTERNS[ver];
	for (const ay of alignPos) {
		for (const ax of alignPos) {
			if (isFunc[ay * size + ax]) continue;
			for (let dy = -2; dy <= 2; dy++) {
				for (let dx = -2; dx <= 2; dx++) {
					setFunc(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
				}
			}
		}
	}

	// Reserve format info areas
	for (let i = 0; i <= 8; i++) {
		if (!isFunc[8 * size + i]) isFunc[8 * size + i] = 1;
		if (!isFunc[i * size + 8]) isFunc[i * size + 8] = 1;
	}
	for (let i = 0; i < 8; i++) {
		isFunc[8 * size + (size - 1 - i)] = 1;
		isFunc[(size - 1 - i) * size + 8] = 1;
	}

	// Draw version info for v >= 7
	if (ver >= 7 && VERSION_INFO_BITS[ver] !== undefined) {
		const vBits = VERSION_INFO_BITS[ver];
		for (let i = 0; i < 18; i++) {
			const dark = ((vBits >> i) & 1) === 1;
			const a = size - 11 + (i % 3);
			const b = Math.floor(i / 3);
			setFunc(a, b, dark);
			setFunc(b, a, dark);
		}
	}

	// Place data bits in upward/downward 2-column zigzag with mask 0 ((x + y) % 2 === 0)
	let bitIdx = 0;
	const totalBits = codewords.length * 8;
	let upward = true;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let vert = 0; vert < size; vert++) {
			const y = upward ? size - 1 - vert : vert;
			for (let dx = 0; dx < 2; dx++) {
				const x = right - dx;
				if (isFunc[y * size + x]) continue;
				let bit = 0;
				if (bitIdx < totalBits) {
					bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
					bitIdx++;
				}
				const maskBit = (x + y) % 2 === 0 ? 1 : 0;
				modules[y * size + x] = bit ^ maskBit;
			}
		}
		upward = !upward;
	}

	// Write format bits for ECC M, mask 0
	const fmt = FORMAT_BITS_M[0];
	const fmtBit = (i: number) => ((fmt >> i) & 1) === 1;
	for (let i = 0; i <= 5; i++) setFunc(8, i, fmtBit(i));
	setFunc(8, 7, fmtBit(6));
	setFunc(8, 8, fmtBit(7));
	setFunc(7, 8, fmtBit(8));
	for (let i = 9; i < 15; i++) setFunc(14 - i, 8, fmtBit(i));
	for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, fmtBit(i));
	for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, fmtBit(i));

	return { size, modules };
}

export function renderQRCodeSVG(text: string, quietZone = 4): string {
	const { size, modules } = encodeQRMatrix(text);
	const total = size + quietZone * 2;
	let path = '';
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			if (modules[y * size + x]) {
				path += `M${x + quietZone},${y + quietZone}h1v1h-1z`;
			}
		}
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
}

export function supportsCameraQRScan(): boolean {
	return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}

export function scanQRCodeFromVideo(
	videoEl: HTMLVideoElement,
	opts?: { signal?: AbortSignal; intervalMs?: number }
): Promise<string | null> {
	if (!supportsCameraQRScan()) return Promise.resolve(null);
	const DetectorCtor = (window as any).BarcodeDetector;
	const detector = new DetectorCtor({ formats: ['qr_code'] });
	const intervalMs = opts?.intervalMs ?? 150;
	const signal = opts?.signal;

	return new Promise((resolve) => {
		let rafId: number | null = null;
		let lastCheck = 0;
		let busy = false;
		let done = false;

		const finish = (val: string | null) => {
			if (done) return;
			done = true;
			if (rafId !== null && typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
			signal?.removeEventListener('abort', onAbort);
			resolve(val);
		};

		const onAbort = () => finish(null);
		if (signal?.aborted) {
			finish(null);
			return;
		}
		signal?.addEventListener('abort', onAbort, { once: true });

		const step = (ts: number) => {
			if (done) return;
			if (!busy && ts - lastCheck >= intervalMs && videoEl.readyState >= 2) {
				busy = true;
				lastCheck = ts;
				detector
					.detect(videoEl)
					.then((results: any) => {
						if (done) return;
						if (Array.isArray(results) && results.length > 0 && results[0]?.rawValue) {
							finish(String(results[0].rawValue));
							return;
						}
						busy = false;
						rafId = requestAnimationFrame(step);
					})
					.catch(() => {
						busy = false;
						if (!done) rafId = requestAnimationFrame(step);
					});
				return;
			}
			rafId = requestAnimationFrame(step);
		};
		rafId = requestAnimationFrame(step);
	});
}
