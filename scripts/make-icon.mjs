// Renders media/icon.png (128×128) with a hand-written PNG encoder (node:zlib only).
// Run once with `node scripts/make-icon.mjs`; the PNG is committed.
import { mkdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const SIZE = 128;
const SAMPLES = 3;

function crc32(buffer) {
  if (!crc32.table) {
    crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crc32.table[n] = c;
    }
  }
  let crc = -1;
  for (const byte of buffer) {
    crc = crc32.table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function insideRoundedRect(x, y, left, top, size, radius) {
  const right = left + size - 1;
  const bottom = top + size - 1;
  if (x < left || x > right || y < top || y > bottom) {
    return false;
  }
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

/** Astroid-shaped four-point sparkle: |dx/a|^0.5 + |dy/b|^0.5 <= 1. */
function insideSparkle(x, y, cx, cy, a, b) {
  const dx = Math.abs(x - cx) / a;
  const dy = Math.abs(y - cy) / b;
  return Math.sqrt(dx) + Math.sqrt(dy) <= 1;
}

function pixel(x, y) {
  // Background gradient (violet → blue) inside a rounded square.
  const t = (x + y) / (2 * SIZE);
  const red = Math.round(124 + (37 - 124) * t);
  const green = Math.round(58 + (99 - 58) * t);
  const blue = Math.round(237 + (235 - 237) * t);
  if (insideSparkle(x, y, 64, 62, 40, 46) || insideSparkle(x, y, 101, 29, 12, 14)) {
    return [255, 255, 255, 255];
  }
  if (insideSparkle(x, y, 28, 101, 8, 9)) {
    return [235, 235, 255, 255];
  }
  return [red, green, blue, 255];
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  const row = y * (SIZE * 4 + 1);
  raw[row] = 0; // filter: none
  for (let x = 0; x < SIZE; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < SAMPLES; sy++) {
      for (let sx = 0; sx < SAMPLES; sx++) {
        const px = x + (sx + 0.5) / SAMPLES;
        const py = y + (sy + 0.5) / SAMPLES;
        if (!insideRoundedRect(px, py, 4, 4, SIZE - 8, 26)) {
          continue;
        }
        const [pr, pg, pb, pa] = pixel(px, py);
        r += pr * pa;
        g += pg * pa;
        b += pb * pa;
        a += pa;
      }
    }
    const offset = row + 1 + x * 4;
    if (a === 0) {
      raw[offset] = 0;
      raw[offset + 1] = 0;
      raw[offset + 2] = 0;
      raw[offset + 3] = 0;
    } else {
      raw[offset] = Math.round(r / a);
      raw[offset + 1] = Math.round(g / a);
      raw[offset + 2] = Math.round(b / a);
      raw[offset + 3] = Math.round(a / (SAMPLES * SAMPLES));
    }
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8; // bit depth
header[9] = 6; // RGBA
header[10] = 0;
header[11] = 0;
header[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, '..', 'media', 'icon.png');
mkdirSync(path.dirname(target), { recursive: true });
writeFileSync(target, png);
console.log(`Wrote ${target} (${png.length} bytes)`);
