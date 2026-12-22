#!/usr/bin/env node
/**
 * Zero-dependency RGBA PNG icon generator for PSNLX (Chrome/Firefox extension + PWA).
 * Renders crisp anti-aliased icons at exact pixel sizes: 16, 48, 128, 192, 512.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 48, 128, 192, 512];
const OUT_DIRS = [
  'packages/web/public/icons',
  'packages/extension/public/icons',
];

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function blend(dst, idx, r, g, b, a) {
  const alpha = clamp01(a);
  if (alpha <= 0) return;
  const da = dst[idx + 3] / 255;
  const outA = alpha + da * (1 - alpha);
  if (outA <= 0) return;
  dst[idx] = Math.round((r * alpha + dst[idx] * da * (1 - alpha)) / outA);
  dst[idx + 1] = Math.round((g * alpha + dst[idx + 1] * da * (1 - alpha)) / outA);
  dst[idx + 2] = Math.round((b * alpha + dst[idx + 2] * da * (1 - alpha)) / outA);
  dst[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.15 / size;
  const sub = size <= 48 ? 4 : 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ar = 0, ag = 0, ab = 0, aaSum = 0;
      for (let sy = 0; sy < sub; sy++) {
        for (let sx = 0; sx < sub; sx++) {
          const u = (x + (sx + 0.5) / sub) / size;
          const v = (y + (sy + 0.5) / sub) / size;

          // Rounded square badge
          const dBg = roundedRectSdf(u, v, 0.5, 0.5, 0.455, 0.455, 0.22);
          const bgCov = clamp01(0.5 - dBg / aa);
          if (bgCov <= 0) continue;

          // Deep cobalt to vibrant azure diagonal gradient
          const t = clamp01(u * 0.65 + v * 0.75);
          let r = 10 + t * 22;
          let g = 29 + t * 72;
          let b = 66 + t * 140;

          // Subtle top-left highlight glow
          const glow = Math.exp(-((u - 0.28) ** 2 + (v - 0.22) ** 2) * 7.5);
          r += glow * 28;
          g += glow * 76;
          b += glow * 110;

          // Inner subtle border ring
          const border = clamp01(1 - Math.abs(dBg + 0.018) / 0.014);
          r += border * 24;
          g += border * 52;
          b += border * 88;

          // Three stacked "library shelves / game cases" bars on the left-center
          const bar1 = roundedRectSdf(u, v, 0.37, 0.33, 0.17, 0.052, 0.025);
          const bar2 = roundedRectSdf(u, v, 0.37, 0.50, 0.17, 0.052, 0.025);
          const bar3 = roundedRectSdf(u, v, 0.33, 0.67, 0.13, 0.052, 0.025);

          // Crisp export arrow on the right (vertical stem + chevron + base tray)
          const stem = roundedRectSdf(u, v, 0.67, 0.45, 0.042, 0.16, 0.02);
          // Downward chevron centered at (0.67, 0.63)
          const du = Math.abs(u - 0.67);
          const chevronDist = Math.abs((v - 0.64) + du * 0.92) - 0.042;
          const chevronClip = Math.max(chevronDist, du - 0.155, 0.49 - v);
          const tray = roundedRectSdf(u, v, 0.67, 0.74, 0.145, 0.032, 0.018);

          const whiteShape = Math.min(bar1, bar2, bar3);
          const whiteCov = clamp01(0.5 - whiteShape / aa);

          const accentShape = Math.min(stem, chevronClip, tray);
          const accentCov = clamp01(0.5 - accentShape / aa);

          // Composite white library bars
          r = r * (1 - whiteCov) + 245 * whiteCov;
          g = g * (1 - whiteCov) + 249 * whiteCov;
          b = b * (1 - whiteCov) + 255 * whiteCov;

          // Composite bright cyan-sky export arrow
          r = r * (1 - accentCov) + 114 * accentCov;
          g = g * (1 - accentCov) + 214 * accentCov;
          b = b * (1 - accentCov) + 255 * accentCov;

          ar += clamp01(r / 255) * 255 * bgCov;
          ag += clamp01(g / 255) * 255 * bgCov;
          ab += clamp01(b / 255) * 255 * bgCov;
          aaSum += bgCov;
        }
      }

      const samples = sub * sub;
      const idx = (y * size + x) * 4;
      if (aaSum > 0) {
        blend(rgba, idx, ar / aaSum, ag / aaSum, ab / aaSum, aaSum / samples);
      }
    }
  }
  return encodePng(size, size, rgba);
}

for (const dir of OUT_DIRS) {
  fs.mkdirSync(dir, { recursive: true });
}

for (const size of SIZES) {
  const png = renderIcon(size);
  for (const dir of OUT_DIRS) {
    const file = path.join(dir, `icon-${size}.png`);
    fs.writeFileSync(file, png);
  }
  console.log(`Generated icon-${size}.png (${size}x${size}, ${png.length} bytes)`);
}
