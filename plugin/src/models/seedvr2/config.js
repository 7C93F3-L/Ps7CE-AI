"use strict";
const DEFAULTS = Object.freeze({ seedUnet: "seedvr2_7b_int8_convrot.safetensors", seedVae: "seedvr2_ema_vae_fp16.safetensors" });

const scale = Object.freeze({
  min: 1, max: 8, initial: 2,
  valid(factor) { return Number.isFinite(factor) && factor >= this.min && factor <= this.max; }
});

module.exports = Object.freeze({
  id: "seedvr2", name: "SeedVR2", kind: "upscaler",
  legacySettings: true, defaults: DEFAULTS, fields: Object.freeze({ seedUnet: "seed-unet", seedVae: "seed-vae" }),
  missingSetting: "请在设置中填写 SeedVR2 模型名称。",
  scale, optionsKey: "ps7ce.upscale.v1", modes: Object.freeze(["upscale"]), preview: false, alpha: true,
  nodes: Object.freeze({ sampler: "54", output: "10" })
});
