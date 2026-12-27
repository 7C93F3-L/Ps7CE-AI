"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { encodePNG } = require("../plugin/src/png");
const { registry, supports } = require("../plugin/src/models/registry");
const model = registry.resolve("editor", "minimaxh3");
const settings = { ...model.defaults, resolutionBase: 2048 };
const size = { width: 2048, height: 2048 };
const request = { settings, size, seed: 314, instruction: "  a mug  ", operation: "free", snapshot: { freeMode: "text" }, images: [] };

test("MiniMax image conditioning matches the local T2I and edit sampler wiring", () => {
  assert.equal(model.id, "minimaxh3");
  assert.equal(model.alpha, false);
  assert.equal(model.maxInputs, 16);
  for (const mode of ["cutout", "generate", "create", "series", "upscale"]) assert.equal(supports(model, mode), false);
  const graph = model.buildGraph(request);
  assert.equal(graph["30"].inputs.type, "minimax");
  assert.equal(graph["32"].inputs.prompt, request.instruction);
  assert.equal(graph["32"].inputs.width, 2048);
  assert.equal(graph["32"].inputs["images.image_1"], undefined);
  assert.deepEqual(graph["32"].inputs.vae, ["31", 0]);
  assert.deepEqual(graph["33"].inputs.conditioning, ["32", 0]);
  assert.deepEqual(graph["38"].inputs, {
    model: ["29", 0], positive: ["32", 0], negative: ["33", 0], latent_image: ["32", 1],
    seed: 314, steps: 6, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1
  });
  assert.deepEqual(graph[model.nodes.output].inputs.images, ["42", 0]);
  const images = Array.from({length: 16}, (_,i) => "pic" + i + ".png");
  const edit = { ...request, snapshot: { freeMode: "image" }, images, instruction: "mix <Picture 1> and <Picture 16>" };
  const multi = model.buildGraph(edit);
  assert.equal(multi["32"].inputs.prompt, edit.instruction);
  images.forEach((image, index) => {
    const [id, output] = multi["32"].inputs["images.image_" + (index + 1)];
    assert.equal(output, 0);
    assert.equal(multi[id].inputs.image, image);
  });
  assert.throws(() => model.buildGraph({ ...edit, images: images.concat("extra") }), /过多/);
  assert.throws(() => model.buildGraph({ ...edit, images: [] }), /检查输入/);
  assert.throws(() => model.buildGraph({ ...request, operation: "generate" }), /不支持/);
  assert.deepEqual(model.buildGraph(request), graph);
});

test("H3 image budget follows aspect ratio, grid, selected area and the maximum edge", () => {
  const r = model.resolution;
  assert.deepEqual(r.modelSize(700,700,4096), { width:4096, height:4096 });
  assert.deepEqual(r.modelSize(300,300,2048), size);
  assert.ok(!r.validBase(512) && !r.validBase(4097) && !r.validBase(3001));
  assert.ok(!r.validBases({ fast:2048, balanced:2048, high:4096 }));
  for (const base of [1024,2048,3072,4096]) for (const ratio of [1,1.3,1.5,1.77,2.3,6,1000]) {
    const out = r.modelSize(100*ratio,100,base);
    const other = r.modelSize(100,100*ratio,base);
    assert.equal(out.width, other.height);
    assert.equal(out.height, other.width);
    assert.ok(r.validCanvas(out));
    assert.ok(out.width*out.height <= base*base);
    if (ratio < 2) assert.ok(out.width*out.height > base*base*0.93);
  }
});

