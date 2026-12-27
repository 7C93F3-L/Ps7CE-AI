"use strict";
const { resize } = require("../../pixels");
const { encodePNG } = require("../../png");

// Only trim complete outside bands. A partial selection, an interior hole or
// white pixels in the artwork must not move the reference to a new position.
function contentBounds({ width, height, mask, contextAlpha }) {
  if (!mask || mask.length !== width * height || (contextAlpha && contextAlpha.length !== mask.length)) {
    throw new Error("扩图蒙版尺寸不一致。");
  }
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (mask[i] >= 128 || (contextAlpha && contextAlpha[i] < 128)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  if (right <= left || bottom <= top) throw new Error("请保留可供扩图参考的原图区域。");
  return { left, top, right, bottom };
}

function prepareOutpaint(snapshot, size, w, h) {
  const { width, height, mask } = snapshot;
  const content = contentBounds(snapshot);
  const x = Math.ceil(content.left * w / width), y = Math.ceil(content.top * h / height);
  const crop = { x, y, width: Math.floor(content.right * w / width) - x,
    height: Math.floor(content.bottom * h / height) - y };
  if (crop.width < 1 || crop.height < 1) throw new Error("原图区域太小，请缩小扩图范围。");
  const scaled = resize(mask, width, height, size.width, size.height, 1);
  if (!scaled.some(v => v > 0)) throw new Error("扩图区域太小，请扩大选区或提高处理精度。");
  snapshot.outpaintInfo = { ...snapshot.outpaintInfo, content, crop };
  return encodePNG(scaled, size.width, size.height, 1);
}

function outpaintPrompt({ width, height, outpaintInfo }) {
  const { left, top, right, bottom } = outpaintInfo.content;
  const sides = [[left, "左"], [width - right, "右"], [top, "上"], [height - bottom, "下"]];
  const directions = sides.filter(([gap]) => gap > 0).map(([, side]) => "向" + side);
  const finish = "保持原有光照、曝光、色调和材质，画面连续并铺满整个画布，不留边框。";
  if (!directions.length) return "在 <Picture 1> 的待补区域自然延续周围的场景、结构、透视线和纹理，保持已有内容的位置和大小不变。" + finish;
  const percent = (n, total) => Math.max(1, Math.min(99, Math.round(100 * n / total))) + "%";
  const position = left === width - right && top === height - bottom
    ? "保持原图在画面中央"
    : "原图左边缘" + (left ? "距画布左侧" + percent(left, width) : "贴齐画布左侧") +
      "，上边缘" + (top ? "距画布顶部" + percent(top, height) : "贴齐画布顶部");
  const span = (n, total) => n === total ? "占满画布" : "占画布的" + percent(n, total);
  const direction = directions.length === 4 ? "向四周" : directions.join("和");
  const edges = directions.map(side => side.slice(1)).join("");
  return "将 <Picture 1> 的画面" + direction + "扩展，" + position +
    "，宽度" + span(right - left, width) + "，高度" + span(bottom - top, height) +
    "，保持主体的位置和大小不变。沿原图" + edges + "边缘自然延续已有的场景、结构、透视线和纹理。" + finish;
}

const nodes = ["ImageCrop", "ImageScale", "ImageToMask", "GrowMask", "VAEEncode", "SetLatentNoiseMask"];
function wireOutpaint(graph, config, size, snapshot, mask) {
  if (!mask) throw new Error("缺少扩图蒙版。");
  // H3 sees only the artwork. The sampler gets the entire canvas encoded
  // at output resolution, plus a mask with a 24px seam allowance.
  const canvas = ["45", 0];
  graph["46"] = { class_type: "LoadImage", inputs: { image: mask } };
  graph["47"] = { class_type: "ImageScale", inputs: { image: canvas, upscale_method: "bilinear", crop: "disabled", ...size } };
  graph["49"] = { class_type: "ImageToMask", inputs: { image: ["46", 0], channel: "red" } };
  graph["50"] = { class_type: "GrowMask", inputs: { mask: ["49", 0], expand: 24, tapered_corners: true } };
  graph["51"] = { class_type: "VAEEncode", inputs: { pixels: ["47", 0], vae: ["31", 0] } };
  graph["52"] = { class_type: "SetLatentNoiseMask", inputs: { samples: ["51", 0], mask: ["50", 0] } };
  graph["53"] = { class_type: "ImageCrop", inputs: { image: canvas, ...snapshot.outpaintInfo.crop } };
  graph[config.nodes.conditioning].inputs["images.image_1"] = ["53", 0];
  graph[config.nodes.sampler].inputs.latent_image = ["52", 0];
}

module.exports = { nodes, prepareOutpaint, outpaintPrompt, wireOutpaint };
