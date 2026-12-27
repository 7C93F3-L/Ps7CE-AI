"use strict";
const { name: pluginName } = require("../manifest.json");
const { app, core, imaging, constants, action } = require("photoshop");
const { cropBounds, workingSize, placeBuffer, resize, placeAlpha, edgeTransparency, prepareOutpaint, assertOutpaintCoverage, cutoutMask, maskedRGBA, selectionRegion } = require("./pixels");
const { encodePNG } = require("./png");
const { finishPatch, outpaintLayer, matchExtensionEdges } = require("./blend");
const { OPERATIONS, seriesLabels } = require("./operations");
const { relightRegion, materialReference, relightMask } = require("./placed");
const { generationTarget, generatedAsset } = require("./generation");
const { qualityBounds, qualityPatch } = require("./quality");
const { freePatch } = require("./free");
const { backgroundPatch } = require("./background");
const { opaqueResult, canvasRGB } = require("./opaque");
const MISSING_SELECTION = "请先在画布上创建选区，再执行此功能。";
const boards = require("./artboards");
const PROFILE = "sRGB IEC61966-2.1";
const px = value => typeof value === "number" ? value : Number(value.value === undefined ? value._value : value.value);
function docByID(id) { return Array.from(app.documents).find(doc => doc.id === id); }
function interfaceFontSize() {
  try {
    const value = app.preferences.interface.textFontSize, sizes = constants.FontSize;
    // Approximate logical CSS pixels; native controls and OS scaling may differ.
    for (const [name, pixels] of [["TINY", 12], ["SMALL", 13], ["MEDIUM", 15], ["LARGE", 16]]) if (sizes && sizes[name] !== undefined && value === sizes[name]) return pixels;
  } catch (_) { /* Unsupported hosts retain their normal Spectrum font sizes. */ }
  return null;
}
function independentLayer(doc, layerID, scope = null) {
  const roots = Array.from(boards.container(doc, scope).layers), index = roots.findIndex(layer => layer.id === layerID);
  if (index < 0 || roots[index].isClippingMask) throw new Error("当前图层请使用组外的独立图层；组内或剪贴内容请改用可见图层。");
  return { layer: roots[index], index, count: roots.length };
}
async function isolatedCopy(doc, layerID, context, scope = null) {
  const selected = layerID === null ? null : independentLayer(doc, layerID, scope);
  let temporary;
  try {
    temporary = await doc.duplicate(pluginName + " 临时图层取图", false);
    context.hostControl.registerAutoCloseDocument(temporary.id);
    await boards.isolate(temporary, scope, action, layerID !== null);
    const layers = Array.from(boards.container(temporary, scope, true).layers);
    if (selected && layers.length !== selected.count) throw new Error("临时文档图层结构不一致，已停止读取。");
    if (selected) for (const [index, layer] of layers.entries()) layer.visible = index === selected.index;
    return temporary;
  } catch (error) {
    if (temporary) { await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); }
    throw error;
  } finally { app.activeDocument = doc; }
}
// Keep all bound layers and the target in a single Photoshop read, before network I/O.
function captureModal(read, options, context) {
  if (context) return read(context);
  const id = app.documents.length ? app.activeDocument.id : null;
  return core.executeAsModal(async ctx => {
    if (id !== (app.documents.length ? app.activeDocument.id : null)) throw new Error("取图前文档已切换，请重新执行。");
    const snapshot = await read(ctx);
    const doc = app.activeDocument;
    if (snapshot.documentID !== id || doc.id !== id) throw new Error("取图文档不一致，请重新执行。");
    const layers = boards.container(doc, snapshot.artboard).layers;
    snapshot.topID = layers.length ? layers[0].id : null;
    if (!snapshot.referenceBinding && !snapshot.enhanceLayer && snapshot.operation !== "cutout" &&
        !(snapshot.operation === "free" && snapshot.source === "layer" && !snapshot.hasSelection)) return snapshot;
    try {
      snapshot.visibility = visibilityState(doc, Array.from(layers), snapshot);
    } catch (_) { /* Unavailable history or bounds only disable automatic hiding. */ }
    return snapshot;
  }, options);
}
function targetDocument(snapshot) {
  const doc = docByID(snapshot.documentID);
  if (!doc) throw new Error("原文档已关闭，结果已保留。");
  if (px(doc.width) !== snapshot.documentWidth || px(doc.height) !== snapshot.documentHeight) throw new Error("画布尺寸已变，结果已保留。");
  if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("文档模式不兼容，结果已保留。");
  return doc;
}
// This state affects visibility only. A changed history must never veto placement.
function visibilityState(doc, roots, snapshot) {
  const history = doc.activeHistoryState.id;
  if (!Number.isFinite(history)) return null;
  const targetID = snapshot.referenceBinding ? snapshot.referenceBinding.layerID : snapshot.sourceLayerID;
  const target = roots.find(item => item.id === targetID);
  const bounds = target && target.bounds;
  return JSON.stringify([
    history, targetID, bounds && [px(bounds.left), px(bounds.top), px(bounds.right), px(bounds.bottom)],
    roots.map(item => [item.id, item.visible])
  ]);
}
function layersToHide(doc, roots, snapshot, job) {
  const { operation, hasSelection, source, visibility } = snapshot;
  const reference = operation === "reference" && snapshot.referenceBinding && snapshot.referenceBinding.documentID === doc.id;
  const replace = !hasSelection && (operation === "cutout" || snapshot.enhanceLayer ||
    operation === "upscale" && source === "layer" ||
    operation === "free" && snapshot.outputRatio === "original" && snapshot.revealsSource);
  if (!reference && !replace) return [];
  try {
    if (visibility && visibility === visibilityState(doc, roots, snapshot)) {
      if (operation === "cutout" && source === "composite") return roots.filter(item => item.visible);
      const id = reference ? snapshot.referenceBinding.layerID : snapshot.sourceLayerID;
      return roots.filter(item => item.id === id && item.visible);
    }
  } catch (_) { /* Leave existing layers alone when Photoshop cannot confirm their state. */ }
  job.visibilitySkipped = true;
  return [];
}
function resultAnchor(roots, snapshot) {
  const atSource = snapshot.sourceLayerID != null && (snapshot.operation === "enhance" || snapshot.source === "layer" && snapshot.operation !== "generate");
  const id = atSource ? snapshot.sourceLayerID : snapshot.topID;
  return roots.find(item => item.id === id) || roots[0];
}
// Keep capture extent independent from the user's selection and from other models.
function fullBounds(doc, scope) {
  const bounds = boards.bounds(doc, scope);
  const { width, height } = boards.dimensions(doc, scope);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > 32000000) {
    throw new Error("整图范围无效或超过 3200 万像素，请缩小画布或画板。");
  }
  return bounds;
}