test("H3 capabilities check the MiniMax loader and user filenames independently", () => {
  const graph = model.buildGraph(request);
  const info = { LoadImage: {} };
  for (const n of Object.values(graph)) info[n.class_type] = { input: { required: {} } };
  info.CLIPLoader.input.required = { type: [["minimax"]], clip_name: [[settings.clip]] };
  info.UNETLoader.input.required.unet_name = [[settings.unet]];
  info.VAELoader.input.required.vae_name = [[settings.vae]];
  model.validateCapabilities(info, settings);
  delete info.LoadImage;
  model.validateCapabilities(info, settings, null, "text");
  assert.throws(() => model.validateCapabilities(info, settings, null, "free"), /LoadImage/);
  info.LoadImage = {};
  assert.throws(() => model.validateCapabilities(info, settings, null, "outpaint"), /ImageCrop.*SetLatentNoiseMask/);
  for (const name of ["ImageCrop", "ImageScale", "VAEEncode", "GrowMask", "ImageToMask", "SetLatentNoiseMask"]) info[name] = {};
  model.validateCapabilities(info, settings, null, "outpaint");
  assert.throws(() => model.validateCapabilities(info, { ...settings, clip: "missing" }), /找不到模型/);
  info.CLIPLoader.input.required.type = [["qwen_image"]];
  assert.throws(() => model.validateCapabilities(info, settings), /更新/);
  delete info.MiniMaxH3ImageConditioning;
  assert.throws(() => model.validateCapabilities(info, settings), /MiniMaxH3ImageConditioning/);
});

test("H3 enhancement restores texture selectively and appends optional user guidance", () => {
  const base = { ...request, operation: "enhance", snapshot: {}, images: ["original.png"] };
  const prompt = instruction => model.buildGraph({ ...base, instruction })["32"].inputs.prompt;
  const preset = prompt("  ");
  assert.match(preset, /restoration of <Picture 1>/);
  assert.match(preset, /textured materials/);
  assert.match(preset, /smooth surfaces/);
  assert.equal(prompt("  保留柔和的背景  "), preset + "\n保留柔和的背景");
});

test("H3 blocks single-image style presets but keeps free prompts and two-image transfer", () => {
  const input = { ...request, images: ["one.png"], instruction: "参考 <Picture 1> 的色调创作新画面" };
  assert.throws(() => model.buildGraph({ ...input, operation: "style", snapshot: { styleOutput: "scene" } }), /不支持/);
  const manual = model.buildGraph({ ...input, snapshot: { freeMode: "image" } });
  assert.equal(manual["32"].inputs.prompt, input.instruction);
  assert.equal(manual["45"].inputs.image, "one.png");
  const transfer = model.buildGraph({ ...input, operation: "style", snapshot: { styleOutput: "transfer" },
    instruction: "", images: ["one.png", "two.png"] });
  assert.match(transfer["32"].inputs.prompt, /<Picture 2>.*<Picture 1>/);
});

test("H3 prepares ordered RGB references, selection guides and maps each enabled tool to a valid graph", async () => {
  const ref = { width: 2, height: 2, rgb: new Uint8Array(12), alpha: new Uint8Array([0, 255, 128, 255]) };
  const scenarios = [
    ["remove", "marked"], ["edit", "original"], ["reference", "original reference"],
    ["fusion", "original reference"], ["outpaint", "original selection"], ["background", "original"],
    ["enhance", "original"], ["style", "original free-reference", "transfer"],
    ["free", "original free-reference free-reference", "image"], ["free", "", "text"]
  ];
  for (const [operation, order, output] of scenarios) {
    const source = output === "text" ? "text" : "layer";
    const snapshot = { ...ref, mask: ref.alpha, operation, styleOutput: output, freeMode: output };
    if (operation === "reference") snapshot.reference = { png: new Uint8Array([1]) };
    if (operation === "fusion") snapshot.reference = ref;
    if (operation === "style") snapshot.freeReferences = [ref];
    if (output === "image") snapshot.freeReferences = [ref, ref];
    const uploads = [];
    const inputs = await model.prepareInputs({ operation, settings, snapshot, source }, async (bytes, label) => {
      if (label !== "reference") assert.equal(bytes[25], label === "selection" ? 0 : 2);
      uploads.push(label);
      return label + uploads.length + ".png";
    }, dimensions => assert.deepEqual(dimensions, size));
    assert.equal(uploads.join(" "), order);
    const graph = model.buildGraph({ ...request, ...inputs, snapshot, operation });
    assert.equal(graph["32"].inputs["images.image_1"] === undefined, order === "");
    assert.doesNotMatch(graph["32"].inputs.prompt, /<Picture 3>|位置示意图/);
    if (operation === "reference") assert.match(graph["32"].inputs.prompt, /<Picture 2>/);
    if (operation === "enhance") assert.equal(snapshot.qualityInput.contentWidth, 2048);
    assert.ok(!Object.values(graph).some(n => /Qwen|Alpha/.test(n.class_type)));
    assert.equal(Object.values(graph).some(n => n.class_type === "SetLatentNoiseMask"), operation === "outpaint");
  }
});

