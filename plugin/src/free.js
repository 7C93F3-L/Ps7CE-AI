"use strict";
// Pixel buffers belong to image 1. snapshot.width/height describe the output.
function inputSize(snapshot) {
  const b = snapshot.inputBounds;
  return b ? { width: b.right - b.left, height: b.bottom - b.top }
    : { width: snapshot.width, height: snapshot.height };
}
function resizeRGBA(rgb, alpha, sw, sh, width, height) {
  if (rgb.length !== sw * sh * 3 || alpha.length !== sw * sh) throw new Error("自由编辑图像尺寸不一致。");
  const out = new Uint8Array(width * height * 4);
  // Interpolate premultiplied colors without quantizing intermediate soft alpha.
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(sh - 1, (y + 0.5) * sh / height - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(y0 + 1, sh - 1), fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(sw - 1, (x + 0.5) * sw / width - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(x0 + 1, sw - 1), fx = sx - x0;
      const i0 = y0 * sw + x0, i1 = y0 * sw + x1, i2 = y1 * sw + x0, i3 = y1 * sw + x1;
      const a0 = alpha[i0]*(1-fx)*(1-fy), a1 = alpha[i1]*fx*(1-fy), a2 = alpha[i2]*(1-fx)*fy, a3 = alpha[i3]*fx*fy;
      const a = a0 + a1 + a2 + a3, di = (y * width + x) * 4;
      out[di + 3] = Math.round(a);
      if (out[di + 3]) for (let c = 0; c < 3; c++) {
        out[di + c] = Math.round((rgb[i0*3+c]*a0 + rgb[i1*3+c]*a1 + rgb[i2*3+c]*a2 + rgb[i3*3+c]*a3) / a);
      }
    }
  }
  return out;
}
function freePatch(rgb, alpha, width, height, snapshot) {
  if (snapshot.mask.length !== snapshot.width * snapshot.height) throw new Error("自由编辑选区尺寸不一致。");
  const patch = resizeRGBA(rgb, alpha, width, height, snapshot.width, snapshot.height);
  if (snapshot.editMask) return patch;
  for (let i = 0; i < snapshot.mask.length; i++) {
    const a = Math.round(patch[i * 4 + 3] * snapshot.mask[i] / 255);
    patch[i * 4 + 3] = a;
    if (!a) patch.fill(0, i * 4, i * 4 + 3);
  }
  return patch;
}
module.exports = { inputSize, resizeRGBA, freePatch };
