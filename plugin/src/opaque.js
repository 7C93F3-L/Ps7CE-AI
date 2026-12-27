"use strict";
const { placeAlpha, placeBuffer, resize } = require("./pixels");
// Opaque editing tasks must inspect alpha before Photoshop can matte it white.
function opaqueResult(data, width, height, components, actual, fullWidth, fullHeight, snapshot) {
  const bounds = { left: 0, top: 0, right: fullWidth, bottom: fullHeight };
  const alpha = placeAlpha(data, width, height, components, actual, bounds);
  const sourceMask = snapshot.mask || new Uint8Array(snapshot.width * snapshot.height).fill(255);
  let mask;
  if (snapshot.operation === "enhance" && snapshot.qualityInput) {
    const input = snapshot.qualityInput;
    if (fullWidth !== input.width || fullHeight !== input.height) throw new Error("画质输出尺寸与输入不符，已停止回填以避免错位。");
    const content = { left: 0, top: 0, right: input.contentWidth, bottom: input.contentHeight };
    mask = placeBuffer(resize(sourceMask, snapshot.width, snapshot.height, input.contentWidth, input.contentHeight, 1), input.contentWidth, input.contentHeight, 1, content, bounds, true);
  } else mask = resize(sourceMask, snapshot.width, snapshot.height, fullWidth, fullHeight, 1);
  let total = 0, missing = 0;
  for (let i = 0; i < alpha.length; i++) {
    total += mask[i];
    if (alpha[i] < 224) missing += mask[i];
  }
  if (!total) throw new Error("选区没有覆盖有效画布像素。");
  if (missing / total > 0.01) throw new Error("模型结果在处理区域内出现异常透明，已停止回填，避免生成白块。请重新生成，或切换处理精度。原图未修改。");
  return placeBuffer(data, width, height, components, actual, bounds, false, false);
}
// An editable mask may later reveal every pixel, so validate the entire output.
function canvasRGB(data, width, height, components, actual, fullWidth, fullHeight, snapshot) {
  const size = snapshot.outputSize;
  if ((size && (size.width !== fullWidth || size.height !== fullHeight)) ||
      width !== fullWidth || height !== fullHeight || actual.left !== 0 || actual.top !== 0 ||
      actual.right !== fullWidth || actual.bottom !== fullHeight || data.length !== width * height * components) {
    throw new Error("整图输出尺寸不符，已停止回填以避免错位。");
  }
  if (components === 4) {
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 224) throw new Error("模型结果在处理区域内出现异常透明，已停止回填，避免生成白块。");
    }
  }
  const rgb = components === 3 ? data : placeBuffer(data, width, height, components, actual, actual, false, false);
  const result = resize(rgb, width, height, snapshot.width, snapshot.height, 3);
  if (snapshot.enhanceLayer) {
    for (let i = 0; i < snapshot.contextAlpha.length; i++) {
      if (snapshot.contextAlpha[i] > 0 && snapshot.contextAlpha[i] < 255) {
        result.set(snapshot.foregroundRGB.subarray(3 * i, 3 * i + 3), 3 * i);
      }
    }
  }
  return result;
}
module.exports = { opaqueResult, canvasRGB };
