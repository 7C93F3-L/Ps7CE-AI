"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { generationTarget, generatedAsset } = require("../plugin/src/generation");
const { DEFAULTS, buildGenerationWorkflow, buildStyleWorkflow, buildWorkflow } = require("../plugin/src/workflow");
test("independent generation has no image conditioning and uses zero latent of the requested shape", () => {
  const graph = buildGenerationWorkflow(DEFAULTS, { width: 512, height: 640 }, 99, "一只红色陶瓷杯");
  assert.equal(graph["6"].inputs["images.image_1"], undefined);
  assert.ok(!Object.values(graph).some(node => node.class_type === "LoadImage"));
  assert.equal(graph["11"].inputs.width, 512); assert.equal(graph["11"].inputs.height, 640);
  assert.equal(graph["13"].inputs.multiplier, 0);
  assert.deepEqual(graph["8"].inputs.latent_image, ["13", 0]);
  assert.match(graph["6"].inputs.prompt, /real RGBA PNG/); assert.match(graph["6"].inputs.prompt, /红色陶瓷杯/);
  assert.equal(graph["8"].inputs.seed, 99);
});
test("invalid generation requests fail before submission", () => {
  assert.throws(() => buildGenerationWorkflow(DEFAULTS, { width: 512, height: 512 }, 0, " "), /描述/);
  assert.throws(() => buildGenerationWorkflow(DEFAULTS, { width: 513, height: 512 }, 0, "杯子"), /尺寸/);
  assert.throws(() => buildWorkflow(DEFAULTS, "", 0, "杯子", "generate"), /专用/);
});
test("generation target uses selection without context padding, or whole canvas when none", () => {
  assert.deepEqual(generationTarget(null, 300, 200).crop, { left: 0, top: 0, right: 300, bottom: 200 });
  assert.deepEqual(generationTarget({ left: -2, top: 50.5, right: 220.2, bottom: 300 }, 300, 200).crop, { left: 0, top: 50, right: 221, bottom: 200 });
  assert.throws(() => generationTarget(null, 5000, 5000), /1600/);
  assert.throws(() => generationTarget({ left: 400, top: 0, right: 500, bottom: 200 }, 300, 200), /没有覆盖/);
});
test("associated resize avoids hidden transparent colors and preserves feathered selection limits", () => {
  const rgb = new Uint8Array([255, 0, 255, 200, 100, 50, 200, 100, 50, 0, 255, 0]);
  const alpha = new Uint8Array([0, 255, 255, 0]), mask = new Uint8Array(8).fill(255); mask[3] = 64; mask[4] = 0;
  const asset = generatedAsset(rgb, alpha, 4, 1, 8, 1, mask);
  for (let i = 0; i < 8; i++) {
    assert.ok(asset.alpha[i] <= mask[i]);
    if (asset.alpha[i] > 32) for (const [c, expected] of [200, 100, 50].entries()) assert.ok(Math.abs(asset.rgb[i * 3 + c] - expected) <= 3);
  }
  assert.equal(asset.alpha[4], 0);
  assert.throws(() => generatedAsset(new Uint8Array(12), new Uint8Array(4).fill(255), 2, 2, 2, 2, new Uint8Array(4).fill(255)), /透明素材/);
  assert.throws(() => generatedAsset(rgb, alpha, 4, 1, 4, 1, new Uint8Array(4)), /有效选区/);
});

