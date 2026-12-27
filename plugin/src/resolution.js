"use strict";

const DEFAULT_BASES = Object.freeze({ fast: 1024, balanced: 1536, high: 2048 });
const GRID = 32, MIN_BASE = 512, MAX_BASE = 2048, MAX_EDGE = 2752;

function validBase(value) {
  return Number.isInteger(value) && value >= MIN_BASE && value <= MAX_BASE && value % GRID === 0;
}

function validBases(bases) {
  return !!bases && Object.keys(DEFAULT_BASES).every(key => validBase(bases[key]))
    && bases.fast < bases.balanced && bases.balanced < bases.high;
}

// Permit the same grid rounding as 2752 x 1536 at the 2048 preset (+0.78%).
function pixelLimit(base) { return base * base * (129 / 128); }

function validCanvas({ width, height }) {
  return [width, height].every(n => Number.isInteger(n) && n >= GRID && n <= MAX_EDGE && n % GRID === 0)
    && width * height <= pixelLimit(MAX_BASE);
}

function modelScale(width, height, base, minimum = MIN_BASE) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0) || !validBase(base)) throw new Error("模型处理尺寸无效。");
  const longest = Math.max(width, height);
  return Math.min(Math.max(1, minimum / longest), base / Math.sqrt(width * height), MAX_EDGE / longest);
}

function modelSize(width, height, base, { reference = false, pad = false } = {}) {
  const scale = modelScale(width, height, base, reference ? 0 : MIN_BASE);
  const long = Math.max(width, height), short = Math.min(width, height);
  const align = (value, up) => Math.max(GRID, (up ? Math.ceil : Math.round)(value * scale / GRID) * GRID);
  // Clamp after rounding: floating-point multiplication can put a scaled
  // edge just above MAX_EDGE. A smaller budget must not enlarge the source.
  const longLimit = !pad && scale < 1 ? Math.round(long / GRID) * GRID : MAX_EDGE;
  let a = Math.min(align(long, pad || scale < 1), longLimit, MAX_EDGE);
  let b = Math.min(align(short, pad), a);
  // If rounding overshoots, remove one grid cell at a time from the
  // dimension that has grown more relative to the original aspect ratio.
  while (a * b > pixelLimit(base)) {
    if (b === GRID || a * short >= b * long) a -= GRID;
    else b -= GRID;
  }
  return width >= height ? { width: a, height: b } : { width: b, height: a };
}

module.exports = Object.freeze({ GRID, MIN_BASE, MAX_BASE, DEFAULT_BASES, validBase, validBases, validCanvas, modelScale, modelSize });
