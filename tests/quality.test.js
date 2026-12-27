"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { qualityBounds, qualityInput, qualityPatch } = require("../plugin/src/quality");
const { buildWorkflow, DEFAULTS } = require("../plugin/src/workflow");

test("quality input raises tiny images to a model-sized grid and retains edge colors", () => {
  const source = new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12]);
  const input = qualityInput(source, 2, 2, 1024);
  assert.equal(input.width, 512); assert.equal(input.height, 512);
  assert.equal(input.contentWidth, 512); assert.equal(input.contentHeight, 512);
  assert.deepEqual([...input.rgb.subarray(0, 3)], [1,2,3]);
  assert.deepEqual([...input.rgb.slice(-3)], [10,11,12]);
});
test("quality processing bounds support the supplied 20 megapixel photo while retaining the allocation cap", () => {
  assert.deepEqual(qualityBounds({ left: 0, top: 0, right: 3923, bottom: 5196 }, 3923, 5196, false), { left: 0, top: 0, right: 3923, bottom: 5196 });
  assert.throws(() => qualityBounds({ left: 0, top: 0, right: 8000, bottom: 8000 }, 8000, 8000, false), /3200/);
  assert.throws(() => qualityBounds({ left: 10, top: 10, right: 10, bottom: 10 }, 20, 20, false), /为空/);
});
test("quality output removes grid padding before restoring native size and preserves selection limits", () => {
  const rgb = new Uint8Array(12).fill(90), input = { width:32, height:32, contentWidth:2, contentHeight:2 };
  const generated = new Uint8Array(32 * 32 * 3).fill(250);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) generated.fill(60, (y * 32 + x) * 3, (y * 32 + x) * 3 + 3);
  const snap = { width: 2, height: 2, rgb, mask: new Uint8Array([0,255,128,0]), qualityInput: input, blendRadius: 1 };
  const patch = qualityPatch(generated, 32, 32, snap);
  assert.equal(patch.length, 16); assert.deepEqual([...patch].filter((_, i) => i % 4 === 3), [0,255,128,0]);
  assert.deepEqual([...patch.subarray(4, 7)], [60,60,60]);
  assert.throws(() => qualityPatch(new Uint8Array(12), 2, 2, snap), /尺寸与输入不符/);
});
test("whole-layer restoration keeps original alpha and unmodified soft-edge RGB", () => {
  const rgb = new Uint8Array(12).fill(20), input = qualityInput(rgb, 2, 2, 1024);
  const snap = { width: 2, height: 2, rgb, foregroundRGB: rgb, contextAlpha: new Uint8Array([0,64,255,128]), enhanceLayer: true, qualityInput: input };
  const patch = qualityPatch(new Uint8Array(input.width * input.height * 3).fill(80), input.width, input.height, snap);
  assert.deepEqual([...patch], [0,0,0,0,20,20,20,64,80,80,80,255,20,20,20,128]);
});
test("enhancement graph accepts an empty prompt and uses valid Chinese reconstruction instructions with full sampling", () => {
  const graph = buildWorkflow(DEFAULTS, "photo.png", 217031, "", "enhance");
  assert.match(graph["6"].inputs.prompt, /超清修复/); assert.doesNotMatch(graph["6"].inputs.prompt, /\uFFFD/);
  assert.equal(graph["8"].inputs.denoise, 1); assert.equal(graph["8"].inputs.steps, 25);
  assert.deepEqual(graph["8"].inputs.latent_image, ["6", 2]);
  assert.equal(graph["10"].inputs.filename_prefix, "Ps7CE/enhance");
  assert.match(buildWorkflow(DEFAULTS, "photo.png", 1, "保留文字", "enhance")["6"].inputs.prompt, /保留文字/);
  assert.equal(graph["5"], undefined);
});