function outpaintSnapshot(left, top, right, bottom) {
  const width = 100, height = 100;
  const mask = new Uint8Array(width * height).fill(255);
  for (let y = top; y < height - bottom; y++) mask.fill(0, y * width + left, (y + 1) * width - right);
  // White artwork must stay, independently of the missing margins.
  return { width, height, mask, rgb: new Uint8Array(width * height * 3).fill(255),
    contextAlpha: mask.map(v => 255 - v), outpaintInfo: { automatic: true } };
}

async function expand(snapshot, instruction = "") {
  const args = { ...request, snapshot, instruction, source: "composite", operation: "outpaint",
    settings: { ...settings, resolutionBase: 1024 } };
  const uploads = {};
  const inputs = await model.prepareInputs(args, async (bytes, label) => {
    uploads[label] = bytes;
    return label + ".png";
  }, () => {});
  const job = { ...args, ...inputs };
  return { graph: model.buildGraph(job), job, uploads };
}

test("H3 crops only the reference and constrains the full-size latent with a separate grayscale mask", async () => {
  const snapshot = outpaintSnapshot(0, 13, 0, 13), before = snapshot.mask.slice();
  const { graph: g, job, uploads } = await expand(snapshot, "延伸地面");
  const cond = g["32"].inputs;
  assert.deepEqual(job.images, ["original.png"]);
  assert.equal(uploads.selection[25], 0);
  assert.equal(new DataView(uploads.selection.buffer).getUint32(16), 1024);
  assert.equal(g["46"].inputs.image, "selection.png");
  assert.deepEqual(g["53"].inputs, { image: ["45", 0], x: 0, y: 13, width: 100, height: 74 });
  assert.deepEqual(cond["images.image_1"], ["53", 0]);
  assert.equal(cond["images.image_2"], undefined);
  assert.match(cond.prompt, /向上和向下扩展.*画面中央.*高度占画布的74%/);
  assert.match(cond.prompt, /延伸地面$/);
  assert.deepEqual(g["47"].inputs.image, ["45", 0]);
  assert.equal(g["47"].inputs.width, cond.width);
  assert.equal(g["47"].inputs.height, cond.height);
  assert.deepEqual(g["51"].inputs, { pixels: ["47", 0], vae: ["31", 0] });
  assert.deepEqual(g["49"].inputs, { image: ["46", 0], channel: "red" });
  assert.deepEqual(g["50"].inputs, { mask: ["49", 0], expand: 24, tapered_corners: true });
  assert.deepEqual(g["52"].inputs, { samples: ["51", 0], mask: ["50", 0] });
  assert.deepEqual(g["38"].inputs.latent_image, ["52", 0]);
  assert.equal(g["38"].inputs.steps, 6);
  assert.equal(snapshot.outpaintInfo.automatic, true);
  assert.deepEqual(snapshot.mask, before);
  assert.throws(() => model.buildGraph({ ...job, mask: null }), /缺少扩图蒙版/);
  assert.deepEqual(model.buildGraph(request)["38"].inputs.latent_image, ["32", 1]);
});

