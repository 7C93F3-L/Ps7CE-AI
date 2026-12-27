"use strict";
const { outpaintPrompt } = require("./outpaint");
function promptFor(operation, instruction, snapshot) {
  if (operation === "free") return instruction;
  const extra = instruction.trim();
  let prompt;
  switch (operation) {
    case "remove":
      prompt = snapshot.selectionOutlined
        ? "Edit <Picture 1>. Completely remove the object circled in red and erase the red outline. Fill the space it occupied with a natural continuation of the surrounding scene as if the object was never there. Leave no replacement object, text, outline or trace. Keep everything else in its original position, with exactly the same composition, lighting, colors and texture."
        : "Edit <Picture 1>. Remove " + (extra ? "the object specified below" : "the main object") + " from the image completely. Reconstruct the scene behind it as if the object had never been there. Keep everything else in its original position, with the same framing, lighting and textures.";
      break;
    case "edit":
      prompt = "Edit <Picture 1> according to the following instruction. Preserve all other details, colors, positions and the original framing.";
      break;
    case "outpaint": prompt = outpaintPrompt(snapshot); break;
    case "reference":
      prompt = "编辑 <Picture 1>，用 <Picture 2> 的主体替换下方描述指定的对象。保留参考主体的外观细节，匹配场景透视、尺度和光照。保持其他内容和原构图不变。";
      break;
    case "fusion":
      prompt = "将图二中的产品放置在图一的场景中，保持产品在图二中的位置、大小、外观、比例、结构及材质不变。\n\n" +
        "仅依据图一已有的光源为产品重新打光，调整产品自身的受光，使其自然地融入环境中。\n\n" +
        "保持原场景的天气、光照、曝光及色调不变，不添加新的光源。";
      break;
    case "background": prompt = "更换 <Picture 1> 的背景，保留主体、位置、构图和细节，使光照和阴影自然。"; break;
    case "enhance":
      prompt = "The target image is a high-definition restoration of <Picture 1>. Remove JPEG blocks, color noise, edge ringing and blur. " +
        "Reconstruct fine detail where compression has smeared it. Resolve existing contours into clean, precise edges and restore natural detail in textured materials. " +
        "Keep smooth surfaces and flat colors clean and uniform. Gradients and soft highlights flow continuously, free of banding, streaks and added texture. " +
        "Clear, crisp detail in the areas of focus and natural softness outside the focal plane. " +
        "Keep the original visual style, identity, shapes, composition, lighting, colors and all lettering in place. " +
        "No beauty retouching, sharpening halos, artificial grain or new objects.";
      break;
    case "style": prompt = "将 <Picture 2> 的画风应用到 <Picture 1>，保持图1的构图、主体和比例。"; break;
    default: throw new Error("当前模型不支持此功能。");
  }
  return extra ? prompt + "\n" + extra : prompt;
}
module.exports = { promptFor };
