"use strict";
const PROMPT = "Fill the solid magenta region with a seamless, natural continuation of the surrounding background and surfaces. The magenta area is a hole to reconstruct after object removal. Remove all magenta color completely. Match the surrounding perspective, texture, material, lighting, and depth of field. Preserve all unmarked objects and the original composition. Do not add any new objects, text, outlines, or marks. Output only the clean reconstructed photograph.";
const QUALITY_PROMPT = "超清修复，提升图像画质：减轻模糊、噪点和JPEG压缩伪影，重建自然、清晰且符合原图材质的细节，减少塑料感、涂抹感与不自然的重复纹理。保留原图的照片、插画或渲染风格，以及主体身份、物体设计、文字、构图和光照关系。允许合理重建缺失的细节，避免过度锐化和凭空添加内容。输出同一画面的清晰修复结果。";

function basic(operation, instruction) {
  return operation === "enhance"
    ? QUALITY_PROMPT + (instruction.trim() ? "\n补充要求（优先遵循）：" + instruction.trim() : "")
    : operation === "cutout"
    ? "Remove the background, and output a PNG image. Extract the main foreground subject or subjects exactly as they appear in the supplied image. The background must be truly transparent in the alpha channel, including gaps between parts of the subject. Preserve the subject's original shape, pose, position, scale, appearance, fine hair, fur, and naturally semi-transparent edges. Keep the original canvas size and framing without moving or rescaling the subject. Do not add a white background, checkerboard pattern, shadows on a backdrop, outlines, or new objects. Return the isolated subject on a transparent background." + (instruction.trim() ? "\nSubject instruction: " + instruction.trim() : "")
    : operation === "outpaint"
    ? "<image1>是需要扩展的原始画面，<image2>是待补区域蒙版，白色是缺失区域，黑色是已有内容。请根据<image1>的已有内容，自然延伸并完整填满<image2>白色区域。延续原场景的结构、透视、纹理和光照，在接缝处保持相同色调与亮度，不要出现颜色或曝光分界。保留已有画面的位置和大小，不改变构图。只输出完整、不透明的扩展画面，不要保留空白或透明区域，不要输出蒙版或拼图。" + (instruction.trim() ? "\n补充说明：" + instruction.trim() : "")
    : PROMPT + (instruction.trim() ? " Additional instruction: " + instruction.trim() : "");
}

function fusion(instruction) {
  return "<image1>是已摆放素材的目标场景，<image2>提供该素材的外观参考。重新打光，使素材符合场景已有的光源方向、明暗和色温，并生成自然的接触阴影、投影与环境反射。保持物体的外形、姿态、尺寸、位置和标识，允许充分改变原素材的受光与曝光。保持场景原有照明、色调和构图，仅调整素材及其与附近环境的交互。输出完整不透明画面。" + (instruction.trim() ? "\n补充要求（优先遵循）：" + instruction.trim() : "");
}

function edit(instruction) {
  return instruction.trim()
    + "。保持原画面的构图、主体身份和未要求修改的内容，让修改自然融入原有场景，协调透视、材质、光照和接触阴影。只输出修改后的完整不透明画面。";
}

function reference(instruction) {
  return "<image1> is the destination image to edit. <image2> supplies only the object, design, material or appearance requested below. "
    + "Apply the requested replacement to the selected target in <image1>, taking the relevant identity and design details from <image2>. Adapt the transferred content to the destination's pose, perspective, scale, lighting and occlusion. When replacing an object, retain its complete structure and distinctive components. Replace only the requested attributes; preserve unrelated content and do not copy the reference background or add a second subject. Preserve the original composition and output the complete opaque edited image."
    + "\nSpecific replacement request: " + instruction.trim();
}

function asset(instruction) {
  return "Generate one complete standalone foreground asset: " + instruction.trim() + ". The image has an alpha channel and the background is transparent. Output a real RGBA PNG with only the requested subject, including naturally soft edges and transparent gaps. Keep the whole subject inside the canvas, centered, with a small transparent margin. No solid backdrop, checkerboard, ground plane, cast shadow, text labels or comparison layout unless they are part of the explicitly requested subject.";
}

function transfer(transparent, request) {
  return "参考<image2>的风格，重新绘制<image1>中的主体。完全采用<image2>的用色、质感、光影和表现手法，改变原有的渲染风格。"
      + (transparent ? "只保留<image1>的主体造型和构图，背景透明。" : "保留<image1>中的人物、物体、场景内容和构图，输出完整不透明画面。")
      + (request ? "补充要求：" + request : "");
}

function create(request) {
  return "按照参考图的视觉风格重新创作，使用相同的配色、笔触、光影和材质表现。新画面内容为：" + request
      + "。围绕新内容重新构图，参考图只提供风格，画面主体和场景完全由新描述决定。输出一幅完整不透明的画面，背景铺满画布。";
}

function background(instruction) {
  return "将图像的背景更换为：" + instruction.trim() + "。保持原主体的身份、外观、服装、姿势、大小和位置，主体自然融入新场景，光影与透视协调。生成填满整个画面的完整图片，保持原构图。";
}

function regionHint(region) {
  return "\nThe editable target lies inside x=" + (region.left * 100).toFixed(1) + "% to " + (region.right * 100).toFixed(1) + "%, y=" + (region.top * 100).toFixed(1) + "% to " + (region.bottom * 100).toFixed(1) + "% of <image1>. Keep all other areas unchanged; do not draw a box.";
}

module.exports = { PROMPT, basic, fusion, edit, reference, regionHint, asset, transfer, create, background };
