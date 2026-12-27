"use strict";
const GRID = 32, MIN_BASE = 1024, MAX_BASE = 4096, MAX_EDGE = 8192;
const DEFAULT_BASES = Object.freeze({ fast: 2048, balanced: 3072, high: 4096 });
function validBase(n) {
  return Number.isInteger(n) && n >= MIN_BASE && n <= MAX_BASE && n % GRID === 0;
}
function validBases(bases) {
  return !!bases && Object.keys(DEFAULT_BASES).every(key => validBase(bases[key]))
    && bases.fast < bases.balanced && bases.balanced < bases.high;
}
function validCanvas({ width, height }) {
  return [width, height].every(n => Number.isInteger(n) && n >= GRID && n <= MAX_EDGE && n % GRID === 0)
    && width * height <= MAX_BASE * MAX_BASE;
}
// Prefer a closer aspect ratio if giving up one grid step still uses most of the budget.
function modelSize(width, height, base) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0) || !validBase(base)) throw new Error("模型处理尺寸无效。");
  const scale = Math.min(base / Math.sqrt(width * height), MAX_EDGE / Math.max(width, height));
  const align = n => Math.max(GRID, Math.round(n * scale / GRID) * GRID);
  let w = align(width), h = align(height);
  while (w * h > base * base) {
    if (w * height >= h * width) w -= GRID;
    else h -= GRID;
  }
  const error = (x, y) => Math.abs(Math.log((x * height) / (y * width)));
  const minArea = w * h * 0.96;
  for (const [x, y] of [[w - GRID, h], [w, h - GRID], [w - GRID, h - GRID]]) {
    if (x * y >= minArea && error(x, y) < error(w, h)) { w = x; h = y; }
  }
  return { width: w, height: h };
}
module.exports = Object.freeze({ GRID, MIN_BASE, MAX_BASE, DEFAULT_BASES, validBase, validBases, validCanvas, modelSize });
