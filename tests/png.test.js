"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inflateSync } = require("node:zlib");
const { encodePNG, crc32 } = require("../plugin/src/png");
test("PNG decodes losslessly, with valid chunk CRCs across multiple DEFLATE blocks", () => {
  for (const channels of [1, 3, 4]) {
    const w = 257, h = 257;
    const pixels = Uint8Array.from({ length: w * h * channels }, (_, i) => i * 13 % 256);
    const png = Buffer.from(encodePNG(pixels, w, h, channels));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    let p = 8; const idats = [];
    while (p < png.length) {
      const size = png.readUInt32BE(p), type = png.toString("ascii", p + 4, p + 8);
      assert.equal(crc32(png.subarray(p + 4, p + 8 + size)), png.readUInt32BE(p + 8 + size));
      if (type === "IHDR") { assert.equal(png.readUInt32BE(p + 8), w); assert.equal(png.readUInt32BE(p + 12), h); }
      if (type === "IDAT") idats.push(png.subarray(p + 8, p + 8 + size));
      p += size + 12;
    }
    const decoded = inflateSync(Buffer.concat(idats)), stride = w * channels;
    for (let y = 0; y < h; y++) {
      assert.equal(decoded[y * (stride + 1)], 0);
      assert.deepEqual(decoded.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), Buffer.from(pixels.subarray(y * stride, (y + 1) * stride)));
    }
  }
});
