"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { buildFreeWorkflow, buildWorkflow, DEFAULTS } = require("../plugin/src/workflow");
const { freePatch, resizeRGBA } = require("../plugin/src/free");
const { registry } = require("../plugin/src/models/registry");

test("square image 1 and a portrait canvas set independent reference and sampler sizes on both editors", async () => {
  const pixels = 737 * 733, rgb = new Uint8Array(pixels * 3).fill(92);
  const ref = {width:64,height:96,rgb:new Uint8Array(64*96*3),alpha:new Uint8Array(64*96).fill(255)};
  for (const model of registry.all.filter(m => m.kind === "editor")) {
    const h3 = model.id === "minimaxh3";
    const settings = {...model.defaults, resolutionBase:model.resolution.DEFAULT_BASES[model.defaultPrecision]};
    for (const mode of ["original","canvas","text"]) {
      const text = mode === "text", original = mode === "original";
      const snapshot = {
        operation:"free", outputRatio: original ? "original" : "canvas", freeMode: text ? "text" : "image",
        width:original?737:1024, height:original?733:1536,
        ...(!text && {inputBounds:{left:143,top:401,right:880,bottom:1134},
          rgb, foregroundRGB:rgb,contextAlpha:new Uint8Array(pixels).fill(255),freeReferences:[ref]})
      };
      const request = {operation:"free", source:text?"text":"layer", settings, snapshot, instruction:"  portrait test  ", seed:23};
      const uploads = [];
      const inputs = await model.prepareInputs(request,async(bytes,label)=>{
        const png = Buffer.from(bytes);
        uploads.push([png.readUInt32BE(16),png.readUInt32BE(20)]);
        return label+".png";
      },()=>{});
      const graph = model.buildGraph({...request,...inputs});
      const conditioning = graph[model.nodes.conditioning].inputs;
      const expected = original ? (h3?[2048,2048]:[736,736]) : (h3?[1664,2496]:[1024,1536]);
      assert.deepEqual(uploads,text?[]:[h3?[737,733]:[736,736],[64,96]]);
      assert.deepEqual([inputs.size.width,inputs.size.height],expected);
      assert.equal(conditioning.prompt,request.instruction);
      assert.deepEqual(graph[model.nodes.sampler].inputs.latent_image,h3?["32",1]:original?["6",2]:["13",0]);
      if (h3 || !original) {
        const target = h3 ? conditioning : graph["11"].inputs;
        assert.deepEqual([target.width,target.height],expected);
      }
      if (text) assert.equal(conditioning["images.image_1"],undefined);
      else {
        assert.equal(graph[h3?"45":"4"].inputs.image,"original.png");
        assert.deepEqual(conditioning["images.image_1"],[h3?"45":original?"11":"5",0]);
        assert.deepEqual(conditioning["images.image_2"],[h3?"46":"21",0]);
      }
    }
  }
});

test("free generation submits only the user's exact prompt with no scene conditioning or asset instructions", () => {
  const prompt = "  山间小屋，傍晚的暖光\n水彩画  ";
  const graph = buildFreeWorkflow(DEFAULTS, { width: 512, height: 640 }, 27, prompt);
  assert.equal(graph["6"].inputs.prompt, prompt);
  assert.equal(graph["6"].inputs["images.image_1"], undefined);
  assert.equal(graph["11"].inputs.width, 512); assert.equal(graph["11"].inputs.height, 640);
  assert.equal(graph["13"].inputs.multiplier, 0);
  assert.equal(graph["10"].inputs.filename_prefix, "Ps7CE/free-generate");
  assert.ok(!Object.values(graph).some(node => node.class_type === "LoadImage"));
  assert.throws(() => buildFreeWorkflow(DEFAULTS, { width: 512, height: 512 }, 1, " "), /提示词/);
  assert.throws(() => buildFreeWorkflow(DEFAULTS, { width: 513, height: 512 }, 1, "x"), /尺寸/);
});
test("free image editing retains input alpha and adds no task preset, mask marker or geometry lock", () => {
  const graph = buildFreeWorkflow({ ...DEFAULTS, unet: "portable.safetensors" }, { width: 512, height: 512 }, 12, "将场景改成夜晚", "input.png");
  assert.equal(graph["6"].inputs.prompt, "将场景改成夜晚");
  assert.equal(graph["4"].inputs.image, "input.png");
  assert.equal(graph["11"].class_type, "JoinImageWithAlpha");
  assert.deepEqual(graph["6"].inputs["images.image_1"], ["11", 0]);
  assert.deepEqual(graph["8"].inputs.latent_image, ["6", 2]);
  assert.equal(graph["1"].inputs.unet_name, "portable.safetensors");
  assert.equal(graph["8"].inputs.seed, 12); assert.equal(graph["8"].inputs.steps, DEFAULTS.steps);
  assert.throws(() => buildWorkflow(DEFAULTS, "input", 1, "x", "free"), /专用/);
});
test("free results accept opaque images and constrain soft alpha only by the original selection", () => {
  const snapshot = { width: 2, height: 2, mask: new Uint8Array([255,0,128,255]) };
  const patch = freePatch(new Uint8Array(12).fill(70), new Uint8Array([255,255,128,255]), 2, 2, snapshot);
  assert.deepEqual([...patch].filter((_, i) => i % 4 === 3), [255,0,64,255]);
  const opaque = freePatch(new Uint8Array(12).fill(90), new Uint8Array(4).fill(255), 2, 2, { ...snapshot, mask: new Uint8Array(4).fill(255) });
  assert.ok(opaque.every((v,i) => i % 4 !== 3 || v === 255));
  assert.deepEqual([...freePatch(new Uint8Array(12), new Uint8Array(4), 2, 2, snapshot)], new Array(16).fill(0));
});
test("associated alpha scaling prevents hidden reference colors from polluting free-edit edges", () => {
  const result = resizeRGBA(new Uint8Array([200,0,0,0,0,255]), new Uint8Array([255,0]), 2, 1, 1, 1);
  assert.equal(result[0], 200); assert.equal(result[1], 0); assert.equal(result[2], 0); assert.equal(result[3], 128);
  const soft = resizeRGBA(new Uint8Array([122,55,203]), new Uint8Array([1]), 1, 1, 2, 2);
  assert.deepEqual([...soft], [122,55,203,1,122,55,203,1,122,55,203,1,122,55,203,1]);
});

test("free multiple image workflow preserves ordered RGBA inputs and enforces the model limit", () => {
  const refs = Array.from({length:9}, (_,i) => "ref"+i+".png");
  const graph = buildFreeWorkflow(DEFAULTS, {width:512,height:512}, 7, "use image 10", "base.png", refs);
  assert.equal(graph["36"].inputs.image, "ref8.png");
  assert.deepEqual(graph["6"].inputs["images.image_10"], ["37",0]);
  assert.deepEqual(graph["37"].inputs.alpha, ["36",1]);
  assert.deepEqual(graph["8"].inputs.latent_image, ["6",2]);
  assert.equal(graph["6"].inputs.prompt, "use image 10");
  assert.throws(() => buildFreeWorkflow(DEFAULTS,{width:512,height:512},7,"x","base",refs.concat("extra")), /10/);
  assert.throws(() => buildFreeWorkflow(DEFAULTS,{width:512,height:512},7,"x",null,["ref"]), /10/);
});
