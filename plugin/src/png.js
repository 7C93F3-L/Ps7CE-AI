"use strict";
// Dependency-free PNG encoder. Stored DEFLATE blocks work in UXP without Node/zlib/canvas.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function concat(arrays) { const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0)); let p = 0; for (const a of arrays) { out.set(a, p); p += a.length; } return out; }
function u32(n) { return new Uint8Array([n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]); }
function ascii(s) { return new Uint8Array(Array.from(s, c => c.charCodeAt(0))); }
function chunk(type, data) { const body = concat([ascii(type), data]); return concat([u32(data.length), body, u32(crc32(body))]); }
function encodePNG(pixels, width, height, channels = 3) {
  if (![1, 3, 4].includes(channels) || pixels.length !== width * height * channels) throw new Error("PNG 输入尺寸无效。");
  const stride = width * channels, raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const blocks = [new Uint8Array([0x78, 0x01])];
  let a = 1, b = 0;
  for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  for (let p = 0; p < raw.length; p += 65535) {
    const size = Math.min(65535, raw.length - p), inv = (~size) & 65535;
    blocks.push(new Uint8Array([p + size === raw.length ? 1 : 0, size & 255, size >>> 8, inv & 255, inv >>> 8]), raw.subarray(p, p + size));
  }
  blocks.push(u32((b << 16 | a) >>> 0));
  return concat([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", concat([u32(width), u32(height), new Uint8Array([8, { 1: 0, 3: 2, 4: 6 }[channels], 0, 0, 0])])), chunk("IDAT", concat(blocks)), chunk("IEND", new Uint8Array(0))]);
}
module.exports = { encodePNG, concat, ascii, crc32 };
