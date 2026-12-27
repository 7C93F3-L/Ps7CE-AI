"use strict";
const { placeAlpha, placeBuffer, resize } = require("./pixels");
const { resizeRGBA } = require("./free");
function backgroundPatch(data, width, height, components, actual, fullWidth, fullHeight, snapshot) {
  const bounds = { left: 0, top: 0, right: fullWidth, bottom: fullHeight };
  const alpha = placeAlpha(data, width, height, components, actual, bounds);
  const rgb = placeBuffer(data, width, height, components, actual, bounds, false, false);
  if (snapshot.mask.length !== snapshot.width * snapshot.height) throw new Error("背景更换选区尺寸不一致。");
  // Preserve framing and check only the area being written. Never crop the scene
  // to hide transparent holes: that would shift the subject and selection.
  const workingMask = resize(snapshot.mask, snapshot.width, snapshot.height, fullWidth, fullHeight, 1);
  let total = 0, missing = 0;
  for (let i = 0; i < alpha.length; i++) {
    total += workingMask[i];
    if (alpha[i] < 224) missing += workingMask[i];
    if (alpha[i] >= 247) alpha[i] = 255;
  }
  if (!total) throw new Error("选区没有覆盖有效画布像素。");
  if (missing / total > 0.01) throw new Error(snapshot.operation === "style" ? "完整画面出现明显透明区域，请调整描述后重试。" : "背景更换结果仍有明显透明区域，请调整背景描述后重试。");
  const patch = resizeRGBA(rgb, alpha, fullWidth, fullHeight, snapshot.width, snapshot.height);
  for (let i = 0; i < snapshot.mask.length; i++) {
    patch[i * 4 + 3] = Math.round(patch[i * 4 + 3] * snapshot.mask[i] / 255);
    if (!patch[i * 4 + 3]) patch.fill(0, i * 4, i * 4 + 3);
  }
  return patch;
}
module.exports = { backgroundPatch };
