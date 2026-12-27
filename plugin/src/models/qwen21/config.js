"use strict";
const MAX_INPUTS = 10;
const DEFAULTS = Object.freeze({
  unet: "qwen_image_2.1_int8_convrot.safetensors",
  clip: "qwen3vl_8b_int8_convrot.safetensors",
  vae: "qwen_image_2.1_vae_bf16.safetensors",
  steps: 25
});

module.exports = Object.freeze({
  id: "qwen21", name: "Qwen Image 2.1", shortName: "Qwen", kind: "editor",
  legacySettings: true, defaults: DEFAULTS, fields: Object.freeze({ unet: "unet", clip: "clip", vae: "vae" }),
  modes: Object.freeze(["remove", "edit", "reference", "fusion", "outpaint", "cutout", "background",
    "generate", "create", "series", "transfer", "enhance", "free", "text"]),
  maxInputs: MAX_INPUTS, preview: true, alpha: true,
  nodes: Object.freeze({ conditioning: "6", sampler: "8", output: "10", describe: "20", description: "21" }),
  resolution: require("../../resolution"),
  precisionKey: "ps7ce.resolution.v1", seriesKey: "ps7ce.seriesLevel.v1",
  defaultPrecision: "balanced"
});
