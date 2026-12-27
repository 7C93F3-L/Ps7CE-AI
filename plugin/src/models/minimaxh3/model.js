"use strict";
const config = require("./config");
const template = require("./workflows/image.json");
const { promptFor } = require("./prompts");
const { prepareInputs } = require("./inputs");
const outpaint = require("./outpaint");

function validateCapabilities(info, settings, seriesLevel, operation) {
  const required = Object.values(template).map(node => node.class_type);
  if (operation !== "text") required.push("LoadImage");
  if (operation === "outpaint") required.push(...outpaint.nodes);
  const missing = required.filter(name => !info[name]);
  if (missing.length) throw new Error("ComfyUI 缺少节点：" + missing.join(", "));
  function choices(node, input) {
    const schema = info[node].input;
    const field = schema && schema.required && schema.required[input];
    return field && Array.isArray(field[0]) ? field[0] : [];
  }
  if (!choices("CLIPLoader", "type").includes("minimax")) throw new Error("请更新 ComfyUI 以支持 MiniMax。");
  for (const [node, input, key] of [["UNETLoader", "unet_name", "unet"], ["CLIPLoader", "clip_name", "clip"], ["VAELoader", "vae_name", "vae"]]) {
    if (!choices(node, input).includes(settings[key])) throw new Error("找不到模型：" + settings[key]);
  }
}

// Same conditioning node for text generation and editing. Its second output provides the latent.
function buildGraph({ operation, settings, size, seed, instruction, snapshot, images, mask }) {
  if (!config.resolution.validCanvas(size)) throw new Error("模型处理尺寸无效。");
  if (images.length > config.maxInputs) throw new Error("输入图像过多。");
  const { styleOutput, freeMode } = snapshot;
  const mode = operation === "style" && styleOutput === "transfer" ? "transfer"
    : operation === "free" && freeMode === "text" ? "text" : operation;
  if (!config.modes.includes(mode) || snapshot.seriesLevel) throw new Error("当前模型不支持此功能。");
  if (["free", "text", "edit", "reference", "background"].includes(mode) && !instruction.trim()) throw new Error("请填写提示词。");
  const expected = { text: 0, background: 1, enhance: 1, edit: 1, remove: 1, outpaint: 1, fusion: 2, transfer: 2, reference: 2 };
  if ((mode === "free" ? !images.length : images.length !== expected[mode]) || images.some(name => !name)) throw new Error("请检查输入图像。");
  if (mode === "outpaint" && (!snapshot.outpaintInfo || !snapshot.outpaintInfo.content || !snapshot.outpaintInfo.crop)) throw new Error("请重新读取扩图范围。");
  const graph = JSON.parse(JSON.stringify(template));
  graph["29"].inputs.unet_name = settings.unet;
  graph["30"].inputs.clip_name = settings.clip;
  graph["31"].inputs.vae_name = settings.vae;
  const cond = graph[config.nodes.conditioning].inputs;
  cond.prompt = promptFor(operation, instruction, snapshot);
  cond.width = size.width;
  cond.height = size.height;
  images.forEach((image, index) => {
    const id = String(45 + index);
    graph[id] = { class_type: "LoadImage", inputs: { image } };
    cond["images.image_" + (index + 1)] = [id, 0];
  });
  if (mode === "outpaint") outpaint.wireOutpaint(graph, config, size, snapshot, mask);
  graph[config.nodes.sampler].inputs.seed = seed;
  graph[config.nodes.sampler].inputs.steps = settings.steps;
  graph[config.nodes.output].inputs.filename_prefix += "-" + mode;
  return graph;
}
module.exports = Object.freeze({ ...config, prepareInputs, buildGraph, validateCapabilities });
