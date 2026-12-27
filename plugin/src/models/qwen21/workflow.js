"use strict";
const series = require("./series");
const { validCanvas } = require("./config").resolution;
const templates = Object.freeze({
  "remove": require("./workflows/remove.json"),
  "edit": require("./workflows/edit.json"),
  "reference": require("./workflows/reference.json"),
  "fusion": require("./workflows/fusion.json"),
  "outpaint": require("./workflows/outpaint.json"),
  "cutout": require("./workflows/cutout.json"),
  "generate": require("./workflows/generate.json"),
  "enhance": require("./workflows/enhance.json"),
  "free-edit": require("./workflows/free-edit.json"),
  "free-generate": require("./workflows/free-generate.json"),
  "background": require("./workflows/background.json")
});
const { OPERATIONS, usesReference } = require("../../operations");
const { defaults: DEFAULTS, maxInputs, nodes } = require("./config");
const prompts = require("./prompts");
const { PROMPT } = prompts;
const usesMarkedInput = operation => operation === "remove";
function newGraph(name, settings, seed) {
  const graph = JSON.parse(JSON.stringify(templates[name]));
  graph["1"].inputs.unet_name = settings.unet;
  graph["2"].inputs.clip_name = settings.clip;
  graph["3"].inputs.vae_name = settings.vae;
  graph[nodes.sampler].inputs.seed = seed;
  graph[nodes.sampler].inputs.steps = settings.steps;
  return graph;
}
function buildWorkflow(settings, image, seed, instruction = "", operation = "remove") {
  if (operation === "upscale") throw new Error("图像放大请使用 SeedVR2 工作流。");
  if (operation === "style") throw new Error("参考创作请使用专用工作流。");
  if (operation === "free") throw new Error("自由编辑请使用专用工作流。");
  if (operation === "reference") throw new Error("参考替换请使用专用选区工作流。");
  if (operation === "fusion") throw new Error("图像融合请使用专用选区工作流。");
  if (operation === "edit") throw new Error("局部修改请使用专用选区工作流。");
  if (operation === "generate") throw new Error("文生素材请使用专用生成工作流。");
  if (!Object.prototype.hasOwnProperty.call(OPERATIONS, operation)) throw new Error("未知编辑功能。");
  const graph = newGraph(operation, settings, seed);
  graph["4"].inputs.image = image;
  graph[nodes.conditioning].inputs.prompt = prompts.basic(operation, instruction);
  return graph;
}
function buildFusionWorkflow(settings, image, referenceImage, seed, instruction = "") {
  if (![image, referenceImage].every(value => typeof value === "string" && value.trim())) throw new Error("缺少融合场景或素材参考。");
  const graph = newGraph("fusion", settings, seed);
  graph["4"].inputs.image = image; graph["5"].inputs.image = referenceImage;
  graph[nodes.conditioning].inputs.prompt = prompts.fusion(instruction);
  return graph;
}
function buildEditWorkflow(settings, image, maskImage, seed, instruction = "") {
  if (!instruction.trim()) throw new Error("请填写编辑指令。");
  if (!image || !maskImage) throw new Error("缺少原图或编辑选区遮罩。");
  const graph = newGraph("edit", settings, seed);
  graph["4"].inputs.image = image; graph["11"].inputs.image = maskImage;
  graph[nodes.conditioning].inputs.prompt = prompts.edit(instruction);
  return graph;
}
function buildReferenceWorkflow(settings, image, referenceImage, seed, instruction = "", region = null, maskImage = null) {
  if (!referenceImage) throw new Error("未能读取参考，请重新选择参考图层。");
  if (!maskImage) throw new Error("缺少参考替换的选区遮罩。");
  if (!instruction.trim()) throw new Error("请描述要替换的对象，以及采用参考图中的什么内容。");
  const graph = newGraph("reference", settings, seed);
  graph["4"].inputs.image = image; graph["5"].inputs.image = referenceImage;
  graph["11"].inputs.image = maskImage;
  graph[nodes.conditioning].inputs.prompt = prompts.reference(instruction);
  if (region) {
    if (!["left", "top", "right", "bottom"].every(key => Number.isFinite(region[key]) && region[key] >= 0 && region[key] <= 1) || region.right <= region.left || region.bottom <= region.top) throw new Error("替换选区无效。");
    graph[nodes.conditioning].inputs.prompt += prompts.regionHint(region);
  }
  return graph;
}
function buildGenerationWorkflow(settings, size, seed, instruction) {
  if (!instruction || !instruction.trim()) throw new Error("请填写要生成的素材描述。");
  if (!validCanvas(size)) throw new Error("素材处理尺寸无效。");
  const graph = newGraph("generate", settings, seed);
  graph["11"].inputs.width = size.width; graph["11"].inputs.height = size.height;
  graph[nodes.conditioning].inputs.prompt = prompts.asset(instruction);
  return graph;
}
function buildFreeWorkflow(settings, size, seed, instruction, image = null, references = [], outputRatio = "original") {
  if (typeof instruction !== "string" || !instruction.trim()) throw new Error("请填写提示词。");
  if (!validCanvas(size)) throw new Error("自由编辑处理尺寸无效。");
  if (image !== null && (typeof image !== "string" || !image.trim())) throw new Error("缺少编辑图像。");
  if (!Array.isArray(references) || references.length >= maxInputs || references.some(n => typeof n !== "string" || !n.trim()) || image === null && references.length) throw new Error("自由编辑最多输入" + maxInputs + "张图像。");
  // In canvas mode image 1 conditions the model but does not set the sampling latent.
  const canvas = image === null || outputRatio === "canvas";
  const graph = newGraph(canvas ? "free-generate" : "free-edit", settings, seed);
  if (canvas) {
    graph["11"].inputs.width = size.width;
    graph["11"].inputs.height = size.height;
    if (image !== null) {
      graph["4"] = { class_type: "LoadImage", inputs: { image } };
      graph["5"] = { class_type: "JoinImageWithAlpha", inputs: { image: ["4",0], alpha: ["4",1] } };
      graph[nodes.conditioning].inputs["images.image_1"] = ["5",0];
      graph[nodes.output].inputs.filename_prefix = templates["free-edit"][nodes.output].inputs.filename_prefix;
    }
  } else graph["4"].inputs.image = image;
  references.forEach((name, i) => {
    const load = String(20+i*2), alpha = String(21+i*2);
    graph[load] = { class_type: "LoadImage", inputs: { image: name } };
    graph[alpha] = { class_type: "JoinImageWithAlpha", inputs: { image: [load,0], alpha: [load,1] } };
    graph[nodes.conditioning].inputs["images.image_"+(i+2)] = [alpha,0];
  });
  graph[nodes.conditioning].inputs.prompt = instruction;
  return graph;
}
function buildStyleWorkflow(settings, size, seed, instruction, original, style, output, transparent = false, seriesLevel) {
  if (!style) throw new Error("请绑定风格参考图层。");
  if (!["transfer", "scene"].includes(output)) throw new Error("未知参考创作方式。");
  const request = instruction.trim();
  if (output === "transfer") {
    if (!original) throw new Error("请绑定原图图层。");
    const prompt = prompts.transfer(transparent, request);
    const graph = buildFreeWorkflow(settings, size, seed, prompt, original, [style]);
    graph[nodes.output].inputs.filename_prefix = "Ps7CE/style-transfer";
    return graph;
  }
  const prompt = request
    ? prompts.create(request)
    : series.PREFIX;
  // Use the requested canvas for sampling, independently of the reference aspect ratio.
  const graph = buildFreeWorkflow(settings, size, seed, prompt, style, [], "canvas");
  if (!request) series.attachSeriesPrompt(graph, seed, seriesLevel);
  graph[nodes.output].inputs.filename_prefix = "Ps7CE/style-" + output;
  return graph;
}
function buildBackgroundWorkflow(settings, image, size, seed, instruction) {
  if (!instruction || !instruction.trim()) throw new Error("请填写新背景的描述。");
  if (!image) throw new Error("未能读取图像，请重新选择取图来源。");
  if (!validCanvas(size)) throw new Error("背景处理尺寸无效。");
  const graph = newGraph("background", settings, seed);
  graph["4"].inputs.image = image;
  graph[nodes.conditioning].inputs.prompt = prompts.background(instruction);
  return graph;
}
function buildGraph({ operation, settings, size, seed, instruction, snapshot, image, reference, mask, references }) {
  switch (operation) {
    case "background": return buildBackgroundWorkflow(settings, image, size, seed, instruction);
    case "free": return buildFreeWorkflow(settings, size, seed, instruction, image, references, snapshot && snapshot.outputRatio);
    case "generate": return buildGenerationWorkflow(settings, size, seed, instruction);
    case "style": return buildStyleWorkflow(settings, size, seed, instruction, image, references[0], snapshot.styleOutput, snapshot.transparent, snapshot.seriesLevel);
    case "fusion": return buildFusionWorkflow(settings, image, reference, seed, instruction);
    case "edit": return buildEditWorkflow(settings, image, mask, seed, instruction);
    case "reference": return buildReferenceWorkflow(settings, image, reference, seed, instruction, snapshot.region, mask);
    default: return buildWorkflow(settings, image, seed, instruction, operation);
  }
}
function validateCapabilities(info, settings, seriesLevel, mode) {
  const canvas = mode === "free-canvas" || mode === "create";
  const name = mode === "text" || canvas ? "free-generate"
    : mode === "free" || mode === "transfer" ? "free-edit" : mode;
  const graphs = templates[name] ? [templates[name]] : Object.values(templates);
  const required = new Set(graphs.flatMap(graph => Object.values(graph).map(n => n.class_type)));
  if (canvas) {
    required.add("LoadImage");
    required.add("JoinImageWithAlpha");
  }
  if (mode === "create" && (seriesLevel === "low" || seriesLevel === "medium")) {
    required.delete("EmptyImage");
    required.delete("LatentMultiply");
  }
  const missing = [...required].filter(n => !info[n]);
  if (missing.length) throw new Error("ComfyUI 缺少内置节点，请更新或补齐：" + missing.join(", "));
  for (const [node, input, key] of [["UNETLoader", "unet_name", "unet"], ["CLIPLoader", "clip_name", "clip"], ["VAELoader", "vae_name", "vae"]]) {
    const fields = info[node].input && info[node].input.required;
    const choices = fields && fields[input] && fields[input][0];
    if (!Array.isArray(choices) || !choices.includes(settings[key])) throw new Error("找不到模型：" + settings[key] + "。请在连接设置中选择目标设备上的模型名称。");
  }
  if (seriesLevel) series.checkSeriesNodes(info, seriesLevel);
}
module.exports = { buildGraph, DEFAULTS, PROMPT, OPERATIONS, usesReference, usesMarkedInput, buildWorkflow, buildEditWorkflow, buildFusionWorkflow, buildReferenceWorkflow, buildGenerationWorkflow, buildFreeWorkflow, buildStyleWorkflow, buildBackgroundWorkflow, validateCapabilities };