async function capture(source = "composite", operation = "remove", fullCanvas = false, outputRatio, context) {
  if (!["composite", "layer"].includes(source)) throw new Error("未知取图来源。");
  return captureModal(async context => {
    if (!app.documents.length) throw new Error("请先打开或新建画布。");
    const doc = app.activeDocument;
    const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
    if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("请使用 RGB 模式的 8 位或 16 位文档。");
    if (source === "layer" && doc.activeLayers.length !== 1) throw new Error("当前图层模式请只选中一个图层。");
    const sourceLayerID = source === "layer" ? doc.activeLayers[0].id : null;
    const free = operation === "free", autoOutpaint = operation === "outpaint" && !doc.selection.bounds;
    const background = operation === "background";
    const wholeImage = background && !doc.selection.bounds || operation === "cutout" || autoOutpaint || free && !doc.selection.bounds;
    const bounds = wholeImage ? free && sourceLayerID !== null ? doc.activeLayers[0].bounds : boards.bounds(doc, scope) : doc.selection.bounds;
    if (!bounds) throw new Error(MISSING_SELECTION);
    const selection = { left: px(bounds.left), top: px(bounds.top), right: px(bounds.right), bottom: px(bounds.bottom) };
    const documentWidth = px(doc.width), documentHeight = px(doc.height);
    // Bound free edits always read image 1 at its own aspect ratio. Selection
    // limits placement only. Neither it nor the model chooses the output frame.
    const inputBounds = outputRatio ? boards.crop(qualityBounds, doc.activeLayers[0].bounds, doc, scope, false) : null;
    const crop = outputRatio === "original" ? inputBounds
      : fullCanvas || outputRatio === "canvas" ? fullBounds(doc, scope)
      : free ? boards.crop(qualityBounds, selection, doc, scope, !wholeImage)
      : boards.crop(cropBounds, selection, doc, scope, operation === "outpaint" ? 0.5 : 0.25);
    const readBounds = inputBounds || crop;
    let pixels, temporary;
    try {
      if (sourceLayerID !== null || scope) temporary = await isolatedCopy(doc, sourceLayerID, context, scope);
      // Full resolution here avoids Imaging API pyramid-level coordinate ambiguity.
      pixels = await imaging.getPixels({ documentID: temporary ? temporary.id : doc.id, sourceBounds: readBounds, colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false });
      if (!pixels || !pixels.imageData || !pixels.imageData.width || !pixels.imageData.height) throw new Error("周边没有可读取的原图像素，请让处理区域靠近原图内容。");
      if (pixels.level && pixels.level !== 0) throw new Error("PS 返回了缩略图缓存，已停止以避免坐标偏移。");
      const image = pixels.imageData;
      const sourceData = await image.getData({ chunky: true });
      const rgb = placeBuffer(sourceData, image.width, image.height, image.components, pixels.sourceBounds, readBounds);
      let mask = wholeImage ? new Uint8Array((crop.right - crop.left) * (crop.bottom - crop.top)).fill(255)
        : await readSelection(doc, crop);
      const contextAlpha = placeAlpha(sourceData, image.width, image.height, image.components, pixels.sourceBounds, readBounds);
      if (!contextAlpha.some(value => value > 0)) throw new Error("取图范围内没有可见像素，请更换图层、扩大选区或使用可见图层。");
      let outpaintInfo = null, foregroundRGB = null;
      if (!fullCanvas && (wholeImage || free || background)) foregroundRGB = placeBuffer(sourceData, image.width, image.height, image.components, pixels.sourceBounds, readBounds, false, false);
      if (operation === "outpaint") {
        if (autoOutpaint) mask = edgeTransparency(contextAlpha, crop.right - crop.left, crop.bottom - crop.top);
        const prepared = prepareOutpaint(mask, contextAlpha);
        mask = prepared.mask;
        outpaintInfo = { automatic: autoOutpaint, transparencyProtection: prepared.transparencyProtection, protectedPixels: prepared.protectedPixels };
      }
      const sourceLayer = sourceLayerID === null ? null : independentLayer(doc, sourceLayerID, scope).layer;
      return { documentID: doc.id, documentName: doc.title, artboard: scope, operation, source, fullCanvas, sourceLayerID, sourceLayerName: sourceLayer ? sourceLayer.name : null, layerRead: temporary ? "isolated-render" : "visible-composite", hasSelection: !wholeImage, documentWidth, documentHeight, crop, rgb, mask, contextAlpha, outpaintInfo, foregroundRGB, width: crop.right - crop.left, height: crop.bottom - crop.top, outputRatio, inputBounds };
    } finally {
      try {
        if (pixels && pixels.imageData) pixels.imageData.dispose();
        if (temporary) { await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); }
      } finally { if (temporary) app.activeDocument = doc; }
    }
  }, { commandName: pluginName + "：读取选区" }, context);
}
function bindFreeLayer() {
  if (!app.documents.length || app.activeDocument.activeLayers.length !== 1) throw new Error("请在 PS 中只选中一个图层。");
  const doc = app.activeDocument, layer = doc.activeLayers[0];
  return { documentID: doc.id, layerID: layer.id, name: layer.name };
}
async function captureStyle(original, reference, output, fullCanvas = false) {
  if (output !== "transfer" && output !== "scene") throw new Error("未知参考创作方式。");
  if (!reference || output === "transfer" && !original) throw new Error("请先绑定所需图层。");
  if (output === "transfer" && original.layerID === reference.layerID) throw new Error("原图和风格请绑定不同的图层。");
  const snapshot = await captureBoundLayers(output === "transfer" ? original : null, [reference], fullCanvas);
  if (output === "scene") snapshot.referenceBinding = { ...reference };
  // A single transparent speck in a photograph should not request background removal.
  let holes = 0;
  if (output === "transfer") {
    for (const alpha of snapshot.contextAlpha) if (alpha < 32) holes++;
  }
  const transparent = output === "transfer" && holes > snapshot.contextAlpha.length * 0.01;
  return { ...snapshot, operation: "style", styleOutput: output, transparent, freeMode: undefined };
}
async function captureFreeLayers(bindings, fullCanvas = false, outputRatio = "original") {
  if (!bindings.length || !bindings[0]) throw new Error("请先选择图1的编辑底图。");
  if (!["original", "canvas"].includes(outputRatio)) throw new Error("未知输出比例。");
  return captureBoundLayers(bindings[0], bindings.slice(1).filter(Boolean), fullCanvas, outputRatio);
}
async function selectLayers(ids) {
  const result = await action.batchPlay(ids.map((_id, i) => ({
    _obj: "select", _target: [{ _ref: "layer", _id }], makeVisible: false,
    ...(i ? { selectionModifier: { _enum: "selectionModifierType", _value: "addToSelection" } } : {})
  })), {});
  if (result.some(item => item._obj === "error")) throw new Error("图层已不可用，请重新选择图层。");
}
async function captureBoundLayers(base, references, fullCanvas, outputRatio) {
  return captureModal(context => readBoundLayers(context, base, references, fullCanvas, outputRatio),
    { commandName: pluginName + "：读取绑定图层" });
}
async function readBoundLayers(context, base, references, fullCanvas, outputRatio) {
  if (!app.documents.length) throw new Error("请先打开绑定图层所在文档。");
  const doc = app.activeDocument;
  const bindings = [base, ...references];
  if (!doc || bindings.some(b => b && b.documentID !== doc.id)) throw new Error("请切换到绑定图层所在文档，所有输入须来自同一文档。");
  const selected = Array.from(doc.activeLayers, layer => layer.id);
  let snapshot;
  try {
    if (base) await selectLayers([base.layerID]);
    snapshot = base ? await captureFree("layer", fullCanvas, outputRatio, context) : await captureGeneration(fullCanvas, false, context);
    snapshot.freeReferences = [];
    for (const binding of references) {
      await selectLayers([binding.layerID]);
      const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
      if (!base && scope && (!snapshot.artboard || scope.id !== snapshot.artboard.id)) throw new Error("风格图层须在目标画板内。");
      const layer = independentLayer(doc, binding.layerID, scope).layer;
      const crop = boards.crop(qualityBounds, layer.bounds, doc, scope, false);
      let temporary, pixels;
      try {
        temporary = await isolatedCopy(doc, binding.layerID, context, scope);
        pixels = await imaging.getPixels({ documentID: temporary.id, sourceBounds: crop, colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false });
        const image = pixels.imageData, data = await image.getData({ chunky: true });
        const rgb = placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, crop, false, false);
        const alpha = placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, crop);
        if (!alpha.some(v => v > 0)) throw new Error("参考图层没有有效像素。");
        snapshot.freeReferences.push({ name: layer.name, width: crop.right-crop.left, height: crop.bottom-crop.top, rgb, alpha });
      } finally {
        if (pixels && pixels.imageData) pixels.imageData.dispose();
        if (temporary) { await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); }
        app.activeDocument = doc;
      }
    }
    return snapshot;
  } finally {
    if (app.activeDocument.id !== doc.id) app.activeDocument = doc;
    if (selected.length) await selectLayers(selected);
  }
}
async function captureFree(source = "composite", fullCanvas = false, outputRatio, context) {
  if (!["text", "composite", "layer"].includes(source)) throw new Error("未知自由编辑来源。");
  const snapshot = source === "text" ? await captureGeneration(fullCanvas, true, context) : await capture(source, "free", fullCanvas, outputRatio, context);
  if (source === "text") snapshot.outputRatio = "canvas";
  return { ...snapshot, operation: "free", freeMode: source === "text" ? "text" : "image" };
}
async function captureBackground(source = "composite", fullCanvas = false) {
  const snapshot = await capture(source, "background", fullCanvas);
  if (!snapshot.contextAlpha.some(value => value > 0)) throw new Error("取图范围内没有图像，请扩大选区或更换取图来源。");
  return { ...snapshot, operation: "background" };
}
async function captureQuality(source = "auto", fullCanvas = false) {
  if (!["auto", "composite", "layer"].includes(source)) throw new Error("未知取图来源。");
  return captureModal(async context => {
    if (!app.documents.length) throw new Error("请先打开图片，选中要优化的图层或画出选区。");
    const doc = app.activeDocument;
    const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
    if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("请使用 RGB 模式的 8 位或 16 位文档。");
    const hasSelection = !!doc.selection.bounds, layerSource = source === "layer" || source === "auto" && !hasSelection;
    const enhanceLayer = layerSource && !hasSelection, documentWidth = px(doc.width), documentHeight = px(doc.height);
    let layer = null;
    if (layerSource) {
      if (doc.activeLayers.length !== 1) throw new Error("请只选中一个要优化的图层。");
      layer = independentLayer(doc, doc.activeLayers[0].id, scope).layer;
      if (layer.blendMode !== constants.BlendMode.NORMAL || layer.opacity !== 100) throw new Error("画质提升请使用正常混合、100% 不透明度的独立图层，或改用可见图层。");
    }
    const b = hasSelection ? doc.selection.bounds : layerSource ? layer.bounds : boards.bounds(doc, scope);
    const bounds = { left: px(b.left), top: px(b.top), right: px(b.right), bottom: px(b.bottom) };
    if (enhanceLayer && !boards.contains(boards.bounds(doc, scope), bounds)) throw new Error("图层部分内容位于画布外，请先画选区处理画布内内容，或将图层放回画布内。");
    const crop = fullCanvas ? fullBounds(doc, scope) : boards.crop(qualityBounds, bounds, doc, scope, !enhanceLayer), width = crop.right - crop.left, height = crop.bottom - crop.top;
    let temporary, pixels;
    try {
      let readID = doc.id;
      if (layerSource || scope) {
        temporary = await isolatedCopy(doc, layerSource ? layer.id : null, context, scope);
        readID = temporary.id;
      }
      pixels = await imaging.getPixels({ documentID: readID, sourceBounds: crop, colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false });
      if (!pixels || !pixels.imageData || !pixels.imageData.width || !pixels.imageData.height || (pixels.level && pixels.level !== 0)) throw new Error("没有可读取的完整图像像素。");
      const image = pixels.imageData, data = await image.getData({ chunky: true });
      const rgb = placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, crop);
      const contextAlpha = placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, crop);
      const foregroundRGB = enhanceLayer ? placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, crop, false, false) : null;
      const mask = hasSelection ? await readSelection(doc, crop) : new Uint8Array(width * height).fill(255);
      // A patch is added over existing pixels; keep their soft alpha undoubled.
      if (!enhanceLayer && !fullCanvas) for (let i = 0; i < mask.length; i++) if (contextAlpha[i] !== 255) mask[i] = 0;
      if (!contextAlpha.some(value => value > 0) || !mask.some(value => value > 0)) throw new Error("处理范围内没有可优化的图像像素，请调整图层或选区。");
      return { documentID: doc.id, documentName: doc.title, artboard: scope, documentWidth, documentHeight, source: layerSource ? "layer" : "composite", sourceLayerID: layer ? layer.id : null, sourceLayerName: layer ? layer.name : null, layerRead: temporary ? "isolated-render" : "visible-composite", operation: "enhance", enhanceLayer, hasSelection, fullCanvas, crop, width, height, rgb, foregroundRGB, contextAlpha, mask };
    } finally {
      try {
        if (pixels && pixels.imageData) pixels.imageData.dispose();
        if (temporary) { await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); }
      } finally { app.activeDocument = doc; }
    }
  }, { commandName: pluginName + "：读取画质提升范围" });
}
async function captureGeneration(fullCanvas = false, useCanvasRatio = false, context) {
  return captureModal(async () => {
    if (!app.documents.length) throw new Error("请先打开或新建 RGB 画布，可画选区指定素材大小与位置。");
    const doc = app.activeDocument;
    const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
    if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("请使用 RGB 模式的 8 位或 16 位文档。");
    const bounds = doc.selection.bounds, documentWidth = px(doc.width), documentHeight = px(doc.height);
    const dimensions = boards.dimensions(doc, scope);
    const target = fullCanvas ? { ...dimensions, crop: fullBounds(doc, scope) }
      : generationTarget(bounds && !useCanvasRatio ? boards.local(bounds, scope) : null, dimensions.width, dimensions.height);
    if (!fullCanvas) target.crop = boards.absolute(target.crop, scope);
    const mask = bounds ? await readSelection(doc, target.crop) : new Uint8Array(target.width * target.height).fill(255);
    return { ...target, fullCanvas, hasSelection: !!bounds, documentID: doc.id, documentName: doc.title, artboard: scope, documentWidth, documentHeight, operation: "generate", source: "text", layerRead: "text", sourceLayerID: null, mask };
  }, { commandName: pluginName + "：读取素材生成范围" }, context);
}
async function readSelection(doc, crop) {
  const selected = await imaging.getSelection({ documentID: doc.id, sourceBounds: crop });
  try {
    const si = selected.imageData;
    if (si.components !== 1) throw new Error("PS 返回了不支持的选区格式。");
    let values = await si.getData({ chunky: true });
    if (si.componentSize === 16) values = Uint8Array.from(values, value => Math.round(value / 32768 * 255));
    else if (si.componentSize === 32) values = Uint8Array.from(values, value => Math.round(Math.max(0, Math.min(1, value)) * 255));
    const mask = placeBuffer(values, si.width, si.height, 1, selected.sourceBounds, crop, true);
    if (!mask.some(value => value > 0)) throw new Error("选区没有覆盖有效画布像素。");
    return mask;
  } finally {
    if (selected && selected.imageData) selected.imageData.dispose();
  }
}

