"use strict";
const template = require("./workflows/upscale.json");
const { placeBuffer, selectionRegion, maskedRGBA } = require("../../pixels");
const { defaults: DEFAULTS, scale, nodes } = require("./config");
function validateFactor(factor) {
  if (!scale.valid(factor)) throw new Error("放大倍数请输入 " + scale.min + "～" + scale.max + " 之间的数字。");
}
function outputSize(width, height, factor) {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("处理范围无效。");
  validateFactor(factor);
  const w = Math.round(width * factor), h = Math.round(height * factor);
  if (w > 16384 || h > 16384) throw new Error("放大尺寸过大，请降低倍数或缩小输入范围。");
  // The official postprocessor returns even image dimensions.
  const size = { width: w - w % 2, height: h - h % 2 };
  if (size.width < 2 || size.height < 2) throw new Error("输入区域太小，请选择更大的范围。");
  return size;
}
function prepareInput(snapshot, factor) {
  const region = selectionRegion(snapshot.mask, snapshot.width, snapshot.height);
  const bounds = { left: Math.round(region.left * snapshot.width), top: Math.round(region.top * snapshot.height), right: Math.round(region.right * snapshot.width), bottom: Math.round(region.bottom * snapshot.height) };
  const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top;
  const full = { left: 0, top: 0, right: snapshot.width, bottom: snapshot.height };
  const rgb = placeBuffer(snapshot.foregroundRGB, snapshot.width, snapshot.height, 3, full, bounds);
  const alpha = placeBuffer(snapshot.contextAlpha, snapshot.width, snapshot.height, 1, full, bounds, true);
  const mask = placeBuffer(snapshot.mask, snapshot.width, snapshot.height, 1, full, bounds, true);
  for (let i = 0; i < alpha.length; i++) alpha[i] = Math.round(alpha[i] * mask[i] / 255);
  if (!alpha.some(value => value > 0)) throw new Error("处理范围内没有可放大的图像像素。");
  return { ...snapshot, operation: "upscale", width, height, factor, target: outputSize(width, height, factor), rgba: maskedRGBA(rgb, alpha), crop: { left: snapshot.crop.left + bounds.left, top: snapshot.crop.top + bounds.top, right: snapshot.crop.left + bounds.right, bottom: snapshot.crop.top + bounds.bottom } };
}
function buildWorkflow(settings, image, factor, seed = template[nodes.sampler].inputs.seed) {
  validateFactor(factor);
  if (!image) throw new Error("缺少待放大的图像。");
  const graph = JSON.parse(JSON.stringify(template));
  graph["1"].inputs.image = image;
  graph["52"].inputs.unet_name = settings.seedUnet || DEFAULTS.seedUnet;
  graph["51"].inputs.vae_name = settings.seedVae || DEFAULTS.seedVae;
  graph["57"].inputs["resize_type.multiplier"] = factor;
  graph[nodes.sampler].inputs.seed = seed;
  return graph;
}
function validateCapabilities(info, settings) {
  const missing = [...new Set(Object.values(template).map(node => node.class_type))].filter(name => !info[name]);
  if (missing.length) throw new Error("ComfyUI 缺少图像放大节点，请更新 ComfyUI 后重试。");
  for (const [node, input, key] of [["UNETLoader", "unet_name", "seedUnet"], ["VAELoader", "vae_name", "seedVae"]]) {
    const nodeInfo = info[node];
    const choices = nodeInfo && nodeInfo.input && nodeInfo.input.required && nodeInfo.input.required[input] && nodeInfo.input.required[input][0];
    if (!Array.isArray(choices) || !choices.includes(settings[key] || DEFAULTS[key])) throw new Error("找不到图像放大模型，请检查设置中的 SeedVR2 模型名称。");
  }
}
module.exports = { DEFAULTS, outputSize, prepareInput, buildWorkflow, validateCapabilities };