test("style transfer uses the content canvas with a separate style layer", () => {
  const graph = buildStyleWorkflow(DEFAULTS, {width:512,height:640}, 9, "", "base.png", "ink.png", "transfer", true);
  assert.equal(graph[4].inputs.image, "base.png");
  assert.equal(graph[20].inputs.image, "ink.png");
  assert.deepEqual(graph[6].inputs["images.image_1"], ["11",0]);
  assert.deepEqual(graph[6].inputs["images.image_2"], ["21",0]);
  assert.deepEqual(graph[8].inputs.latent_image, ["6",2]);
  assert.match(graph[6].inputs.prompt, /<image2>.*<image1>.*透明/);
});
test("style-guided creation uses a reference independently of the output dimensions", () => {
  const graph = buildStyleWorkflow(DEFAULTS, {width:1536,height:864}, 75, "风车", null, "style.png", "scene");
  assert.equal(graph[4].inputs.image, "style.png");
  assert.deepEqual(graph[6].inputs["images.image_1"], ["5",0]);
  assert.equal(graph[6].inputs["images.image_2"], undefined);
  assert.deepEqual(graph[8].inputs.latent_image, ["13",0]);
  assert.equal(graph[11].inputs.width, 1536); assert.equal(graph[11].inputs.height, 864);
  assert.match(graph[6].inputs.prompt, /风车/);
  assert.match(graph[6].inputs.prompt, /完整不透明/);
  assert.equal(graph[20], undefined);
  assert.throws(()=>buildStyleWorkflow(DEFAULTS,{},0,"风车",null,"ref","asset"), /未知参考/);
  assert.throws(()=>buildStyleWorkflow(DEFAULTS,{},0,"",null,"ref","transfer"), /原图/);
  assert.throws(()=>buildStyleWorkflow(DEFAULTS,{},0,"",null,null,"transfer"), /风格/);
});

test("empty style prompt uses the same image and encoder for a seeded description and one image", () => {
  for (const seed of [0, 75]) {
    const g = buildStyleWorkflow(DEFAULTS, {width:1024,height:576}, seed, "  ", null, "bound.png", "scene");
    const nodes = Object.values(g);
    for (const type of ["KSampler", "LoadImage", "CLIPLoader", "TextGenerateV2"]) {
      assert.equal(nodes.filter(n => n.class_type === type).length, 1);
    }
    assert.equal(g[4].inputs.image, "bound.png");
    assert.equal(g[11].inputs.batch_size, 1);
    assert.equal(g[20].class_type, "TextGenerateV2");
    assert.deepEqual(g[20].inputs.clip, g[6].inputs.clip);
    assert.deepEqual(g[20].inputs["images.image1"], ["4",0]);
    assert.equal(g[20].inputs["sampling_mode.seed"], seed);
    assert.equal(g[8].inputs.seed, seed);
    assert.deepEqual(g[21].inputs.source, ["20",0]);
    assert.deepEqual(g[22].inputs.string_b, ["20",0]);
    assert.match(g[22].inputs.string_a, /同系列.*背景/);
    assert.deepEqual(g[6].inputs.prompt, ["22",0]);
  }
});

test("series variation uses the requested canvas, a single reference and independent latent routes", () => {
  const make = level => buildStyleWorkflow(DEFAULTS, { width: 1024, height: 576 }, 99, "", null, "ref.png", "scene", false, level);
  const high = make("high");
  assert.deepEqual(high, make(undefined));
  assert.equal(high[11].class_type, "EmptyImage");
  assert.equal(high[8].inputs.denoise, 1);
  assert.deepEqual(high[8].inputs.latent_image, ["13", 0]);
  const prompts = new Set([high[20].inputs.prompt]);
  for (const [level, value] of [["low", 0.85], ["medium", 0.95]]) {
    const g = make(level);
    assert.equal(g[11].class_type, "ImageScale");
    assert.deepEqual(g[11].inputs, { image: ["4", 0], width: 1024, height: 576, crop: "center", upscale_method: "lanczos" });
    assert.equal(g[12].class_type, "VAEEncode");
    assert.deepEqual(g[12].inputs.pixels, ["11", 0]);
    assert.equal(g[13], undefined);
    assert.deepEqual(g[8].inputs.latent_image, ["12", 0]);
    assert.equal(g[8].inputs.denoise, value);
    assert.equal(Object.values(g).filter(n=>n.class_type === "KSampler").length, 1);
    prompts.add(g[20].inputs.prompt);
  }
  assert.equal(prompts.size, 3);
  assert.throws(() => make("unknown"), /变化幅度/);
  assert.deepEqual(make("high"), high);
});
