"use strict";
const OPERATIONS = Object.freeze({ remove: "局部移除", edit: "局部修改", reference: "参考图替换", fusion: "图像融合", outpaint: "画布扩展", cutout: "背景编辑", generate: "文生素材", style: "参考创作", enhance: "画质提升", upscale: "图像放大", free: "自由编辑" });
const usesReference = operation => operation === "reference" || operation === "fusion";
const seriesLabels = Object.freeze({ low: "微调", medium: "适中", high: "大幅" });
module.exports = { OPERATIONS, usesReference, seriesLabels };
