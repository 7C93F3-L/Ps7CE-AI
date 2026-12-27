"use strict";

// Only explicitly registered models can participate in the panel.
function createRegistry(list) {
  list = [...list];
  const models = new Map(), fields = new Set(["server"]);
  for (const model of list) {
    if (!model.id || models.has(model.id)) throw new Error("模型编号重复或为空：" + model.id);
    if (!["editor", "upscaler"].includes(model.kind) || !model.nodes || !model.fields ||
        !model.nodes.output || !model.nodes.sampler || !Array.isArray(model.modes) ||
        (model.kind === "editor" && (!model.resolution || typeof model.prepareInputs !== "function" ||
          !Number.isInteger(model.maxInputs) || model.maxInputs < 0)) ||
        (model.kind === "upscaler" && (!model.scale || typeof model.prepareInput !== "function")) ||
        typeof model.buildGraph !== "function" || typeof model.validateCapabilities !== "function") {
      throw new Error("模型配置不完整：" + model.id);
    }
    for (const id of Object.values(model.fields)) {
      if (fields.has(id)) throw new Error("模型设置控件重复：" + id);
      fields.add(id);
    }
    models.set(model.id, model);
  }
  function resolve(kind, preferred) {
    const saved = models.get(preferred);
    return saved && saved.kind === kind ? saved : list.find(model => model.kind === kind);
  }
  return Object.freeze({ all: Object.freeze(list), resolve });
}

const registry = createRegistry([
  require("./qwen21/model"),
  require("./minimaxh3/model"),
  require("./seedvr2/model")
]);

function supports(model, mode) {
  if (!model || !model.modes.includes(mode)) return false;
  if (mode === "generate" || mode === "cutout") return model.alpha === true;
  return true;
}

function assertSupported(model, mode, inputCount = 0) {
  if (!supports(model, mode)) throw new Error("当前模型不支持此功能。");
  if (inputCount > model.maxInputs) throw new Error("当前模型最多输入" + model.maxInputs + "张图像，请减少参考图。");
}
module.exports = { registry, createRegistry, supports, assertSupported };