async function capturePlacedLayer(operation, { fullCanvas = false, separateFusion = false } = {}) {
  const subjectPolicy = "harmonize";
  if (operation !== "fusion") throw new Error("图层融图设置无效。");
  return captureModal(async context => {
    if (!app.documents.length) throw new Error("请先打开场景，并在画布中摆好素材图层。");
    const doc = app.activeDocument;
    const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
    if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("请使用 RGB 模式的 8 位或 16 位文档。");
    if (doc.activeLayers.length !== 1) throw new Error("请只选中一个已摆好位置的素材图层。");
    const layer = doc.activeLayers[0], roots = Array.from(boards.container(doc, scope).layers), index = roots.findIndex(item => item.id === layer.id);
    if (index < 0) throw new Error("请将素材移到组外，再选中它生成。");
    if (!layer.visible || layer.isBackgroundLayer || layer.isClippingMask || layer.blendMode !== constants.BlendMode.NORMAL || layer.opacity !== 100) throw new Error("素材请使用可见、正常混合、100% 不透明度的独立图层（不要使用背景或剪贴图层）。");
    const bounds = layer.bounds, documentWidth = px(doc.width), documentHeight = px(doc.height);
    const dimensions = boards.dimensions(doc, scope);
    if (fullCanvas) fullBounds(doc, scope);
    const region = relightRegion(boards.local(bounds, scope), dimensions.width, dimensions.height, fullCanvas);
    region.crop = boards.absolute(region.crop, scope);
    const { crop, width, height, placement } = region;
    const hasSelection = fullCanvas && !!doc.selection.bounds;
    const mask = hasSelection ? await readSelection(doc, crop) : region.mask;
    let scene, isolated, temporary;
    try {
      const options = { sourceBounds: crop, colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false };
      if (!scope && !separateFusion) scene = await imaging.getPixels({ ...options, documentID: doc.id });
      // Render a document copy rather than reading raw layer pixels: this keeps
      // masks, smart object transforms and layer effects in the reference alpha.
      temporary = await doc.duplicate(pluginName + " 临时素材读取", false);
      context.hostControl.registerAutoCloseDocument(temporary.id);
      await boards.isolate(temporary, scope, action);
      const copies = Array.from(boards.container(temporary, scope, true).layers);
      if (copies.length !== roots.length) throw new Error("临时文档图层结构不一致，已停止读取。");
      // Hide the product only on the duplicate, before isolating it for image 2.
      if (separateFusion) copies[index].visible = false;
      if (scope || separateFusion) scene = await imaging.getPixels({ ...options, documentID: temporary.id });
      for (let i = 0; i < copies.length; i++) copies[i].visible = i === index;
      await boards.isolate(temporary, scope, action, true);
      isolated = await imaging.getPixels({ ...options, documentID: temporary.id });
      for (const result of [scene, isolated]) if (!result || !result.imageData || !result.imageData.width || !result.imageData.height || (result.level && result.level !== 0)) throw new Error("未能读取完整的场景或素材像素。");
      const image = scene.imageData, material = isolated.imageData;
      const sceneData = await image.getData({ chunky: true }), materialData = await material.getData({ chunky: true });
      if (separateFusion && image.components === 4 && !sceneData.some((value, i) => i % 4 === 3 && value > 0)) {
        throw new Error("隐藏素材后场景为空，请显示背景图层。");
      }
      const rgb = placeBuffer(sceneData, image.width, image.height, image.components, scene.sourceBounds, crop);
      const subjectAlpha = placeAlpha(materialData, material.width, material.height, material.components, isolated.sourceBounds, crop);
      if (!subjectAlpha.some(value => value > 0)) throw new Error("素材图层在画布内为空，请检查蒙版与位置。");
      const materialRGB = placeBuffer(materialData, material.width, material.height, material.components, isolated.sourceBounds, crop, false, separateFusion);
      const reference = separateFusion
        ? { name: layer.name, width, height, rgb: materialRGB }
        : { name: layer.name, ...materialReference(materialRGB, subjectAlpha, width, height) };
      return { documentID: doc.id, documentName: doc.title, artboard: scope, documentWidth, documentHeight, source: "placed-layer", fullCanvas, hasSelection, sourceLayerID: layer.id, sourceLayerName: layer.name, crop, width, height, rgb, mask, placement, reference, subjectPolicy, subjectAlpha };
    } finally {
      for (const result of [scene, isolated]) if (result && result.imageData) result.imageData.dispose();
      if (temporary) {
        await temporary.closeWithoutSaving();
        context.hostControl.unregisterAutoCloseDocument(temporary.id);
      }
      app.activeDocument = doc;
    }
  }, { commandName: pluginName + "：读取图层摆位" });
}
async function captureReference(fullCanvas = false) {
  return captureModal(async context => {
    if (!app.documents.length) throw new Error("请先打开目标画面，并放入参考图层。");
    const doc = app.activeDocument;
    if (doc.activeLayers.length !== 1) throw new Error("请只选中一个参考图层。");
    return readReference(context, doc, doc.activeLayers[0], fullCanvas);
  }, { commandName: pluginName + "：读取替换目标和参考" });
}

