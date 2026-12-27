"use strict";
// Chamfer distance; all blending stays inside the submitted selection.
function distanceTo(mask, width, height, selected) {
  const d = new Float32Array(mask.length);
  for (let i = 0; i < d.length; i++) d[i] = (mask[i] > 0) === selected ? 0 : 1e6;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (x) d[i] = Math.min(d[i], d[i - 1] + 1);
    if (y) d[i] = Math.min(d[i], d[i - width] + 1);
    if (x && y) d[i] = Math.min(d[i], d[i - width - 1] + 1.4142);
    if (x + 1 < width && y) d[i] = Math.min(d[i], d[i - width + 1] + 1.4142);
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x;
    if (x + 1 < width) d[i] = Math.min(d[i], d[i + 1] + 1);
    if (y + 1 < height) d[i] = Math.min(d[i], d[i + width] + 1);
    if (x + 1 < width && y + 1 < height) d[i] = Math.min(d[i], d[i + width + 1] + 1.4142);
    if (x && y + 1 < height) d[i] = Math.min(d[i], d[i + width - 1] + 1.4142);
  }
  return d;
}
function featherInside(mask, width, height, radius) {
  if (!radius) return new Uint8Array(mask);
  const distance = distanceTo(mask, width, height, false), result = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    const t = Math.min(1, distance[i] / radius);
    result[i] = Math.round(mask[i] * t * t * (3 - 2 * t));
  }
  return result;
}
function solve(matrix, vector) {
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    if (Math.abs(a[col][col]) < 1e-8) return [0, 0, 0];
    const v = a[col][col];
    for (let j = col; j < 4; j++) a[col][j] /= v;
    for (let row = 0; row < 3; row++) if (row !== col) {
      const m = a[row][col];
      for (let j = col; j < 4; j++) a[row][j] -= m * a[col][j];
    }
  }
  return a.map(row => row[3]);
}
function matchBoundary(original, generated, mask, width, height, radius, contextAlpha = null) {
  if (original.length !== generated.length || original.length !== mask.length * 3) throw new Error("融合图像尺寸不一致。");
  const distance = distanceTo(mask, width, height, true);
  const matrix = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], vectors = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const step = Math.max(1, Math.floor(Math.max(width, height) / 512));
  let samples = 0;
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    const i = y * width + x;
    if (mask[i] || (contextAlpha && contextAlpha[i] !== 255) || distance[i] < 2 || distance[i] > radius * 3) continue;
    const basis = [1, x / width - 0.5, y / height - 0.5];
    // Reject large structural changes; they cannot be corrected by a color plane.
    if ([0, 1, 2].some(c => Math.abs(original[i * 3 + c] - generated[i * 3 + c]) > 48)) continue;
    samples++;
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) matrix[a][b] += basis[a] * basis[b];
      for (let c = 0; c < 3; c++) vectors[c][a] += basis[a] * (original[i * 3 + c] - generated[i * 3 + c]);
    }
  }
  if (samples < 24) return generated;
  const coefficients = vectors.map(v => solve(matrix, v)), out = new Uint8Array(generated);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (!mask[i]) continue;
    for (let c = 0; c < 3; c++) {
      const p = coefficients[c], delta = Math.max(-40, Math.min(40, p[0] + p[1] * (x / width - 0.5) + p[2] * (y / height - 0.5)));
      out[i * 3 + c] = Math.max(0, Math.min(255, Math.round(generated[i * 3 + c] + delta)));
    }
  }
  return out;
}
function matchOutpaintColor(original, generated, mask, width, height, radius, contextAlpha) {
  if (original.length !== generated.length || original.length !== mask.length * 3) throw new Error("融合图像尺寸不一致。");
  const distance = distanceTo(mask, width, height, true), differences = [[], [], []];
  const step = Math.max(1, Math.floor(Math.max(width, height) / 512));
  const band = Math.max(4, radius || 12);
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    const i = y * width + x;
    // Exclude the model's regenerated seam and transparent canvas. A robust
    // constant offset cannot extrapolate an unstable color slope into the hole.
    if (mask[i] || !contextAlpha || contextAlpha[i] !== 255 || distance[i] < band || distance[i] > band * 4) continue;
    const deltas = [0, 1, 2].map(c => original[i * 3 + c] - generated[i * 3 + c]);
    if (deltas.some(value => Math.abs(value) > 48)) continue;
    for (let c = 0; c < 3; c++) differences[c].push(deltas[c]);
  }
  if (differences[0].length < 24) return generated;
  const offsets = differences.map(values => {
    values.sort((a, b) => a - b);
    return Math.max(-24, Math.min(24, values[Math.floor(values.length / 2)]));
  });
  return Uint8Array.from(generated, (value, i) => Math.max(0, Math.min(255, value + offsets[i % 3])));
}
// For rectangular automatic extensions, measure the colour shift along each
// edge on the last known row/column. Fade the correction into new pixels only.
function matchExtensionEdges(generated, snapshot) {
  const { rgb, mask, contextAlpha, width, height, outpaintInfo, blendRadius } = snapshot;
  if (!outpaintInfo || !outpaintInfo.automatic || !outpaintInfo.content || !contextAlpha) return;
  const { left, top, right, bottom } = outpaintInfo.content;
  const radius = Math.max(2, Math.round((blendRadius || 12) / 2));
  const reach = radius * 16;
  function edge(start, stride, length, outward, gap) {
    if (!gap) return;
    for (let p = 0; p < length; p++) {
      const i = start + p * stride;
      if (contextAlpha[i] !== 255 || mask[i] || mask[i + outward] !== 255) continue;
      const delta = [0, 0, 0];
      let count = 0;
      for (let n = Math.max(0, p - radius); n <= Math.min(length - 1, p + radius); n++) {
        const j = start + n * stride;
        if (contextAlpha[j] !== 255 || mask[j]) continue;
        const k = j * 3;
        const r = rgb[k] - generated[k], g = rgb[k+1] - generated[k+1], b = rgb[k+2] - generated[k+2];
        if (Math.max(Math.abs(r), Math.abs(g), Math.abs(b)) > 48) continue;
        delta[0] += r; delta[1] += g; delta[2] += b;
        count++;
      }
      if (count < Math.min(radius, length)) continue;
      // Taper where two new margins meet, so strips stop without a hard corner.
      const along = stride === 1 ? left : top, limit = stride === 1 ? width : height;
      const taper = Math.min(1, along ? p / radius : 1, along + length < limit ? (length - 1 - p) / radius : 1);
      for (let c = 0; c < 3; c++) delta[c] = taper * Math.max(-24, Math.min(24, delta[c] / count));
      for (let d = 1; d <= gap && d <= reach; d++) {
        const j = i + d * outward;
        if (mask[j] !== 255) break;
        const t = (d - 1) / reach, weight = 1 - t * t * (3 - 2 * t);
        for (let c = 0; c < 3; c++) {
          const k = j * 3 + c;
          generated[k] = Math.max(0, Math.min(255, Math.round(generated[k] + weight * delta[c])));
        }
      }
    }
  }
  edge(top * width + left, 1, right - left, -width, top);
  edge((bottom - 1) * width + left, 1, right - left, width, height - bottom);
  edge(top * width + left, width, bottom - top, -1, left);
  edge(top * width + right - 1, width, bottom - top, 1, width - right);
}
function outpaintLayer(original, generated, mask, width, height, radius, contextAlpha, generatedAlpha) {
  const overlap = Math.max(1, Math.round((radius || 12) * 2));
  const distance = distanceTo(mask, width, height, true), alpha = new Uint8Array(mask);
  for (let i = 0; i < alpha.length; i++) {
    // Blend into existing opaque content only. Do not reveal unselected holes,
    // or feather into blank canvas where there is nothing underneath.
    if (mask[i] || !contextAlpha || contextAlpha[i] !== 255 || generatedAlpha[i] < 250 || distance[i] >= overlap) continue;
    const t = 1 - distance[i] / overlap;
    alpha[i] = Math.round(255 * t * t * (3 - 2 * t));
  }
  // Correct the retained RGB too, so revealing more via the PS mask does not
  // introduce a second color boundary at the old hard cut.
  const rgb = matchOutpaintColor(original, generated, mask, width, height, radius, contextAlpha);
  return { rgb, alpha, overlap };
}
function finishPatch(original, generated, mask, width, height, radius, operation, contextAlpha = null) {
  const { maskedRGBA } = require("./pixels");
  const correctColor = !operation || operation === "remove" || operation === "outpaint";
  const rgb = correctColor ? matchBoundary(original, generated, mask, width, height, radius, contextAlpha) : generated;
  // Blank canvas has no underlying pixels to blend into: inward feathering would
  // leave a translucent seam. Preserve only the user's own selection feathering.
  const finalMask = operation === "outpaint" ? mask : featherInside(mask, width, height, radius);
  return maskedRGBA(rgb, finalMask);
}
module.exports = { distanceTo, featherInside, matchBoundary, finishPatch, outpaintLayer, matchExtensionEdges };
