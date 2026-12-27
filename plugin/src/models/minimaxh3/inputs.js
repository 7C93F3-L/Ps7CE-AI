"use strict";
const { resize } = require("../../pixels");
const { distanceTo } = require("../../blend");
const { encodePNG } = require("../../png");
const { inputSize } = require("../../free");
const { maxInputs, resolution } = require("./config");
const { prepareOutpaint } = require("./outpaint");

// ComfyUI scales H3 references separately from the output canvas. Avoid upsampling
// a small PS layer just to send it over HTTP. Composite reference alpha onto white.
function referenceSize(width, height, base) {
  const scale = Math.min(1, base / Math.sqrt(width * height), 2048 / Math.min(width, height), 8192 / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}
function referencePNG(ref, base) {
  const { rgb, alpha, width, height } = ref;
  const { w, h } = referenceSize(width, height, base);
  const opaque = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) opaque[i] = Math.round(255 + (rgb[i] - 255) * alpha[Math.floor(i / 3)] / 255);
  return encodePNG(resize(opaque, width, height, w, h, 3), w, h, 3);
}
// Mark only the outside of the selection on a resized RGB copy. A separate mask
// or a solid fill can be copied verbatim by H3. The PS mask stays untouched.
function outlineSelection(rgb, mask, width, height) {
  if (!mask.some(value => value > 0)) throw new Error("请扩大选区后重试。");
  const distance = distanceTo(mask, width, height, true);
  const thickness = Math.max(1, Math.min(24, Math.round(Math.min(width, height) / 112)));
  let outlined = false;
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] <= 0 || distance[i] > thickness) continue;
    rgb[3 * i] = 255;
    rgb[3 * i + 1] = rgb[3 * i + 2] = 0;
    outlined = true;
  }
  return outlined;
}
async function prepareInputs({ operation, settings, source, snapshot, instruction = "" }, upload, onSize) {
  const { width, height, reference, freeReferences = [] } = snapshot;
  if (freeReferences.length + (source === "text" ? 0 : 1) > maxInputs) throw new Error("输入图像过多。");
  const base = settings.resolutionBase;
  const size = resolution.modelSize(width, height, base);
  onSize(size);
  snapshot.outputSize = size;
  snapshot.blendRadius = Math.min(64, Math.max(4, Math.round(12 * Math.max(width / size.width, height / size.height))));
  if (operation === "enhance") {
    snapshot.qualityInput = { ...size, contentWidth: size.width, contentHeight: size.height };
  }
  const inputs = { size, images: [], reference: null };
  const input = inputSize(snapshot);
  const { w, h } = referenceSize(input.width, input.height, base);
  if (operation === "outpaint") {
    const mask = prepareOutpaint(snapshot, size, w, h);
    const canvas = resize(snapshot.rgb, width, height, w, h, 3);
    inputs.images.push(await upload(encodePNG(canvas, w, h, 3), "original"));
    inputs.mask = await upload(mask, "selection");
    return inputs;
  }
  if (operation === "fusion" && (!reference || reference.width !== width || reference.height !== height ||
      !reference.rgb || reference.rgb.length !== width * height * 3)) {
    throw new Error("素材与场景尺寸不一致，请重新取图。");
  }
  // Fusion encodes both canvases without modifying either pixel buffer.
  const fitCanvas = rgb => operation === "fusion" && w === width && h === height
    ? rgb : resize(rgb, input.width, input.height, w, h, 3);
  if (source !== "text") {
    const rgb = fitCanvas(snapshot.rgb);
    if (operation === "remove" && !instruction.trim()) {
      const mask = resize(snapshot.mask, width, height, w, h, 1);
      snapshot.selectionOutlined = outlineSelection(rgb, mask, w, h);
      inputs.images.push(await upload(encodePNG(rgb, w, h, 3), snapshot.selectionOutlined ? "marked" : "original"));
      return inputs;
    }
    inputs.images.push(await upload(encodePNG(rgb, w, h, 3), "original"));
  }
  if (reference) {
    // Both fusion inputs must keep the same canvas, including the white margins.
    const png = operation === "fusion"
      ? encodePNG(fitCanvas(reference.rgb), w, h, 3)
      : reference.png;
    inputs.reference = await upload(png, "reference");
    inputs.images.push(inputs.reference);
  }
  for (const ref of freeReferences) inputs.images.push(await upload(referencePNG(ref, base), "free-reference"));
  return inputs;
}
module.exports = { prepareInputs };
