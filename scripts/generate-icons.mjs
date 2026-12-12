#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const rootDir = process.cwd();
const buildDir = path.join(rootDir, 'build');
const iconsPngDir = path.join(buildDir, 'icons', 'png');
const iconsWinDir = path.join(buildDir, 'icons', 'win');
const srcAssetsDir = path.join(rootDir, 'src', 'assets');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(iconsPngDir, { recursive: true });
fs.mkdirSync(iconsWinDir, { recursive: true });

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Signed distance to rounded box centered at (0,0) with half-extents (bx, by) and corner radius r
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

// Alpha-over blend (premultiplied straight alpha)
function blendOver(dst, sr, sg, sb, sa) {
  if (sa <= 0) return dst;
  const a = Math.max(0, Math.min(1, sa));
  const da = dst[3];
  const outA = a + da * (1 - a);
  if (outA <= 0) return [0, 0, 0, 0];
  const r = (sr * a + dst[0] * da * (1 - a)) / outA;
  const g = (sg * a + dst[1] * da * (1 - a)) / outA;
  const b = (sb * a + dst[2] * da * (1 - a)) / outA;
  return [r, g, b, outA];
}

// Evaluate normalized coordinates u, v in [-0.5, 0.5]
function sampleIconPixel(nx, ny, pixelScale) {
  // Subtle margin so Windows taskbar icon never clips at outer corners (4% inset)
  const halfExtent = 0.455;
  const cornerRadius = 0.118;
  const boxDist = sdRoundedBox(nx, ny, halfExtent, halfExtent, cornerRadius);
  const aa = 0.8 * pixelScale;

  const bgAlpha = 1 - smoothstep(-aa, aa, boxDist);
  if (bgAlpha <= 0) {
    return [0, 0, 0, 0];
  }

  // Rich indigo-purple vertical gradient matching Lapwork brand badge
  const gradT = Math.max(0, Math.min(1, (ny + halfExtent) / (2 * halfExtent)));
  let r = 82 * (1 - gradT) + 56 * gradT;
  let g = 68 * (1 - gradT) + 43 * gradT;
  let b = 216 * (1 - gradT) + 178 * gradT;

  // Subtle top highlight edge inside rounded rect
  const specular =
    Math.exp(-Math.max(0, -boxDist) / (0.045)) *
    Math.max(0, 1 - gradT * 2.2) *
    0.18;
  r = Math.min(255, r + specular * 180);
  g = Math.min(255, g + specular * 180);
  b = Math.min(255, b + specular * 255);

  let col = [r, g, b, bgAlpha];

  // Stopwatch geometry centered slightly lower so crown balances visually
  const cx = 0;
  const cy = 0.036;
  const ringRadius = 0.232;
  const ringHalfWidth = 0.038;

  // 1. Crown stem
  const stemDist = sdRoundedBox(nx - cx, ny - (cy - ringRadius - 0.032), 0.022, 0.042, 0.008);
  const stemAlpha = (1 - smoothstep(-aa, aa, stemDist)) * bgAlpha;
  col = blendOver(col, 255, 255, 255, stemAlpha);

  // 2. Crown top horizontal pill cap
  const capDist = sdRoundedBox(nx - cx, ny - (cy - ringRadius - 0.072), 0.068, 0.023, 0.015);
  const capAlpha = (1 - smoothstep(-aa, aa, capDist)) * bgAlpha;
  col = blendOver(col, 255, 255, 255, capAlpha);

  // 3. White stopwatch ring with clean gap on the right (around angle 0 deg / +X)
  const dx = nx - cx;
  const dy = ny - cy;
  const rad = Math.hypot(dx, dy);
  const ringDist = Math.abs(rad - ringRadius) - ringHalfWidth;

  // Gap angular half-width (~26 degrees, with rounded cap ends)
  const angle = Math.atan2(dy, dx);
  const gapAngle = 0.43; // radians (~24.6 deg)
  let finalRingDist = ringDist;
  if (Math.abs(angle) < gapAngle) {
    // Rounded end caps at +gapAngle and -gapAngle
    const cap1x = ringRadius * Math.cos(gapAngle);
    const cap1y = ringRadius * Math.sin(gapAngle);
    const cap2x = ringRadius * Math.cos(-gapAngle);
    const cap2y = ringRadius * Math.sin(-gapAngle);
    const dCap1 = Math.hypot(dx - cap1x, dy - cap1y) - ringHalfWidth;
    const dCap2 = Math.hypot(dx - cap2x, dy - cap2y) - ringHalfWidth;
    finalRingDist = Math.min(dCap1, dCap2);
  }

  const ringAlpha = (1 - smoothstep(-aa, aa, finalRingDist)) * bgAlpha;
  col = blendOver(col, 255, 255, 255, ringAlpha);

  // 4. Crisp orange accent dot centered right in the 3 o'clock opening
  const dotX = cx + ringRadius + 0.004;
  const dotY = cy;
  const dotRadius = 0.046;
  const dotDist = Math.hypot(nx - dotX, ny - dotY) - dotRadius;
  const dotAlpha = (1 - smoothstep(-aa, aa, dotDist)) * bgAlpha;
  col = blendOver(col, 249, 115, 22, dotAlpha);

  return col;
}

function renderRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = size <= 48 ? 5 : 3; // high supersampling on small icon sizes
  const ssCount = ss * ss;
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          const nx = px * invSize - 0.5;
          const ny = py * invSize - 0.5;
          const [r, g, b, a] = sampleIconPixel(nx, ny, invSize);
          accR += r * a;
          accG += g * a;
          accB += b * a;
          accA += a;
        }
      }

      const outA = accA / ssCount;
      const idx = (y * size + x) * 4;
      if (outA <= 1e-4) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
      } else {
        buf[idx] = Math.min(255, Math.max(0, Math.round(accR / accA)));
        buf[idx + 1] = Math.min(255, Math.max(0, Math.round(accG / accA)));
        buf[idx + 2] = Math.min(255, Math.max(0, Math.round(accB / accA)));
        buf[idx + 3] = Math.min(255, Math.max(0, Math.round(outA * 255)));
      }
    }
  }
  return buf;
}

// CRC32 for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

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
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIcoBmpFrame(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // BI_RGB
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  header.writeUInt32LE(xorSize + andSize, 20); // biSizeImage

  const xorData = Buffer.alloc(xorSize);
  const andData = Buffer.alloc(andSize);

  // ICO DIB rows are bottom-up, BGRA
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (srcRow * size + x) * 4;
      const d = (y * size + x) * 4;
      xorData[d] = rgba[s + 2];     // B
      xorData[d + 1] = rgba[s + 1]; // G
      xorData[d + 2] = rgba[s];     // R
      xorData[d + 3] = rgba[s + 3]; // A

      if (rgba[s + 3] < 16) {
        const byteIdx = y * andRowStride + (x >> 3);
        andData[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, xorData, andData]);
}

function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(frames.length, 4);

  const dirSize = frames.length * 16;
  const dir = Buffer.alloc(dirSize);
  let offset = 6 + dirSize;

  const payloads = [];
  for (let i = 0; i < frames.length; i++) {
    const { size, payload } = frames[i];
    const entryOff = i * 16;
    dir[entryOff] = size >= 256 ? 0 : size;
    dir[entryOff + 1] = size >= 256 ? 0 : size;
    dir[entryOff + 2] = 0;
    dir[entryOff + 3] = 0;
    dir.writeUInt16LE(1, entryOff + 4);
    dir.writeUInt16LE(32, entryOff + 6);
    dir.writeUInt32LE(payload.length, entryOff + 8);
    dir.writeUInt32LE(offset, entryOff + 12);
    offset += payload.length;
    payloads.push(payload);
  }

  return Buffer.concat([header, dir, ...payloads]);
}

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icoFrames = [];

for (const size of icoSizes) {
  const rgba = renderRgba(size);
  const pngBuf = encodePng(size, size, rgba);
  fs.writeFileSync(path.join(iconsPngDir, `${size}x${size}.png`), pngBuf);

  // Use BMP DIB frames for all sizes so NSIS makensis, rcedit, and Windows Shell all decode cleanly
  icoFrames.push({
    size,
    payload: encodeIcoBmpFrame(size, rgba),
  });

  if (size === 32) {
    fs.writeFileSync(path.join(buildDir, 'tray-icon.png'), pngBuf);
  }
  if (size === 256) {
    fs.writeFileSync(path.join(srcAssetsDir, 'logo.png'), pngBuf);
  }
}

const icon512Rgba = renderRgba(512);
const icon512Png = encodePng(512, 512, icon512Rgba);
fs.writeFileSync(path.join(buildDir, 'icon.png'), icon512Png);
fs.writeFileSync(path.join(iconsPngDir, '512x512.png'), icon512Png);

const icoBuf = encodeIco(icoFrames);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuf);
fs.writeFileSync(path.join(iconsWinDir, 'icon.ico'), icoBuf);

console.log(
  `Generated icons: build/icon.ico (${icoBuf.length} bytes, sizes: ${icoSizes.join(',')}), build/icon.png (512x512), build/tray-icon.png (32x32), src/assets/logo.png (256x256)`,
);