async function readReference(context, doc, current, fullCanvas) {
  const scope = await boards.resolve(doc, action, constants.LayerKind.GROUP);
  const refDoc = doc;
  const refIndex = Array.from(boards.container(doc, scope).layers).findIndex(layer => layer.id === current.id);
  if (refIndex < 0 || current.isClippingMask) throw new Error("参考图层请放在组外，不要使用剪贴图层。");
  const binding = { documentID: doc.id, documentName: doc.title, artboard: scope, layerID: current.id, name: current.name };
  if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel === constants.BitsPerChannelType.THIRTYTWO) throw new Error("目标和参考请使用 RGB 模式的 8 位或 16 位文档。");
  const bounds = doc.selection.bounds;
  if (!bounds) throw new Error(MISSING_SELECTION);
  const documentWidth = px(doc.width), documentHeight = px(doc.height);
  const crop = fullCanvas ? fullBounds(doc, scope) : boards.crop(cropBounds, bounds, doc, scope, 0.35);
  const width = crop.right - crop.left, height = crop.bottom - crop.top;
  const refLayer = Array.from(boards.container(refDoc, scope).layers)[refIndex], rb = refLayer.bounds;
  const refBounds = { left: Math.floor(px(rb.left)), top: Math.floor(px(rb.top)), right: Math.ceil(px(rb.right)), bottom: Math.ceil(px(rb.bottom)) };
  if (!boards.contains(boards.bounds(refDoc, scope), refBounds)) throw new Error("参考图层超出画布，请先将完整参考内容放回画布内。");
  if (refBounds.right <= refBounds.left || refBounds.bottom <= refBounds.top) throw new Error("参考图层为空。");
  const temporaries = [], results = [];
  const options = { colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false };
  try {
    const mask = await readSelection(doc, crop);
    const region = selectionRegion(mask, width, height);
    // Only copies change visibility while reading. Hide the original reference
    // together with the completed result in the single apply transaction.
    const targetCopy = await doc.duplicate(pluginName + " 临时目标读取", false);
    temporaries.push(targetCopy); context.hostControl.registerAutoCloseDocument(targetCopy.id);
    await boards.isolate(targetCopy, scope, action);
    const targetLayers = Array.from(boards.container(targetCopy, scope, true).layers);
    if (targetLayers.length !== boards.container(doc, scope).layers.length) throw new Error("临时目标图层结构不一致。");
    targetLayers[refIndex].visible = false;
    const scene = await imaging.getPixels({ ...options, documentID: targetCopy.id, sourceBounds: crop }); results.push(scene);
    if (!scene || !scene.imageData || !scene.imageData.width || (scene.level && scene.level !== 0)) throw new Error("没有可读取的目标画面。");
    const image = scene.imageData, data = await image.getData({ chunky: true });
    const sceneAlpha = placeAlpha(data, image.width, image.height, image.components, scene.sourceBounds, crop);
    if (!sceneAlpha.some(value => value > 0)) throw new Error("隐藏参考后目标画面为空，请显示原图图层或切换到目标文档。");
    const rgb = placeBuffer(data, image.width, image.height, image.components, scene.sourceBounds, crop);
    const refCopy = await refDoc.duplicate(pluginName + " 临时参考读取", false);
    temporaries.push(refCopy); context.hostControl.registerAutoCloseDocument(refCopy.id);
    await boards.isolate(refCopy, scope, action, true);
    const referenceLayers = Array.from(boards.container(refCopy, scope, true).layers);
    if (referenceLayers.length !== boards.container(refDoc, scope).layers.length) throw new Error("临时参考图层结构不一致。");
    for (const [index, layer] of referenceLayers.entries()) layer.visible = index === refIndex;
    const size = workingSize(refBounds.right - refBounds.left, refBounds.bottom - refBounds.top, 768);
    const rendered = await imaging.getPixels({ ...options, documentID: refCopy.id, sourceBounds: refBounds, targetSize: size }); results.push(rendered);
    if (!rendered || !rendered.imageData || !rendered.imageData.width || !rendered.imageData.height) throw new Error("未能读取参考图层。");
    const ri = rendered.imageData, rd = await ri.getData({ chunky: true });
    // A reference has no target coordinates: flatten its returned raster locally.
    const local = { left: 0, top: 0, right: ri.width, bottom: ri.height };
    if (!placeAlpha(rd, ri.width, ri.height, ri.components, local, local).some(value => value > 0)) throw new Error("参考图层在画布内为空，请检查蒙版。");
    const rr = placeBuffer(rd, ri.width, ri.height, ri.components, local, local);
    const reference = { name: refLayer.name, width: ri.width, height: ri.height, png: encodePNG(rr, ri.width, ri.height) };
    return { documentID: doc.id, documentName: doc.title, artboard: scope, documentWidth, documentHeight, source: "reference-selection", fullCanvas, hasSelection: true, sourceLayerID: null, crop, width, height, rgb, mask, region, reference, referenceBinding: { ...binding } };
  } finally {
    try {
      for (const result of results) if (result && result.imageData) result.imageData.dispose();
    } finally {
      try {
        for (const temporary of temporaries.reverse()) {
          await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id);
        }
      } finally { app.activeDocument = doc; }
    }
  }
}