test("H3 positions asymmetric and four-sided extensions, and keeps partial selections out of the framing hint", async () => {
  const right = await expand(outpaintSnapshot(0, 0, 20, 0));
  assert.match(right.graph["32"].inputs.prompt, /向右扩展.*贴齐画布左侧.*宽度占画布的80%/);
  const all = await expand(outpaintSnapshot(10, 15, 20, 5));
  assert.match(all.graph["32"].inputs.prompt, /向四周扩展.*左侧10%.*顶部15%.*70%.*80%/);
  const partial = outpaintSnapshot(0, 0, 0, 0);
  partial.mask[0] = 255;
  partial.mask[1] = 128;
  partial.outpaintInfo.automatic = false;
  const { graph } = await expand(partial);
  assert.equal(graph["53"].inputs.width, 100);
  assert.equal(graph["53"].inputs.height, 100);
  assert.match(graph["32"].inputs.prompt, /待补区域/);
  await assert.rejects(expand(outpaintSnapshot(0, 0, 0, 0)), /扩图区域太小/);
  await assert.rejects(expand(outpaintSnapshot(100, 0, 0, 0)), /原图区域/);
});

test("H3 removal marks the outside of the selection on one copy and preserves soft PS pixels", async () => {
  const width = 7, height = 5;
  const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => 20 + i);
  const mask = new Uint8Array(width * height);
  mask[16] = 255;
  mask[17] = 64;
  const snapshot = { width, height, rgb: rgb.slice(), mask: mask.slice() };
  const operation = "remove", uploads = [];
  const inputs = await model.prepareInputs({ operation, source: "composite", settings, snapshot }, async (bytes, label) => {
    uploads.push({ bytes, label });
    return "guide.png";
  }, () => {});
  const expected = rgb.slice();
  for (const i of [9, 10, 15, 18, 23, 24]) expected.set([255, 0, 0], 3 * i);
  assert.deepEqual(uploads, [{ label: "marked", bytes: encodePNG(expected, width, height, 3) }]);
  assert.deepEqual(snapshot.rgb, rgb);
  assert.deepEqual(snapshot.mask, mask);
  const args = { ...request, operation, snapshot, ...inputs, instruction: "移除杯子" };
  const graph = model.buildGraph(args);
  const cond = graph[model.nodes.conditioning].inputs;
  assert.match(cond.prompt, /circled in red/);
  assert.match(cond.prompt, /移除杯子$/);
  assert.doesNotMatch(cond.prompt, /<Picture 2>/);
  assert.equal(cond["images.image_2"], undefined);
  assert.equal(graph["45"].inputs.image, "guide.png");
  assert.throws(() => model.buildGraph({ ...args, images: ["original.png", "mask.png"] }), /检查输入/);
});

test("H3 removal with a full-frame selection uses the original without inventing a guide", async () => {
  const snapshot = { width: 2, height: 2, rgb: new Uint8Array(12).fill(70), mask: new Uint8Array(4).fill(255) };
  const operation = "remove";
  const prepare = () => model.prepareInputs({ operation, source: "layer", settings, snapshot }, async (bytes, label) => {
    assert.equal(label, "original");
    assert.deepEqual(bytes, encodePNG(snapshot.rgb, 2, 2, 3));
    return "original.png";
  }, () => {});
  const graph = model.buildGraph({ ...request, operation, snapshot, ...await prepare() });
  assert.doesNotMatch(graph[model.nodes.conditioning].inputs.prompt, /red outline|circled|<Picture 2>/);
  snapshot.mask.fill(0);
  await assert.rejects(prepare(), /扩大选区/);
});

test("local edit sends clean full RGB and keeps the selection in Photoshop", async () => {
  const snapshot = { width: 4, height: 3, rgb: new Uint8Array(36).fill(30), mask: new Uint8Array(12) };
  snapshot.mask[5] = 255;
  const operation = "edit";
  const prepare = () => model.prepareInputs({ operation, source: "layer", snapshot, settings },
    async (bytes, label) => {
      assert.deepEqual(bytes, encodePNG(snapshot.rgb, 4, 3, 3));
      return label + ".png";
    }, () => {});
  const inputs = await prepare();
  assert.deepEqual(inputs.images, ["original.png"]);
  const args = { ...request, snapshot, operation, ...inputs, instruction: "帽子改为粉色" };
  const graph = model.buildGraph(args);
  const cond = graph[model.nodes.conditioning].inputs;
  assert.doesNotMatch(cond.prompt, /outline/);
  assert.match(cond.prompt, /帽子改为粉色$/);
  assert.doesNotMatch(cond.prompt, /remove the object|<Picture 2>/);
  assert.equal(cond["images.image_2"], undefined);
  assert.throws(() => model.buildGraph({ ...args, instruction: "" }), /提示词/);
  assert.throws(() => model.buildGraph({ ...args, images: ["original.png","selection.png"] }), /输入/);
  snapshot.mask.fill(255);
  const full = await prepare();
  assert.deepEqual(full.images, ["original.png"]);
  assert.doesNotMatch(model.buildGraph({ ...args, ...full })["32"].inputs.prompt, /outline/);
});

