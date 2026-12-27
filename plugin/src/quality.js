"use strict";
const { resize, placeBuffer, maskedRGBA, modelScale, modelSize } = require("./pixels");
const { finishPatch } = require("./blend");
function qualityBounds(bounds, width, height, selection) {
  if (![width, height, bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite) || width <= 0 || height <= 0 || bounds.right <= bounds.left || bounds.bottom <= bounds.top) throw new Error("取图范围为空或无效。");
  const pad = selection ? Math.max(64, Math.ceil(Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top) * 0.25)) : 0;
  const crop = { left: Math.max(0, Math.floor(bounds.left - pad)), top: Math.max(0, Math.floor(bounds.top - pad)), right: Math.min(width, Math.ceil(bounds.right + pad)), bottom: Math.min(height, Math.ceil(bounds.bottom + pad)) };
  const count = (crop.right - crop.left) * (crop.bottom - crop.top);
  if (crop.right <= crop.left || crop.bottom <= crop.top) throw new Error("取图范围为空或位于画布外。");
  if (count > 32000000) throw new Error("取图范围超过 3200 万像素，请使用较小选区。");
  return crop;
}
function qualityInput(rgb, width, height, base) {
  const size = modelSize(width, height, base, { pad: true });
  const scale = Math.min(modelScale(width, height, base), size.width / width, size.height / height);
  const contentWidth = Math.max(1, Math.round(width * scale)), contentHeight = Math.max(1, Math.round(height * scale));
  const source = resize(rgb, width, height, contentWidth, contentHeight, 3);
  const padded = new Uint8Array(size.width * size.height * 3);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    const i = (Math.min(y, contentHeight - 1) * contentWidth + Math.min(x, contentWidth - 1)) * 3;
    padded.set(source.subarray(i, i + 3), (y * size.width + x) * 3);
  }
  return { ...size, contentWidth, contentHeight, rgb: padded };
}
function qualityPatch(generated, width, height, snapshot) {
  const input = snapshot.qualityInput;
  if (!input || width !== input.width || height !== input.height || generated.length !== width * height * 3) throw new Error("画质输出尺寸与输入不符，已停止回填以避免错位。");
  const cropped = placeBuffer(generated, width, height, 3, { left: 0, top: 0, right: width, bottom: height }, { left: 0, top: 0, right: input.contentWidth, bottom: input.contentHeight });
  const rgb = resize(cropped, input.contentWidth, input.contentHeight, snapshot.width, snapshot.height, 3);
  if (!snapshot.enhanceLayer) return finishPatch(snapshot.rgb, rgb, snapshot.mask, snapshot.width, snapshot.height, snapshot.blendRadius || 8, "enhance");
  // Preserve soft edge colors and alpha instead of matting transparent pixels twice.
  for (let i = 0; i < snapshot.contextAlpha.length; i++) if (snapshot.contextAlpha[i] !== 255) rgb.set(snapshot.foregroundRGB.subarray(i * 3, i * 3 + 3), i * 3);
  return maskedRGBA(rgb, snapshot.contextAlpha);
}
module.exports = { qualityBounds, qualityInput, qualityPatch };
