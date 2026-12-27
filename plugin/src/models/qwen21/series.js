"use strict";

const { nodes } = require("./config");
const { seriesLabels } = require("../../operations");
const BRIEF = "看图，为这件作品设计同系列的另一幅新作。先判断题材和画面中各层内容的关系，保留原作独有的视觉风格、核心元素、人物身份及数量、前后景关系和所在空间。依照题材构想明显不同的变化：有角色就改变已有角色的动作、朝向、神情及手中物件的交互，明确人物所在层次和环境陈设，不添加其他人物；静物或风景改变视角、陈列和空间层次；抽象图重新设计主体轮廓、线条走势、汇聚位置与留白。仅用约100字中文直接描写完成后的一幅完整画面，具体写出可见细节，不解释，不给建议，不写标题。";
const PREFIX = "借用参考图的画风、配色、光影和材质，画一幅同系列的新作，完整场景和背景延伸至画布四边。请画出以下新画面：";

// The sampler changes very little across the lower half of the denoise range.
// Keep the existing empty-latent workflow intact for the highest setting.
const LEVELS = {
  low: { label: seriesLabels.low, denoise: 0.85, brief: "保持原构图、镜头、主体姿态和主要轮廓不变，仅在两三处设计清晰可见的局部变化，如表面纹理、细节形状、色彩点缀与光影反射。" },
  medium: { label: seriesLabels.medium, denoise: 0.95, brief: "保持主体的大致位置、比例和整体布局，重新设计主要形态与局部构图，明显改变姿态、朝向、轮廓或线条走势，具体写出一到两处变化。" },
  high: { label: seriesLabels.high, denoise: 1 }
};

function checkSeriesNodes(info, level) {
  const missing = ["TextGenerateV2", "StringConcatenate", "PreviewAny"].filter(name => !info[name]);
  if ((level === "low" || level === "medium") && !info.ImageScale) missing.push("ImageScale");
  if (missing.length) throw new Error("系列衍生缺少 " + missing.join("、") + "，请更新 ComfyUI 或填写新内容按描述生成。");
}

// Style scenes have a single input. Both branches share its upload and Qwen3-VL loader.
// TextGenerateV2 uses image1, while TextEncodeQwenImage21 uses image_1.
function attachSeriesPrompt(graph, seed, level = "high") {
  if (!Object.prototype.hasOwnProperty.call(LEVELS, level)) throw new Error("未知系列变化幅度。");
  const preset = LEVELS[level];
  let prompt = BRIEF;
  if (preset.denoise < 1) {
    prompt = "仔细看图，判断题材后设计同系列变体。只使用原图已有的元素，保持主体身份、数量、前后景关系、留白、配色和画风。抽象画保持纯抽象。" + preset.brief
      + "仅用约100字中文直接描写完成后的整幅画面，具体写出变化后的细节，不解释，不给建议，不写标题。";
    // Encode the full-colour reference at the output size, preserving its aspect ratio.
    const { width, height } = graph["11"].inputs;
    graph["11"] = { class_type: "ImageScale", inputs: { image: ["4", 0], upscale_method: "lanczos", width, height, crop: "center" } };
    delete graph["13"];
    graph[nodes.sampler].inputs.latent_image = ["12", 0];
    graph[nodes.sampler].inputs.denoise = preset.denoise;
  }
  graph[nodes.describe] = {
    class_type: "TextGenerateV2",
    inputs: {
      clip: ["2", 0], "images.image1": ["4", 0], prompt,
      max_length: 225, thinking: false, use_default_template: true,
      sampling_mode: "on", "sampling_mode.seed": seed,
      "sampling_mode.temperature": 0.87, "sampling_mode.top_k": 32,
      "sampling_mode.top_p": 0.92, "sampling_mode.min_p": 0,
      "sampling_mode.repetition_penalty": 1.07, "sampling_mode.presence_penalty": 0
    }
  };
  graph[nodes.description] = { class_type: "PreviewAny", inputs: { source: [nodes.describe, 0] } };
  graph["22"] = {
    class_type: "StringConcatenate",
    inputs: { string_a: PREFIX, string_b: [nodes.describe, 0], delimiter: "" }
  };
  graph[nodes.conditioning].inputs.prompt = ["22", 0];
}

module.exports = { PREFIX, LEVELS, checkSeriesNodes, attachSeriesPrompt };
