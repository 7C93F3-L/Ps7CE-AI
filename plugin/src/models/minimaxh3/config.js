"use strict";
module.exports = Object.freeze({
  id: "minimaxh3", name: "MiniMax H3", kind: "editor",
  fields: Object.freeze({ unet: "h3-unet", clip: "h3-clip", vae: "h3-vae" }),
  defaults: Object.freeze({
    unet: "minimax_h3_image_pruned_int8_convrot.safetensors",
    clip: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    vae: "minimax_h3_image_vae_fp16.safetensors",
    steps: 6
  }),
  modes: Object.freeze(["free", "text", "remove", "edit", "reference", "fusion", "outpaint",
    "background", "transfer", "enhance"]),
  alpha: false, maxInputs: 16, preview: true,
  nodes: Object.freeze({ conditioning: "32", sampler: "38", output: "9" }),
  resolution: require("./resolution"),
  precisionKey: "ps7ce.resolution.minimaxh3.v1", defaultPrecision: "fast",
  fullCanvas: true,
  separateFusion: true,
  hints: Object.freeze({
    edit: "请写明修改对象。整图生成，选区转为可编辑蒙版。",
    remove: "留空时用红线定位。结果保留整图和选区蒙版。",
    reference: "请写明替换对象，选区限制显示范围。未改动时隐藏参考层。",
    fusion: "选中摆好的素材图层，按背景光照融合。选区用作蒙版。",
    outpaint: "整图扩展，按选区或透明边缘添加蒙版。",
    background: "整图更换背景，有选区时添加可编辑蒙版。",
    free: "多图推荐使用 <Picture 1> 等编号。选区转为蒙版。",
    text: "按画布生成，有选区时添加可编辑蒙版。",
    transfer: "按原图构图迁移风格，选区转为蒙版。",
    enhance: "整图优化，选区转为蒙版。细节可能重绘。"
  }),
  resolutionHint: "整图按基准面积生成，再还原至画布大小。高清需要更多显存。"
});