test("a named removal target uses clean full RGB and no red marker", async () => {
  const snapshot = { width: 3, height: 2, rgb: new Uint8Array(18).fill(55), mask: new Uint8Array([0, 128, 0, 255, 0, 0]) };
  const operation = "remove", instruction = "移除左边的杯子";
  const inputs = await model.prepareInputs({ operation, instruction, source: "layer", settings, snapshot },
    async (bytes, label) => {
      assert.equal(label, "original");
      assert.deepEqual(bytes, encodePNG(snapshot.rgb, 3, 2, 3));
      return "original.png";
    }, () => {});
  const graph = model.buildGraph({ ...request, operation, snapshot, instruction, ...inputs });
  assert.doesNotMatch(graph["32"].inputs.prompt, /red outline|circled/);
  assert.match(graph["32"].inputs.prompt, /移除左边的杯子/);
  assert.deepEqual(model.resolution.modelSize(1376, 768, 2048), { width: 2688, height: 1504 });
});

test("H3 sends background and aligned product separately and appends the user's fusion notes", async () => {
  const reference = { width: 3, height: 2, rgb: new Uint8Array(18).fill(255) };
  reference.rgb.set([18, 21, 54], 6);
  const snapshot = { width: 3, height: 2, rgb: new Uint8Array(18).fill(97), reference };
  const operation = "fusion", instruction = "保留金属拉丝";
  const inputs = await model.prepareInputs({ operation, source: "composite", settings, snapshot },
    async (bytes, label) => {
      assert.deepEqual(bytes, encodePNG(label === "reference" ? reference.rgb : snapshot.rgb, 3, 2, 3));
      return label + ".png";
    }, () => {});
  assert.deepEqual(inputs.images, ["original.png", "reference.png"]);
  const args = { ...request, operation, snapshot, instruction, ...inputs };
  const graph = model.buildGraph(args), cond = graph["32"].inputs;
  assert.match(cond.prompt, /图二中的产品.*图一的场景.*位置、大小/);
  assert.match(cond.prompt, /仅依据图一已有的光源为产品重新打光/);
  assert.match(cond.prompt, /保持原场景的天气、光照、曝光及色调不变，不添加新的光源/);
  assert.match(cond.prompt, /保留金属拉丝$/);
  assert.deepEqual(cond["images.image_2"], ["46", 0]);
  assert.equal(graph["46"].inputs.image, inputs.reference);
  assert.throws(() => model.buildGraph({ ...args, images: ["a"] }), /输入/);
  reference.width = 2;
  await assert.rejects(model.prepareInputs(args, assert.fail, () => {}), /尺寸不一致/);
});

test("H3 downsizes both fusion canvases together without recentering the product", async () => {
  const width = 2048, height = 1024;
  const rgb = new Uint8Array(width * height * 3);
  rgb.fill(255, 0, rgb.length / 4);
  const snapshot = { width, height, rgb, reference: { width, height, rgb: rgb.slice() } };
  const uploads = [];
  await model.prepareInputs({ snapshot, operation: "fusion", source: "placed-layer",
    settings: { ...settings, resolutionBase: 1024 } }, async (bytes, label) => {
    uploads.push(bytes);
    return label;
  }, () => {});
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[0], uploads[1]);
  const header = new DataView(uploads[0].buffer);
  assert.equal(header.getUint32(16), 1448);
  assert.equal(header.getUint32(20), 724);
});
