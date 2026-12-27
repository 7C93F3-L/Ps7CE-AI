"use strict";
const { resize, cutoutMask } = require("./pixels");
function generationTarget(bounds, width, height) {
  const crop = bounds ? { left: Math.max(0, Math.floor(bounds.left)), top: Math.max(0, Math.floor(bounds.top)), right: Math.min(width, Math.ceil(bounds.right)), bottom: Math.min(height, Math.ceil(bounds.bottom)) } : { left: 0, top: 0, right: width, bottom: height };
  const w = crop.right - crop.left, h = crop.bottom - crop.top;
  if (!Object.values(crop).every(Number.isFinite) || w <= 0 || h <= 0) throw new Error("生成范围没有覆盖画布。");
  if (w * h > 16000000) throw new Error("生成范围超过 1600 万像素，请缩小选区后重试。");
  return { crop, width: w, height: h };
}
function generatedAsset(rgb, alpha, sw, sh, width, height, mask) {
  if (rgb.length !== sw * sh * 3 || alpha.length !== sw * sh || mask.length !== width * height) throw new Error("生成素材尺寸不一致。");
  // Resize associated color, then unassociate: transparent RGB must not bleed
  // into soft edges when the generated material is scaled to the selection.
  const associated = new Uint8Array(sw * sh * 4);
  for (let i = 0; i < alpha.length; i++) {
    for (let c = 0; c < 3; c++) associated[i * 4 + c] = Math.round(rgb[i * 3 + c] * alpha[i] / 255);
    associated[i * 4 + 3] = alpha[i];
  }
  const scaled = resize(associated, sw, sh, width, height, 4), color = new Uint8Array(width * height * 3), rawAlpha = new Uint8Array(width * height);
  for (let i = 0; i < rawAlpha.length; i++) {
    const a = scaled[i * 4 + 3]; rawAlpha[i] = a;
    for (let c = 0; c < 3; c++) color[i * 3 + c] = a ? Math.min(255, Math.round(scaled[i * 4 + c] * 255 / a)) : 0;
  }
  let finalAlpha;
  try { finalAlpha = cutoutMask(rawAlpha, new Uint8Array(rawAlpha.length).fill(255)); }
  catch (_) { throw new Error("模型未生成有效的透明素材，已停止回填。请描述具体主体并重新生成。"); }
  for (let i = 0; i < finalAlpha.length; i++) finalAlpha[i] = Math.round(finalAlpha[i] * mask[i] / 255);
  if (!finalAlpha.some(value => value > 32)) throw new Error("素材未落入有效选区，请扩大选区或调整描述后重试。");
  return { rgb: color, alpha: finalAlpha };
}
module.exports = { generationTarget, generatedAsset };
