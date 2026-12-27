"use strict";
const { modelScale, modelSize } = require("./resolution");
function cropBounds(selection, width, height, contextRatio = 0.25, maxPixels = 16000000) {
  const w = selection.right - selection.left, h = selection.bottom - selection.top;
  if (!(w > 0 && h > 0)) throw new Error("请先建立非空选区。");
  const padding = Math.max(64, Math.ceil(Math.max(w, h) * contextRatio));
  const b = { left: Math.max(0, Math.floor(selection.left - padding)), top: Math.max(0, Math.floor(selection.top - padding)), right: Math.min(width, Math.ceil(selection.right + padding)), bottom: Math.min(height, Math.ceil(selection.bottom + padding)) };
  if (b.right <= b.left || b.bottom <= b.top) throw new Error("选区位于画布之外。");
  if ((b.right - b.left) * (b.bottom - b.top) > maxPixels) throw new Error("处理范围超过 " + (maxPixels / 10000) + " 万像素，请缩小画布或选区后重试。");
  return b;
}
function workingSize(width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(32, Math.round(width * scale / 32) * 32), height: Math.max(32, Math.round(height * scale / 32) * 32) };
}
function resize(data, sw, sh, dw, dh, channels) {
  if (data.length !== sw * sh * channels) throw new Error("图像缓冲区尺寸不一致。");
  const out = new Uint8Array(dw * dh * channels);
  for (let y = 0; y < dh; y++) {
    const sy = Math.max(0, Math.min(sh - 1, (y + 0.5) * sh / dh - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, sh - 1), fy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.max(0, Math.min(sw - 1, (x + 0.5) * sw / dw - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, sw - 1), fx = sx - x0;
      for (let c = 0; c < channels; c++) {
        const a = data[(y0 * sw + x0) * channels + c] * (1 - fx) + data[(y0 * sw + x1) * channels + c] * fx;
        const b = data[(y1 * sw + x0) * channels + c] * (1 - fx) + data[(y1 * sw + x1) * channels + c] * fx;
        out[(y * dw + x) * channels + c] = Math.round(a * (1 - fy) + b * fy);
      }
    }
  }
  return out;
}
function mark(rgb, mask, opacity = 1) {
  if (rgb.length !== mask.length * 3) throw new Error("选区和图像尺寸不一致。");
  const out = new Uint8Array(rgb);
  for (let i = 0; i < mask.length; i++) {
    const a = mask[i] / 255 * opacity;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(rgb[i * 3 + c] * (1 - a) + [255, 0, 255][c] * a);
  }
  return out;
}
function maskedRGBA(rgb, mask) {
  if (rgb.length !== mask.length * 3) throw new Error("回填图像与原始遮罩尺寸不一致。");
  const out = new Uint8Array(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      out[i * 4] = rgb[i * 3]; out[i * 4 + 1] = rgb[i * 3 + 1]; out[i * 4 + 2] = rgb[i * 3 + 2];
      out[i * 4 + 3] = mask[i];
    }
  }
  return out;
}
// Place a possibly trimmed Imaging API buffer onto the requested full-resolution crop.
function placeBuffer(data, sw, sh, channels, actual, crop, gray = false, applyAlpha = true) {
  const width = crop.right - crop.left, height = crop.bottom - crop.top;
  if (data.length !== sw * sh * channels || sw !== actual.right - actual.left || sh !== actual.bottom - actual.top) throw new Error("PS 返回的像素比例不一致，已停止以避免坐标偏移。");
  const out = new Uint8Array(width * height * (gray ? 1 : 3));
  if (!gray && applyAlpha) out.fill(255);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const dx = x + actual.left - crop.left, dy = y + actual.top - crop.top;
    if (dx < 0 || dy < 0 || dx >= width || dy >= height) continue;
    const si = (y * sw + x) * channels, di = (dy * width + dx) * (gray ? 1 : 3);
    if (gray) out[di] = data[si];
    else {
      const a = applyAlpha && channels === 4 ? data[si + 3] / 255 : 1;
      for (let c = 0; c < 3; c++) out[di + c] = Math.round(data[si + c] * a + 255 * (1 - a));
    }
  }
  return out;
}
function selectionRegion(mask, width, height) {
  if (mask.length !== width * height) throw new Error("选区尺寸不一致。");
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (mask[y * width + x] > 0) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  if (right <= left || bottom <= top) throw new Error("请先建立非空选区。");
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
}
function placeAlpha(data, sw, sh, components, actual, crop) {
  if (![3, 4].includes(components) || data.length !== sw * sh * components) throw new Error("原图透明度格式不支持。");
  const alpha = new Uint8Array(sw * sh);
  if (components === 3) alpha.fill(255);
  else for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  return placeBuffer(alpha, sw, sh, 1, actual, crop, true);
}
function edgeTransparency(alpha, width, height) {
  if (alpha.length !== width * height || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error("扩展透明度尺寸不一致。");
  const mask = new Uint8Array(alpha.length), queue = new Uint32Array(alpha.length);
  let head = 0, tail = 0;
  function add(i) { if (!mask[i] && alpha[i] < 255) { mask[i] = 255; queue[tail++] = i; } }
  for (let x = 0; x < width; x++) { add(x); add((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { add(y * width); add(y * width + width - 1); }
  while (head < tail) {
    const i = queue[head++], x = i % width;
    if (x > 0) add(i - 1);
    if (x + 1 < width) add(i + 1);
    if (i >= width) add(i - width);
    if (i + width < alpha.length) add(i + width);
  }
  if (!tail) throw new Error("画布四周没有透明区域。请先扩为透明画布，或画选区指定补全范围。");
  return mask;
}
function prepareOutpaint(mask, alpha) {
  if (mask.length !== alpha.length) throw new Error("扩展选区与透明度尺寸不一致。");
  const transparencyProtection = mask.some((v, i) => v > 0 && alpha[i] < 255);
  const result = new Uint8Array(mask.length);
  let fillPixels = 0, contextPixels = 0, protectedPixels = 0;
  for (let i = 0; i < mask.length; i++) {
    result[i] = transparencyProtection ? Math.round(mask[i] * (255 - alpha[i]) / 255) : mask[i];
    if (result[i]) fillPixels++;
    if (!result[i] && alpha[i] === 255) contextPixels++;
    if (transparencyProtection && mask[i] && alpha[i] === 255) protectedPixels++;
  }
  if (!fillPixels) throw new Error("没有可补全的区域，请扩大透明画布，或调整补全选区。");
  if (!contextPixels) throw new Error("选区周边没有可参考的原图，请让补全区域靠近原图边缘，并保留周边内容。");
  return { mask: result, transparencyProtection, protectedPixels };
}
function outpaintRGBA(rgb, mask) {
  if (rgb.length !== mask.length * 3) throw new Error("扩展图像与遮罩尺寸不一致。");
  const rgba = new Uint8Array(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = mask[i] === 255 ? 255 : rgb[i * 3 + c];
    rgba[i * 4 + 3] = 255 - mask[i];
  }
  return rgba;
}
function assertOutpaintCoverage(alpha, mask) {
  if (alpha.length !== mask.length) throw new Error("扩展结果透明度尺寸不一致。");
  let expected = 0, missing = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] >= 240) { expected++; if (alpha[i] < 64) missing++; }
  // Ignore sparse VAE alpha noise but reject a visibly unfilled part of the canvas.
  if (expected && missing / expected > 0.01) throw new Error("扩展结果仍有明显透明缺口，已停止自动回填。结果已保留，可重新生成。");
}
function cutoutMask(generatedAlpha, originalAlpha) {
  if (generatedAlpha.length !== originalAlpha.length || !generatedAlpha.length) throw new Error("抠图蒙版尺寸不一致。");
  const mask = new Uint8Array(generatedAlpha.length);
  let transparent = 0, foreground = 0;
  for (let i = 0; i < mask.length; i++) {
    const value = generatedAlpha[i] <= 8 ? 0 : generatedAlpha[i] >= 247 ? 255 : generatedAlpha[i];
    mask[i] = Math.min(value, originalAlpha[i]);
    if (mask[i] < 32) transparent++;
    if (mask[i] > 32) foreground++;
  }
  const minimum = Math.max(1, Math.ceil(mask.length * 0.001));
  if (transparent < minimum || foreground < minimum) throw new Error("模型未生成有效的透明主体蒙版，已停止回填。结果已保留，可调整主体说明后重试。");
  return mask;
}
module.exports = { cropBounds, workingSize, modelScale, modelSize, resize, mark, maskedRGBA, placeBuffer, selectionRegion, placeAlpha, edgeTransparency, prepareOutpaint, outpaintRGBA, assertOutpaintCoverage, cutoutMask };
