"use strict";
const { cropBounds } = require("./pixels");
function materialReference(rgb, alpha, width, height) {
  const { placeBuffer, workingSize, resize } = require("./pixels");
  const { encodePNG } = require("./png");
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x] > 8) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  if (right <= left || bottom <= top) throw new Error("素材没有可用于融合的有效主体。");
  const crop = { left: Math.max(0, left - 8), top: Math.max(0, top - 8), right: Math.min(width, right + 8), bottom: Math.min(height, bottom + 8) };
  const full = { left: 0, top: 0, right: width, bottom: height }, w = crop.right - crop.left, h = crop.bottom - crop.top;
  const color = placeBuffer(rgb, width, height, 3, full, crop), mask = placeBuffer(alpha, width, height, 1, full, crop, true);
  for (let i = 0; i < mask.length; i++) for (let c = 0; c < 3; c++) color[i * 3 + c] = Math.round(color[i * 3 + c] * mask[i] / 255 + 255 - mask[i]);
  const size = workingSize(w, h, 768);
  return { ...size, png: encodePNG(resize(color, w, h, size.width, size.height, 3), size.width, size.height) };
}
// First margin is editable space for contact/cast shadows; second is scene context.
function placedRegion(bounds, documentWidth, documentHeight, fullCanvas = false) {
  const subject = {
    left: Math.max(0, Math.floor(bounds.left)), top: Math.max(0, Math.floor(bounds.top)),
    right: Math.min(documentWidth, Math.ceil(bounds.right)), bottom: Math.min(documentHeight, Math.ceil(bounds.bottom))
  };
  if (!Object.values(subject).every(Number.isFinite) || subject.right <= subject.left || subject.bottom <= subject.top) throw new Error("素材图层在画布内没有可用像素。");
  const region = cropBounds(subject, documentWidth, documentHeight, 0.3, fullCanvas ? 32000000 : 16000000);
  const crop = fullCanvas ? { left: 0, top: 0, right: documentWidth, bottom: documentHeight }
    : cropBounds(region, documentWidth, documentHeight, 0.25);
  const width = crop.right - crop.left, height = crop.bottom - crop.top;
  const mask = new Uint8Array(width * height);
  for (let y = region.top; y < region.bottom; y++) mask.fill(255, (y - crop.top) * width + region.left - crop.left, (y - crop.top) * width + region.right - crop.left);
  const placement = { left: (subject.left - crop.left) / width, top: (subject.top - crop.top) / height, right: (subject.right - crop.left) / width, bottom: (subject.bottom - crop.top) / height };
  return { subject, crop, mask, width, height, placement };
}
function relightRegion(bounds, documentWidth, documentHeight, fullCanvas = false) {
  const region = placedRegion(bounds, documentWidth, documentHeight, fullCanvas);
  if (fullCanvas) return region;
  // Give relighting the whole scene when its native raster fits the existing
  // capture budget. Keep the original local write mask and shadow allowance.
  if (documentWidth * documentHeight > 16000000) return region;
  const { placeBuffer } = require("./pixels");
  const crop = { left: 0, top: 0, right: documentWidth, bottom: documentHeight };
  const placement = { left: region.subject.left / documentWidth, top: region.subject.top / documentHeight, right: region.subject.right / documentWidth, bottom: region.subject.bottom / documentHeight };
  return { ...region, crop, width: documentWidth, height: documentHeight, placement, mask: placeBuffer(region.mask, region.width, region.height, 1, region.crop, crop, true) };
}

// Keep the generated lighting across the whole subject. Let shadows and
// reflections fade into the actual scene, with more room near the contact area.
function relightMask({ subjectAlpha, width, height, placement, mask, blendRadius }) {
  const { distanceTo, featherInside } = require("./blend");
  if (!subjectAlpha || !placement) return featherInside(mask, width, height, blendRadius);
  const distances = distanceTo(subjectAlpha, width, height, true);
  const extent = Math.max((placement.right - placement.left) * width, (placement.bottom - placement.top) * height);
  const margin = Math.max(64, Math.ceil(extent * 0.3));
  // A broad edge around the top can bring back a halo if H3 relit the sky.
  const edge = Math.min(margin * 0.35, Math.max(5, (blendRadius || 4) * 2));
  const solid = edge * 0.3;
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const base = Math.min(1, Math.max(0, 1 + (y - placement.bottom * height) / margin));
    const fade = edge + (margin - edge) * base * base;
    for (let i = y * width; i < (y + 1) * width; i++) {
      if (!mask[i] || distances[i] >= fade) continue;
      const t = Math.max(0, (distances[i] - solid) / (fade - solid));
      result[i] = Math.round(mask[i] * (1 - t * t * (3 - 2 * t)));
    }
  }
  return result;
}
module.exports = { placedRegion, relightRegion, materialReference, relightMask };