async function decodeResult(file, snapshot) {
  return core.executeAsModal(async context => {
    const previousID = app.documents.length ? app.activeDocument.id : null;
    let temporary, pixels;
    try {
      temporary = await app.open(file);
      context.hostControl.registerAutoCloseDocument(temporary.id);
      const transfer = snapshot.styleOutput === "transfer";
      const fullScene = snapshot.operation === "background" || snapshot.styleOutput === "scene" || transfer && !snapshot.transparent;
      const outpaint = snapshot.operation === "outpaint", cutout = snapshot.operation === "cutout";
      const generate = snapshot.operation === "generate";
      const free = snapshot.operation === "free" || transfer && snapshot.transparent;
      pixels = await imaging.getPixels({ documentID: temporary.id, colorSpace: "RGB", colorProfile: PROFILE, componentSize: 8, applyAlpha: false });
      const image = pixels.imageData, data = await image.getData({ chunky: true });
      if (![3, 4].includes(image.components) || (pixels.level && pixels.level !== 0)) throw new Error("生成结果不是可用的完整 RGB 图像。");
      if (snapshot.fullCanvas) {
        const rgb = canvasRGB(data, image.width, image.height, image.components, pixels.sourceBounds, px(temporary.width), px(temporary.height), snapshot);
        if (outpaint && !snapshot.hasSelection) matchExtensionEdges(rgb, snapshot);
        // Never premultiply or erase pixels beneath an editable Photoshop mask.
        if (snapshot.hasSelection || outpaint) snapshot.editMask = snapshot.mask;
        else if (snapshot.operation === "fusion") snapshot.editMask = relightMask(snapshot);
        else if ((snapshot.enhanceLayer || transfer) && snapshot.contextAlpha && snapshot.contextAlpha.some(v => v < 255)) {
          snapshot.editMask = snapshot.contextAlpha;
        }
        return rgb;
      }
      const opaque = !(outpaint || cutout || generate || free || fullScene);
      const fullRGB = opaque ? opaqueResult(data, image.width, image.height, image.components, pixels.sourceBounds, px(temporary.width), px(temporary.height), snapshot) : null;
      if (fullScene) return backgroundPatch(data, image.width, image.height, image.components, pixels.sourceBounds, px(temporary.width), px(temporary.height), snapshot);
      if (free) {
        const width = px(temporary.width), height = px(temporary.height), bounds = { left: 0, top: 0, right: width, bottom: height };
        if (snapshot.outputSize && (width !== snapshot.outputSize.width || height !== snapshot.outputSize.height)) {
          throw new Error("自由编辑输出尺寸不符，已停止回填以避免拉伸。");
        }
        if (snapshot.outputRatio && snapshot.hasSelection) snapshot.editMask = snapshot.mask;
        const patch = freePatch(placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, bounds, false, false), placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, bounds), width, height, snapshot);
        return patch;
      }
      if (snapshot.operation === "enhance") return qualityPatch(fullRGB, px(temporary.width), px(temporary.height), snapshot);
      if (generate) {
        const width = px(temporary.width), height = px(temporary.height), fullBounds = { left: 0, top: 0, right: width, bottom: height };
        const rgb = placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, fullBounds, false, false);
        const alpha = placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, fullBounds);
        const asset = generatedAsset(rgb, alpha, width, height, snapshot.width, snapshot.height, snapshot.mask);
        snapshot.generatedRGB = asset.rgb; snapshot.generatedAlpha = asset.alpha;
        return maskedRGBA(asset.rgb, asset.alpha);
      }
      if (cutout) {
        const width = px(temporary.width), height = px(temporary.height);
        const alpha = placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, { left: 0, top: 0, right: width, bottom: height });
        snapshot.cutoutAlpha = cutoutMask(resize(alpha, width, height, snapshot.width, snapshot.height, 1), snapshot.contextAlpha);
        return maskedRGBA(snapshot.foregroundRGB, snapshot.cutoutAlpha);
      }
      if (outpaint) {
        const width = px(temporary.width), height = px(temporary.height);
        const fullBounds = { left: 0, top: 0, right: width, bottom: height };
        const fullRGB = placeBuffer(data, image.width, image.height, image.components, pixels.sourceBounds, fullBounds);
        const fullAlpha = placeAlpha(data, image.width, image.height, image.components, pixels.sourceBounds, fullBounds);
        assertOutpaintCoverage(resize(fullAlpha, width, height, snapshot.width, snapshot.height, 1), snapshot.mask);
        const rgb = resize(fullRGB, width, height, snapshot.width, snapshot.height, 3);
        const rendered = outpaintLayer(snapshot.rgb, rgb, snapshot.mask, snapshot.width, snapshot.height, snapshot.blendRadius, snapshot.contextAlpha, resize(fullAlpha, width, height, snapshot.width, snapshot.height, 1));
        snapshot.outpaintRGB = rendered.rgb; snapshot.outpaintAlpha = rendered.alpha;
        Object.assign(snapshot.outpaintInfo || (snapshot.outpaintInfo = {}), { overlap: rendered.overlap, editableMask: true, colorCorrection: "robust-offset" });
        return maskedRGBA(rendered.rgb, rendered.alpha);
      }
      const rgb = resize(fullRGB, px(temporary.width), px(temporary.height), snapshot.width, snapshot.height, 3);
      const patch = finishPatch(snapshot.rgb, rgb, snapshot.mask, snapshot.width, snapshot.height, snapshot.blendRadius, snapshot.operation, snapshot.contextAlpha);
      return patch;
    } finally {
      if (pixels && pixels.imageData) pixels.imageData.dispose();
      if (temporary) {
        await temporary.closeWithoutSaving();
        context.hostControl.unregisterAutoCloseDocument(temporary.id);
      }
      const previous = previousID === null ? null : docByID(previousID);
      if (previous) app.activeDocument = previous;
    }
  }, { commandName: pluginName + "：准备生成结果" });
}
async function applyResult(snapshot, rgba, job) {
  if (!snapshot.fullCanvas && (snapshot.operation === "free" || snapshot.styleOutput === "transfer" && snapshot.transparent)) {
    let visible = false, revealsSource = false;
    const original = snapshot.outputRatio === "original" && !snapshot.hasSelection && snapshot.contextAlpha;
    for (let i = 0; i < snapshot.width * snapshot.height; i++) {
      const alpha = rgba[i * 4 + 3];
      if (alpha && (!snapshot.editMask || Math.round(alpha * snapshot.editMask[i] / 255))) visible = true;
      if (original && Math.round((255 - alpha) * original[i] / 255) > 0) revealsSource = true;
      if (visible && (!original || revealsSource)) break;
    }
    if (!visible) throw new Error("结果在回填范围内全透明，已保留原图。");
    snapshot.revealsSource = revealsSource;
  }
  const styleLabel = snapshot.seriesLevel ? "系列衍生 · " + seriesLabels[snapshot.seriesLevel] : snapshot.styleOutput === "transfer" ? "风格迁移" : "风格参考";
  const label = snapshot.operation === "style" ? styleLabel : snapshot.operation === "background" ? "背景更换" : snapshot.operation === "cutout" ? "背景移除" : OPERATIONS[snapshot.operation || "remove"];
  // Preserve a validation message even if the host drops Error.message across executeAsModal.
  let validationError;
  const result = await core.executeAsModal(async context => {
    if (job.cancelled) throw new Error("已取消。本次结果不会回填。");
    const previousID = app.documents.length ? app.activeDocument.id : null;
    try {
      let doc, container;
      try {
        doc = targetDocument(snapshot);
        app.activeDocument = doc;
        container = await boards.resultContainer(doc, snapshot.artboard, action, constants.LayerKind.GROUP);
      } catch (error) {
        validationError = error;
        return;
      }
      return await writeResult(context, doc, container, snapshot, rgba, job, label);
    } finally {
      if (previousID != null && previousID !== snapshot.documentID) {
        const previous = docByID(previousID);
        if (previous) app.activeDocument = previous;
      }
    }
  }, { commandName: pluginName + "：" + label });
  if (validationError) throw validationError;
  return result;
}

