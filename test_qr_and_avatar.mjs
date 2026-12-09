import assert from 'node:assert/strict';
import { encodeQRMatrix, renderQRCodeSVG } from './src/lib/utils/qr.ts';
import { MAX_AVATAR_BYTES, validateAvatarBytes } from './src/lib/utils/avatar.ts';

// 1. QR matrix & SVG generation for a realistic ~320-byte pairing URI
const sampleUri =
	'cotilla-pair://v1/' +
	'eyJ2IjoxLCJyIjoic3luYy0wMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1Njc4OWFiY2RlZiIsImsiOiJBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBIiwibSI6ImFiY2RlZjAxMjM0NTY3ODkwMTIzNDU2Nzg5YWJjZGVmIiwidCI6InRva2VuMTIzNCIsImUiOjE3OTAwMDAwMDAwMDAsInMiOiJzaWcxMjM0In0';

const mat = encodeQRMatrix(sampleUri);
assert.ok(mat.size >= 21 && mat.size <= 81, `expected valid QR matrix size, got ${mat.size}`);
assert.equal(mat.modules.length, mat.size * mat.size);

const svg = renderQRCodeSVG(sampleUri);
assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
assert.ok(svg.includes('<path d="M'), 'SVG should contain dark module path');

// 1b. Real-length ~600-byte legacy JSON pairing URI must also encode cleanly (v17–v24 ECC-M)
const longUri = 'cotilla-pair://v1/' + 'A'.repeat(600);
const longMat = encodeQRMatrix(longUri);
assert.ok(longMat.size >= 85 && longMat.size <= 113, `expected v17-v24 QR size, got ${longMat.size}`);
assert.equal(longMat.modules.length, longMat.size * longMat.size);
const longSvg = renderQRCodeSVG(longUri);
assert.ok(longSvg.startsWith('<svg ') && longSvg.endsWith('</svg>'));

// 2. Oversized QR payload must throw cleanly
assert.throws(() => encodeQRMatrix('x'.repeat(2000)), /too large/);

// 3. Avatar validation enforces allowed MIMEs and 64 KB cap
validateAvatarBytes('image/webp', new Uint8Array(1024));
validateAvatarBytes('image/png', new Uint8Array(MAX_AVATAR_BYTES));
assert.throws(() => validateAvatarBytes('image/gif', new Uint8Array(100)), /Unsupported avatar MIME/);
assert.throws(() => validateAvatarBytes('image/png', new Uint8Array(0)), /between 1 and 65536/);
assert.throws(() => validateAvatarBytes('image/webp', new Uint8Array(MAX_AVATAR_BYTES + 1)), /between 1 and 65536/);

console.log('test_qr_and_avatar.mjs: ALL PASSED');
