"use strict";
const { resize, mark, outpaintRGBA } = require("../../pixels");
const { encodePNG } = require("../../png");
const { qualityInput } = require("../../quality");
const { inputSize, resizeRGBA } = require("../../free");
const { modelSize } = require("./config").resolution;
const { usesMarkedInput } = require("./workflow");

// Keep the Qwen-specific marked image, masks and RGBA reference convention together.
async function prepareInputs({ operation, settings, source, snapshot }, upload, onSize) {
  const { width, height } = snapshot;
  const base = settings.resolutionBase;
  const quality = operation === "enhance" ? qualityInput(snapshot.rgb, width, height, base) : null;
  if (quality) snapshot.qualityInput = {
    width: quality.width, height: quality.height, contentWidth: quality.contentWidth, contentHeight: quality.contentHeight
  };
  const size = quality ? { width: quality.width, height: quality.height } : modelSize(width, height, base);
  if (operation === "free") snapshot.outputSize = size;
  onSize(size);
  snapshot.blendRadius = Math.min(64, Math.max(4, Math.round(12 * Math.max(width / size.width, height / size.height))));
  const needsMask = ["reference", "edit", "outpaint", "remove"].includes(operation);
  const mask = needsMask ? resize(snapshot.mask, width, height, size.width, size.height, 1) : null;
  const inputs = { size, image: null, reference: null, mask: null, references: [] };
  if (source !== "text") {
    const input = inputSize(snapshot);
    const uploadSize = operation === "free" && snapshot.outputRatio === "canvas"
      ? modelSize(input.width, input.height, base, { reference: true }) : size;
    const rgba = ["free", "background", "style"].includes(operation);
    const marked = usesMarkedInput(operation);
    let pixels = rgba ? resizeRGBA(snapshot.foregroundRGB, snapshot.contextAlpha, input.width, input.height, uploadSize.width, uploadSize.height)
      : quality ? quality.rgb : resize(snapshot.rgb, width, height, size.width, size.height, 3);
    if (operation === "outpaint") pixels = outpaintRGBA(pixels, mask);
    if (marked) pixels = mark(pixels, mask);
    const label = operation === "outpaint" ? "canvas" : marked ? "marked" : "original";
    inputs.image = await upload(encodePNG(pixels, uploadSize.width, uploadSize.height, rgba || operation === "outpaint" ? 4 : 3), label);
  }
  if (snapshot.reference) inputs.reference = await upload(snapshot.reference.png, "reference");
  if (operation === "reference" || operation === "edit") {
    inputs.mask = await upload(encodePNG(mask, size.width, size.height, 1), "selection");
  }
  for (const ref of snapshot.freeReferences || []) {
    const target = modelSize(ref.width, ref.height, base, { reference: true });
    const rgba = resizeRGBA(ref.rgb, ref.alpha, ref.width, ref.height, target.width, target.height);
    inputs.references.push(await upload(encodePNG(rgba, target.width, target.height, 4), "free-reference"));
  }
  return inputs;
}
module.exports = { prepareInputs };