async function writeResult(context, doc, container, snapshot, rgba, job, label) {
  if (context.isCancelled || job.cancelled) throw new Error("已取消回填。");
  const originals = Array.from(container.layers);
  const hide = layersToHide(doc, originals, snapshot, job);
  const history = await context.hostControl.suspendHistory({ documentID: doc.id, name: pluginName + "：" + label });
  let data, maskData, committed = false;
  try {
    // A new result becomes active in Photoshop. Keep the user's selection for the next run.
    const selected = snapshot.styleOutput === "scene" ? Array.from(doc.activeLayers, item => item.id) : [];
    const layer = await doc.createLayer(constants.LayerKind.NORMAL, { name: pluginName + " · " + label, opacity: 100, blendMode: constants.BlendMode.NORMAL });
    const anchor = resultAnchor(originals, snapshot);
    if (anchor) await layer.move(anchor, constants.ElementPlacement.PLACEBEFORE);
    else if (snapshot.artboard) await layer.move(container, constants.ElementPlacement.PLACEINSIDE);
    const cutout = snapshot.operation === "cutout", generate = snapshot.operation === "generate", outpaint = snapshot.operation === "outpaint" && !snapshot.fullCanvas;
    const layerMask = snapshot.editMask || (outpaint ? snapshot.outpaintAlpha : snapshot.cutoutAlpha);
    if (snapshot.fullCanvas && (!rgba || rgba.length !== snapshot.width * snapshot.height * 3 ||
        ((snapshot.hasSelection || snapshot.operation === "outpaint" || snapshot.operation === "fusion") && !layerMask) ||
        (layerMask && layerMask.length !== snapshot.width * snapshot.height))) throw new Error("整图或蒙版尺寸不符，已停止回填。");
    if (cutout && !snapshot.cutoutAlpha) throw new Error("缺少抠图蒙版，已停止回填。");
    if (generate && (!snapshot.generatedRGB || !snapshot.generatedAlpha)) throw new Error("缺少生成素材或透明度数据，已停止回填。");
    if (outpaint && (!snapshot.outpaintRGB || !snapshot.outpaintAlpha)) throw new Error("缺少扩图内容或过渡蒙版，已停止回填。");
    const content = cutout ? snapshot.foregroundRGB : outpaint ? snapshot.outpaintRGB : generate ? maskedRGBA(snapshot.generatedRGB, snapshot.generatedAlpha) : rgba;
    // Qwen free edits keep native RGBA even when a separate selection mask is attached.
    const components = snapshot.fullCanvas || (layerMask && snapshot.operation !== "free") ? 3 : 4;
    data = await imaging.createImageDataFromBuffer(content, { width: snapshot.width, height: snapshot.height, components, colorSpace: "RGB", colorProfile: PROFILE });
    await imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData: data, replace: true, targetBounds: { left: snapshot.crop.left, top: snapshot.crop.top }, commandName: pluginName + "：" + label });
    if (layerMask) {
      maskData = await imaging.createImageDataFromBuffer(layerMask, { width: snapshot.width, height: snapshot.height, components: 1, colorSpace: "Grayscale", colorProfile: "Gray Gamma 2.2" });
      await imaging.putLayerMask({ documentID: doc.id, layerID: layer.id, kind: "user", imageData: maskData, replace: true, targetBounds: { left: snapshot.crop.left, top: snapshot.crop.top }, commandName: pluginName + "：主体蒙版" });
    }
    for (const original of hide) original.visible = false;
    if (selected.length) await selectLayers(selected);
    if (context.isCancelled || job.cancelled) throw new Error("已取消回填。");
    await context.hostControl.resumeHistory(history, true);
    committed = true;
    return layer.id;
  } finally {
    if (data) data.dispose();
    if (maskData) maskData.dispose();
    if (!committed) await context.hostControl.resumeHistory(history, false);
  }
}

