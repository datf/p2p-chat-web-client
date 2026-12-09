/**
 * Client-side avatar center-crop & resize utility.
 * Enforces max 256x256 dimensions and the 64 KB hard protocol cap.
 */

export const MAX_AVATAR_BYTES = 65536;
export const AVATAR_DIMENSION = 256;
export const ALLOWED_AVATAR_MIMES = new Set(['image/webp', 'image/png', 'image/jpeg']);

export interface ProcessedAvatar {
	mime: string;
	bytes: Uint8Array;
}

export function validateAvatarBytes(mime: string, bytes: Uint8Array): void {
	if (!ALLOWED_AVATAR_MIMES.has(mime)) {
		throw new Error(`Unsupported avatar MIME type: ${mime}`);
	}
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_AVATAR_BYTES) {
		throw new Error(`Avatar must be between 1 and ${MAX_AVATAR_BYTES} bytes (got ${bytes.byteLength})`);
	}
}

async function encodeCanvas(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Uint8Array | null> {
	return new Promise((resolve) => {
		canvas.toBlob(
			async (blob) => {
				if (!blob) {
					resolve(null);
					return;
				}
				const buf = await blob.arrayBuffer();
				resolve(new Uint8Array(buf));
			},
			mime,
			quality
		);
	});
}

export async function processAvatarFile(file: File | Blob): Promise<ProcessedAvatar> {
	const bitmap = await createImageBitmap(file);
	try {
		const canvas = document.createElement('canvas');
		canvas.width = AVATAR_DIMENSION;
		canvas.height = AVATAR_DIMENSION;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('Canvas 2D context unavailable');

		const side = Math.min(bitmap.width, bitmap.height);
		const sx = Math.floor((bitmap.width - side) / 2);
		const sy = Math.floor((bitmap.height - side) / 2);
		ctx.clearRect(0, 0, AVATAR_DIMENSION, AVATAR_DIMENSION);
		ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_DIMENSION, AVATAR_DIMENSION);

		// Step-down WebP quality first, then JPEG, then PNG fallback
		const attempts: Array<{ mime: string; quality?: number }> = [
			{ mime: 'image/webp', quality: 0.85 },
			{ mime: 'image/webp', quality: 0.7 },
			{ mime: 'image/webp', quality: 0.55 },
			{ mime: 'image/jpeg', quality: 0.75 },
			{ mime: 'image/jpeg', quality: 0.55 },
			{ mime: 'image/png' }
		];

		for (const att of attempts) {
			const bytes = await encodeCanvas(canvas, att.mime, att.quality);
			if (bytes && bytes.byteLength > 0 && bytes.byteLength <= MAX_AVATAR_BYTES) {
				return { mime: att.mime, bytes };
			}
		}
		throw new Error('Could not compress avatar under 64 KB limit');
	} finally {
		bitmap.close?.();
	}
}
