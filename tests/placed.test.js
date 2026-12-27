"use strict";
const { relightRegion, relightMask } = require("../plugin/src/placed");
const test = require("node:test");
const assert = require("node:assert/strict");
const { placedRegion, materialReference } = require("../plugin/src/placed");
test("placed region preserves off-center transformed bounds and provides separate shadow/context margins", () => {
  const result = placedRegion({ left: 700, top: 400, right: 900, bottom: 800 }, 2000, 1200);
  assert.ok(result.crop.left < 580 && result.crop.right > 1020);
  assert.equal(result.placement.left, (700 - result.crop.left) / result.width);
  const at = (x, y) => result.mask[(y - result.crop.top) * result.width + x - result.crop.left];
  assert.equal(at(700, 400), 255); assert.equal(at(600, 400), 255);
  assert.equal(at(result.crop.left, result.crop.top), 0);
});
test("placed bounds clip at the canvas, and empty or oversized inputs stop", () => {
  const result = placedRegion({ left: -30.5, top: 50.7, right: 300.2, bottom: 400.2 }, 1000, 1000);
  assert.deepEqual(result.subject, { left: 0, top: 50, right: 301, bottom: 401 });
  assert.throws(() => placedRegion({ left: 1001, top: 0, right: 1200, bottom: 500 }, 1000, 1000), /没有可用像素/);
  assert.throws(() => placedRegion({ left: 0, top: 0, right: 5000, bottom: 5000 }, 6000, 6000), /1600/);
});
test("material reference removes unrelated white margin and stays within a small processing budget", () => {
    const width = 800, height = 600, rgb = new Uint8Array(width * height * 3).fill(10), alpha = new Uint8Array(width * height);
  for (let y = 200; y < 400; y++) alpha.fill(255, y * width + 300, y * width + 400);
  const result = materialReference(rgb, alpha, width, height);
  assert.equal(result.width, 128); assert.equal(result.height, 224);
  assert.ok(result.width % 32 === 0 && result.height % 32 === 0);
  assert.equal(result.png[0], 137);
  assert.throws(() => materialReference(rgb, new Uint8Array(alpha.length), width, height), /有效主体/);
});


test("relighting sees the full scene while retaining the original local shadow and write mask", () => {
  const bounds = { left: 600, top: 100, right: 750, bottom: 500 };
  const local = placedRegion(bounds, 1024, 608), full = relightRegion(bounds, 1024, 608);
  assert.deepEqual(full.crop, { left: 0, top: 0, right: 1024, bottom: 608 });
  assert.equal(full.mask[0], 0); assert.equal(full.mask[300 * 1024 + 650], 255);
  for (let y = local.crop.top; y < local.crop.bottom; y++) for (let x = local.crop.left; x < local.crop.right; x++) assert.equal(full.mask[y * full.width + x], local.mask[(y - local.crop.top) * local.width + x - local.crop.left]);
  assert.equal(full.placement.left, bounds.left / 1024);
  const large = relightRegion(bounds, 10000, 3000), fallback = placedRegion(bounds, 10000, 3000);
  assert.deepEqual(large.crop, fallback.crop); assert.deepEqual(large.mask, fallback.mask);
});

test("automatic full-canvas fusion follows the object with a longer fade below its base", () => {
  const width = 320, height = 280;
  const region = relightRegion({ left: 80, top: 80, right: 140, bottom: 180 }, width, height, true);
  const subjectAlpha = new Uint8Array(width * height);
  for (let y = 80; y < 180; y++) subjectAlpha.fill(255, y * width + 80, y * width + 140);
  subjectAlpha[80 * width + 80] = 12;
  const before = region.mask.slice();
  const mask = relightMask({ ...region, subjectAlpha, blendRadius: 4 });
  const at = (x, y) => mask[y * width + x];
  assert.equal(at(80, 80), 255);
  assert.equal(at(110, 70), 0);
  assert.equal(at(70, 90), 0);
  assert.equal(at(110, 182), 255);
  assert.ok(at(110, 200) > at(110, 60));
  assert.ok(at(110, 200) > at(110, 221) && at(110, 221) > 0);
  assert.equal(at(110, 245), 0);
  assert.equal(at(40, 80), 0);
  assert.deepEqual(region.mask, before);
  assert.ok(mask.every((value, i) => value <= before[i]));
});