async function captureUpscale(source, factor, prepareInput) {
  return prepareInput(await capture(source, "free"), factor);
}
async function smartFrame(layer) {
  const result = await action.batchPlay([{ _obj: "get", _target: [{ _property: "smartObjectMore" }, { _ref: "layer", _id: layer.id }] }], {});
  const points = result[0] && result[0].smartObjectMore && result[0].smartObjectMore.transform;
  if (!points || points.length !== 8 || !points.every(Number.isFinite)) throw new Error("无法确认智能对象位置，请改用新页面打开。");
  return { left: points[0], top: points[1], width: points[2] - points[0], height: points[7] - points[1] };
}
async function applyUpscale(file, snapshot, job, outputMode, token) {
  if (!["document", "place"].includes(outputMode)) throw new Error("未知放大输出方式。");
  return core.executeAsModal(async context => {
    const previousID = app.documents.length ? app.activeDocument.id : null;
    let temporary, created, keep = false;
    try {
      if (job.cancelled) throw new Error("已取消。本次结果不会打开。");
      if (outputMode === "place") targetDocument(snapshot);
      temporary = await app.open(file); context.hostControl.registerAutoCloseDocument(temporary.id);
      if (px(temporary.width) !== snapshot.target.width || px(temporary.height) !== snapshot.target.height) throw new Error("放大结果尺寸与预期不符，已停止放置。");
      const title = (snapshot.documentName || "图像").replace(/\.[^.]+$/, "") + " · " + snapshot.factor + "×";
      if (outputMode === "document") {
        created = await temporary.duplicate(title, false); context.hostControl.registerAutoCloseDocument(created.id);
        await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); temporary = null;
        if (job.cancelled || context.isCancelled) throw new Error("已取消打开结果。");
        context.hostControl.unregisterAutoCloseDocument(created.id); keep = true; app.activeDocument = created;
        return { documentID: created.id, width: snapshot.target.width, height: snapshot.target.height };
      }
      await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); temporary = null;
      const doc = targetDocument(snapshot); app.activeDocument = doc;
      if (!token) throw new Error("无法读取放大文件，请改用新页面打开。");
      const container = await boards.resultContainer(doc, snapshot.artboard, action, constants.LayerKind.GROUP);
      const originals = Array.from(container.layers);
      const hide = layersToHide(doc, originals, snapshot, job);
      const history = await context.hostControl.suspendHistory({ documentID: doc.id, name: pluginName + "：图像放大" });
      let committed = false;
      try {
        if (snapshot.artboard) {
          const selection = await action.batchPlay([{ _obj: "select", _target: [{ _ref: "layer", _id: container.id }, { _ref: "document", _id: doc.id }], makeVisible: false, _options: { dialogOptions: "dontDisplay" } }], {});
          if (!selection[0] || selection[0]._obj === "error") throw new Error("无法定位原画板。");
        }
        const reply = await action.batchPlay([{ _obj: "placeEvent", null: { _path: token, _kind: "local" }, linked: false, _options: { dialogOptions: "dontDisplay" } }], {});
        if (reply[0] && reply[0]._obj === "error") throw new Error("智能对象置入失败，请改用新页面打开。");
        const layer = doc.activeLayers[0];
        if (!layer || originals.some(item => item.id === layer.id) || layer.kind !== constants.LayerKind.SMARTOBJECT) throw new Error("智能对象置入失败，请改用新页面打开。");
        const frame = await smartFrame(layer);
        if (!(frame.width > 0 && frame.height > 0)) throw new Error("智能对象尺寸无效。");
        await layer.scale(snapshot.width / frame.width * 100, snapshot.height / frame.height * 100, constants.AnchorPosition.TOPLEFT);
        const scaled = await smartFrame(layer); await layer.translate(snapshot.crop.left - scaled.left, snapshot.crop.top - scaled.top);
        const anchor = resultAnchor(originals, snapshot);
        if (anchor) await layer.move(anchor, constants.ElementPlacement.PLACEBEFORE);
        else if (snapshot.artboard) await layer.move(container, constants.ElementPlacement.PLACEINSIDE);
        layer.name = pluginName + " · 图像放大 " + snapshot.factor + "×";
        if (job.cancelled || context.isCancelled) throw new Error("已取消放置结果。");
        for (const original of hide) original.visible = false;
        await context.hostControl.resumeHistory(history, true); committed = true;
        return { documentID: doc.id, layerID: layer.id, width: snapshot.target.width, height: snapshot.target.height };
      } finally { if (!committed) await context.hostControl.resumeHistory(history, false); }
    } finally {
      if (temporary) { await temporary.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(temporary.id); }
      if (created && !keep) { await created.closeWithoutSaving(); context.hostControl.unregisterAutoCloseDocument(created.id); }
      if (!keep) { const previous = docByID(previousID); if (previous) app.activeDocument = previous; }
    }
  }, { commandName: pluginName + "：图像放大" });
}
module.exports = { bindFreeLayer, captureFreeLayers, captureStyle, interfaceFontSize, capture, captureBackground, captureFree, captureQuality, captureGeneration, capturePlacedLayer, captureReference, captureUpscale, applyUpscale, decodeResult, applyResult };
