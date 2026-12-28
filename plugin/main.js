"use strict";
const { entrypoints, storage, shell } = require("uxp");
const ps = require("./src/photoshop");
const { ComfyClient } = require("./src/comfy");
const { LAUNCHER_KEY, localServer, savedLauncher, selectLauncher, openLauncher, waitForServer } = require("./src/launcher");
const { OPERATIONS, usesReference } = require("./src/operations");
const { registry, supports, assertSupported } = require("./src/models/registry");
const { loadSettings, taskSettings, saveModel, SERVER_KEY } = require("./src/models/settings");
const { encodePNG } = require("./src/png");
const { createModelPanel } = require("./src/model-panel");
const { createPromptLayout } = require("./src/prompt-layout");
const { PROJECT_URL, checkUpdate } = require("./src/update");
const EDITOR_KEY = "ps7ce.editor.v1";
const version = require("./manifest.json").version;
let downloadUrl = null;
const upscaler = registry.resolve("upscaler");
let editor = registry.resolve("editor"), modelPanel = null;
const modelFields = new Map();
for (const model of registry.all) for (const id of Object.values(model.fields)) modelFields.set(id, model);
const modelFor = operation => operation === "upscale" ? upscaler : editor;
const $ = id => document.getElementById(id);
let activeJob = null, initialized = false, checking = false, currentOperation = "remove";
let launcher = null, starting = false;
let freeLayers = [null], composing = false;
let fitPrompt, promptFont = 12;
const groups = {
  edit: ["remove", "edit", "reference", "fusion", "outpaint", "cutout"],
  create: ["generate", "style"],
  quality: ["enhance", "upscale"]
};
const operations = Object.keys(OPERATIONS);
const lastTool = { edit: "remove", create: "generate", quality: "enhance" };
let currentGroup = "edit", expanded = false, formHost = null;
const drafts = new Map();
let draftKey = null, sourcePreference = "composite";
const styleLayers = { base: null, ref: null };
let bases = editor.resolution.DEFAULT_BASES;
let previewEnabled = true;
const PREVIEW_KEY = "ps7ce.samplingPreview.v1";
const FREE_RATIO_KEY = "ps7ce.freeRatio.v1";
let imageRatio = "original";
const radioOptions = {
  "upscale-output": ["document", "place"],
  "background-mode": ["remove", "replace"],
  source: ["composite", "layer"],
  "free-mode": ["image", "text"],
  "free-ratio": ["original", "canvas"],
  "series-level": ["low", "medium", "high"],
  "style-mode": ["create", "transfer"], precision: Object.keys(bases)
};
const submodes = {
  free: { group: "free-mode", modes: { image: "free", text: "text" } },
  style: { group: "style-mode", modes: { create: "create", transfer: "transfer" } },
  cutout: { group: "background-mode", modes: { remove: "cutout", replace: "background" } }
};
function selectedMode(operation) {
  const sub = submodes[operation];
  return sub ? sub.modes[choice(sub.group)] : operation;
}
function available(operation) {
  return submodes[operation] ? supportedOptions(operation).length > 0 : supports(modelFor(operation), operation);
}
const boundEvents = new Set();
function listenPanel(type, listener) {
  const key = "panel:" + type;
  if (boundEvents.has(key)) return;
  document.body.addEventListener(type, listener, true);
  boundEvents.add(key);
}
async function panelKeydown(event) {
  if (!event.ctrlKey || event.metaKey || composing || event.isComposing || event.keyCode === 229 || event.getModifierState && event.getModifierState("AltGraph")) return;
  if (!formVisible()) return;
  const enter = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter" || event.keyCode === 13;
  if (!enter || event.altKey || event.shiftKey || currentOperation === "upscale") return;
  event.preventDefault(); event.stopPropagation();
  if (event.repeat || activeJob || checking) return;
  await runEdit();
}

function listen(id, type, listener) {
  const key = id + ":" + type;
  if (boundEvents.has(key)) return;
  $(id).addEventListener(type, listener); boundEvents.add(key);
}
async function openProjectLink(url, label) {
  const hint = $("project-link-error");
  hint.classList.add("hidden");
  try {
    const error = await shell.openExternal(url, "在浏览器中打开 Ps7CE-AI 的 GitHub " + label);
    if (!error) return;
  } catch (_) { /* UXP may also reject the request. */ }
  hint.textContent = "未能打开" + label + "，请检查浏览器或 PS 授权。";
  hint.classList.toggle("hidden", false);
}
function setDownload(url) {
  downloadUrl = url;
  const button = $("project-release");
  button.textContent = url ? "点击下载" : "检查更新";
  button.setAttribute("title", url ? "在浏览器中下载 Windows 安装包" : "在 GitHub 检查最新正式版");
}
async function handleUpdate() {
  const button = $("project-release"), note = $("update-note");
  if (button.disabled) return;
  if (downloadUrl) return openProjectLink(downloadUrl, "新版安装包下载链接");
  $("project-link-error").classList.add("hidden");
  setDisabled("project-release", true);
  button.textContent = "检查中…";
  note.classList.add("hidden");
  try {
    const update = await checkUpdate(version, fetch);
    setDownload(update && update.download);
    note.textContent = !update ? "已是最新版" : downloadUrl
      ? "发现新版本 " + update.version : "新版 " + update.version + " 暂无安装包，请稍后重试。";
  } catch (_) {
    setDownload(null);
    note.textContent = "检查失败，请稍后重试或前往项目主页。";
  } finally {
    note.classList.toggle("hidden", false);
    setDisabled("project-release", false);
  }
}
// Native action buttons expose each mode directly; aria-pressed reflects selection.
function setChoice(id, value) {
  value = String(value);
  if (!radioOptions[id].includes(value)) throw new Error("无效选项：" + id);
  for (const option of radioOptions[id]) {
    const button = $(id + "-" + option), selected = option === value;
    button.classList.toggle("active", selected); button.setAttribute("aria-pressed", String(selected));
    button.setAttribute("quiet", "");
  }
}
function choice(id) {
  return radioOptions[id].find(value => $(id + "-" + value).classList.contains("active")) || radioOptions[id][0];
}
function formVisible() {
  return (expanded || currentOperation === "free") && $("settings").classList.contains("hidden");
}
function updateGroups() {
  for (const id of Object.keys(groups)) {
    const open = id === currentGroup && expanded;
    $("tools-" + id).classList.toggle("hidden", !open);
    $("toggle-" + id).setAttribute("aria-expanded", String(open));
    $("toggle-" + id).classList.toggle("selected-group", open);
    $("arrow-" + id).textContent = open ? "▾" : "▸";
  }
}
function toggleGroup(id) {
  if (activeJob || checking) return;
  selectOperation(available(lastTool[id]) ? lastTool[id] : groups[id].find(available), id !== currentGroup || !expanded);
}
function renderLayerPicker(button, binding) {
  button.textContent = binding ? binding.name : "点击选择图层";
  button.setAttribute("title", binding ? binding.name + "（点击取消选择）" : "绑定 PS 当前选中的图层");
}
function toggleStyleLayer(role) {
  if (activeJob || checking) return;
  try {
    const binding = styleLayers[role] ? null : ps.bindFreeLayer();
    const other = styleLayers[role === "base" ? "ref" : "base"];
    if (binding && other && choice("style-mode") === "transfer") {
      if (other.documentID !== binding.documentID) throw new Error("原图和风格须来自同一文档。");
      if (other.layerID === binding.layerID) throw new Error("原图和风格请绑定不同的图层。");
    }
    styleLayers[role] = binding;
    renderLayerPicker($("style-" + role), binding);
    status("就绪");
  } catch (error) { showError(error); }
}
function saveUpscaleOptions() {
  if (!upscaler) return;
  const factor = Number($("upscale-factor").value);
  try { localStorage.setItem(upscaler.optionsKey, JSON.stringify({ factor: upscaler.scale.valid(factor) ? factor : upscaler.scale.initial, newDocument: choice("upscale-output") === "document" })); }
  catch (_) { if (activeJob) activeJob.unsaved = true; else status("放大设置仅本次生效。"); }
}
function setDisabled(id, disabled) {
  if (disabled) $(id).setAttribute("disabled", ""); else $(id).removeAttribute("disabled");
}
function renderPreviewSetting() {
  const button = $("toggle-preview");
  button.textContent = previewEnabled ? "开" : "关";
  button.classList.toggle("active", previewEnabled);
  button.setAttribute("aria-pressed", String(previewEnabled));
}
function fitPreview() {
  if (!activeJob || !activeJob.previewURL) return;
  const frame = $("sampling-preview");
  const ratio = activeJob.previewRatio;
  const width = Math.max(1, ($("panel-content").clientWidth || document.body.clientWidth || 280) - 24);
  const height = Math.min(256, (document.body.clientHeight || 800) * 0.22);
  const h = Math.min(height, width / ratio);
  frame.style.width = Math.max(1, Math.round(h * ratio)) + "px";
  frame.style.height = Math.max(1, Math.round(h)) + "px";
}
function releasePreviewURL(url) {
  try { if (url) URL.revokeObjectURL(url); } catch (_) { /* Best effort in older hosts. */ }
}
function showPreview(job, bytes, type) {
  if (job !== activeJob || !job.onPreview || job.cancelled) return;
  const img = $("sampling-preview"), previous = job.previewURL;
  try {
    job.previewURL = URL.createObjectURL(new Blob([bytes], { type }));
    releasePreviewURL(previous);
    if (!previous) {
      $("operation").classList.add("previewing");
      fitPreview();
    }
    img.src = job.previewURL;
    img.classList.toggle("hidden", false);
  } catch (_) {
    clearPreview(job);
  }
}
function clearPreview(job) {
  job.onPreview = null;
  if (!job.previewURL) return;
  const img = $("sampling-preview"), url = job.previewURL;
  job.previewURL = null;
  try {
    img.classList.add("hidden");
    $("operation").classList.toggle("previewing", false);
    img.removeAttribute("src");
  } catch (_) { /* An unavailable image widget must not block result placement. */ }
  releasePreviewURL(url);
}
const panelCopy = {
  remove: ["选中要移除的区域，结果放入新图层。", "补充说明（可选）", "移除选区"],
  edit: ["选区内修改或添加内容，请留够阴影空间。", "修改描述（必填）", "修改选区"],
  reference: ["框选替换区域，取图时排除当前参考层。未改动时隐藏参考层。", "替换描述（必填）", "开始替换"],
  fusion: ["读取当前素材和可见画面，匹配环境光影。忽略选区。", "融合要求（可选）", "开始融合"],
  outpaint: ["先扩大画布，自动补边缘透明区域，也可指定选区。", "扩展描述（可选）", "扩展画面"],
  cutout: ["忽略选区，提取指定主体。未改动时隐藏原图层。", "主体说明（可选）", "移除背景"],
  background: ["按选区或画布更换背景，主体细节可能重绘。", "背景描述（必填）", "更换背景"],
  generate: ["按选区或画布生成透明素材。摆好后可用图像融合。", "素材描述（必填）", "生成素材"],
  transfer: ["保留原图构图，转换画风。选区限定回填范围。", "补充要求（可选）", "风格迁移"],
  create: ["参考当前图层，留空自动衍生。", "新内容（可选）", "系列衍生"],
  enhance: ["原尺寸修复清晰度，可能重绘细节。", "补充要求（可选）", "一键优化"],
  free: ["按提示词编辑，选区限定回填范围。", "提示词（必填）", "生成"],
  text: ["按画布比例生成，选区仅限定回填范围。", "提示词（必填）", "生成"]
};
const CONNECTION_FAILED = "连接 ComfyUI 失败";
function status(message, error = false, detail = "") {
  const offline = error && message === CONNECTION_FAILED;
  if (offline) $("connection-state").textContent = "连接失败";
  $("connection-state").classList.toggle("hidden", offline);
  const field = $("status");
  field.textContent = message; field.className = error ? "error" : "";
  if (detail && detail !== message) field.setAttribute("title", detail);
  else field.removeAttribute("title");
  field.scrollTop = 0;
}
function errorText(error) {
  const message = error.message || "操作未完成，请重试。";
  if (error.number === 9) return "PS 正忙，请稍后重试。";
  if (message.startsWith("无法连接 ComfyUI（")) return CONNECTION_FAILED;
  if (/^服务地址应类似/.test(message)) return "请检查 ComfyUI 地址。";
  if (/^ComfyUI HTTP/.test(message)) return "ComfyUI 请求失败。";
  if (/^ComfyUI 请求超时/.test(message)) return "连接超时，请重试。";
  if (/^ComfyUI 缺少/.test(message)) return "ComfyUI 缺少所需节点。";
  if (/^系列衍生缺少/.test(message)) return "缺少节点，请按描述生成。";
  if (/^找不到图像放大模型/.test(message)) return "请检查放大模型名称。";
  if (/^找不到模型：/.test(message)) return "请检查模型名称。";
  if (currentOperation !== "upscale" && /out of memory|CUDA_ERROR_OUT_OF_MEMORY|allocation on device|not enough GPU memory/i.test(message)) return "显存不足，请降低处理精度。";
  if (/^生成失败/.test(message)) return "生成失败，请检查 ComfyUI。";
  if (/^已取消。/.test(message)) return "已取消。";
  if (/^请先在画布上创建选区/.test(message)) return "请先创建选区。";
  if (/^模型结果在处理区域/.test(message)) return "透明度异常，已停止回填。";
  if (/^画质提升请使用/.test(message)) return "请改用可见图层。";
  if (/^素材请使用/.test(message)) return "请使用可见的独立素材层。";
  if (/^任务已离开队列/.test(message)) return "任务已结束，未获取到结果。";
  // Keep short instructions intact. For longer diagnostics prefer a complete clause.
  if (message.length <= 20 && !/[\r\n]/.test(message)) return message;
  const first = message.split(/[，。；\r\n]/, 1)[0];
  return first && first.length < 20 && first !== message ? first + "。" : "操作失败，悬停查看详情。";
}
function showError(error, cancelled = false) {
  if (cancelled) {
    status(activeJob.stopMessage || (activeJob.output ? "已停止回填。" : activeJob.promptID ? "已停止回填，取消未确认。" : "已取消。"));
    return;
  }
  if (activeJob && activeJob.output) $("timing").textContent = "已生成 · " + activeJob.output.filename;
  status(errorText(error), true, error.message);
  console.error(error);
}
function renderFreeLayers() {
  const list = $("free-layer-list"); list.innerHTML = "";
  let nextNumber = 2;
  freeLayers.forEach((binding, index) => {
    const row = document.createElement("div"); row.className = "free-layer-row";
    const label = document.createElement("span"); label.textContent = !index ? "图 1" : binding ? "图 " + nextNumber++ : "—";
    const pick = document.createElement("sp-action-button"); pick.className = "layer-picker";
    renderLayerPicker(pick, binding);
    pick.addEventListener("click", () => {
      if (activeJob || checking) return;
      try {
        const next = binding ? null : ps.bindFreeLayer();
        if (next && freeLayers.some((b,i) => i !== index && b && b.documentID !== next.documentID)) throw new Error("所有输入须来自同一文档。");
        freeLayers[index] = next; renderFreeLayers();
      } catch (error) { showError(error); }
    });
    const remove = document.createElement("sp-action-button"); remove.textContent = "X"; remove.setAttribute("aria-label", binding ? "删除" + label.textContent : "删除空行");
    remove.addEventListener("click", () => { if (activeJob || checking) return; freeLayers.splice(index,1); if (!freeLayers.length) freeLayers.push(null); renderFreeLayers(); });
    row.appendChild(label); row.appendChild(pick); row.appendChild(remove); list.appendChild(row);
  });
  setDisabled("free-add", freeLayers.length >= editor.maxInputs || !!activeJob || checking);
}
function canChooseSource() {
  if (currentOperation === "free" || !$("settings").classList.contains("hidden")) return false;
  return !expanded || (currentGroup !== "create" && !usesReference(currentOperation));
}
function updateFreeRatio() {
  const text = choice("free-mode") === "text";
  setChoice("free-ratio", text ? "canvas" : imageRatio);
  $("free-ratio-section").classList.toggle("unavailable", text);
  for (const value of radioOptions["free-ratio"]) {
    setDisabled("free-ratio-" + value, text || !!activeJob || checking);
  }
}
function updateSource() {
  const available = canChooseSource();
  const currentOnly = expanded && currentOperation === "style" && choice("style-mode") === "create";
  const selected = available ? sourcePreference : currentOnly ? "layer" : null;
  $("source-section").classList.toggle("unavailable", !available);
  for (const value of radioOptions.source) {
    const button = $("source-" + value);
    button.classList.toggle("active", selected === value);
    button.setAttribute("aria-pressed", String(selected === value));
    setDisabled("source-" + value, !available || !!activeJob || checking);
  }
}
function updatePrecision() {
  const upscaleOnly = expanded && currentOperation === "upscale";
  $("precision-section").classList.toggle("unavailable", upscaleOnly);
  for (const mode of radioOptions.precision) {
    setDisabled("precision-" + mode, upscaleOnly || !!activeJob || checking);
    $("precision-" + mode).setAttribute("title", upscaleOnly ? "图像放大使用原始像素" : "正方形基准 " + bases[mode] + " px");
  }
}
function savePrecision() {
  try {
    localStorage.setItem(editor.precisionKey, JSON.stringify({ mode: choice("precision"), bases }));
  } catch (_) { status("处理精度仅本次生效。", true); }
}
function resetPrecisionNote() {
  const { MIN_BASE, MAX_BASE, GRID } = editor.resolution;
  $("precision-note").textContent = MIN_BASE + "～" + MAX_BASE + " px，按 " + GRID + " 的倍数递增。";
  $("precision-note").classList.toggle("error", false);
}
function renderBases() {
  for (const mode of radioOptions.precision) $("base-" + mode).value = String(bases[mode]);
  resetPrecisionNote();
}
function applyBases() {
  const { validBases, validBase, MIN_BASE, MAX_BASE, GRID } = editor.resolution;
  const next = {};
  for (const mode of radioOptions.precision) next[mode] = Number($("base-" + mode).value);
  if (!validBases(next)) {
    $("precision-note").textContent = Object.values(next).every(validBase)
      ? "请按快速、均衡、高清从小到大设置。" : "请输入 " + MIN_BASE + "～" + MAX_BASE + " 之间的 " + GRID + " 的倍数。";
    $("precision-note").classList.add("error");
    return false;
  }
  if (radioOptions.precision.some(mode => bases[mode] !== next[mode])) {
    bases = next;
    savePrecision();
    updatePrecision();
  }
  resetPrecisionNote();
  return true;
}
function initPrecision() {
  const { DEFAULT_BASES, validBases, MIN_BASE, MAX_BASE, GRID } = editor.resolution;
  $("precision-model").textContent = editor.name;
  $("precision-hint").textContent = editor.resolutionHint || "按正方形边长设定像素预算，横竖图自动换算。小图不会放大到所选档位。";
  let stored;
  try { stored = JSON.parse(localStorage.getItem(editor.precisionKey)); } catch (_) { /* Invalid preferences use defaults. */ }
  bases = stored && validBases(stored.bases) ? stored.bases : DEFAULT_BASES;
  setChoice("precision", stored && radioOptions.precision.includes(stored.mode) ? stored.mode : editor.defaultPrecision);
  for (const mode of radioOptions.precision) {
    const field = $("base-" + mode);
    field.setAttribute("min", String(MIN_BASE));
    field.setAttribute("max", String(MAX_BASE));
    field.setAttribute("step", String(GRID));
    listen("base-" + mode, "change", applyBases);
  }
  renderBases();
  listen("reset-precision", "click", () => {
    if (activeJob || checking) return;
    bases = editor.resolution.DEFAULT_BASES;
    renderBases();
    savePrecision();
    updatePrecision();
  });
}
function resetModel(model) {
  if (activeJob || checking) return;
  for (const [key, id] of Object.entries(model.fields)) $(id).value = model.defaults[key];
  $("connection-state").textContent = "待检查连接";
  try {
    saveModel(localStorage, model, id => $(id).value);
    status("已恢复默认模型设置。");
  } catch (error) { showError(error); }
}
function renderEditor() {
  modelPanel.select(editor);
  $("free-limit").textContent = "图1为编辑底图，最多" + editor.maxInputs + "张输入图。";
  initPrecision();
  let level;
  try { if (editor.seriesKey) level = localStorage.getItem(editor.seriesKey); } catch (_) { /* Session-only preference. */ }
  setChoice("series-level", radioOptions["series-level"].includes(level) ? level : "medium");
  renderFreeLayers();
}
function changeEditor(event) {
  const index = event && event.target && Number.isInteger(event.target.selectedIndex)
    ? event.target.selectedIndex : $("editor-model").selectedIndex;
  const next = modelPanel.editors[index];
  if (!next || next === editor) return;
  if (activeJob || checking) { modelPanel.select(editor); return; }
  // Never silently discard a bound layer or renumber a reference in the prompt.
  if (freeLayers.slice(next.maxInputs).some(Boolean) && next.maxInputs > 0) {
    const compact = [freeLayers[0], ...freeLayers.slice(1).filter(Boolean)];
    if (compact.length <= next.maxInputs) freeLayers = compact;
  }
  if (freeLayers.slice(next.maxInputs).some(Boolean)) {
    modelPanel.select(editor);
    status("请先移除图" + (next.maxInputs + 1) + "及之后的参考图。", true);
    return;
  }
  freeLayers = freeLayers.slice(0, Math.max(1, next.maxInputs));
  editor = next;
  renderEditor();
  $("connection-state").textContent = "待检查连接";
  $("timing").textContent = "";
  status("就绪");
  // Do not let Ctrl+Enter run a replacement tool when the old mode disappears.
  const openTool = lastTool[currentGroup];
  if (expanded && !supports(modelFor(openTool), selectedMode(openTool))) expanded = false;
  if (available(currentOperation)) selectOperation(currentOperation, expanded);
  else {
    expanded = false;
    const fallback = groups[currentGroup].find(available);
    if (fallback) selectOperation(fallback, false);
    else { updateOperation(); refresh(); }
  }
  try { localStorage.setItem(EDITOR_KEY, editor.id); }
  catch (_) { status("模型选择仅本次生效。", true); }
}
function switchDraft(key) {
  if (key === draftKey) return;
  const field = $("instruction");
  if (draftKey) drafts.set(draftKey, field.value);
  draftKey = key;
  field.value = drafts.get(key) || "";
}
function supportedOptions(operation) {
  const { group, modes } = submodes[operation];
  return radioOptions[group].filter(option => supports(editor, modes[option]));
}
function renderToolChoices() {
  const background = supportedOptions("cutout");
  const styles = supportedOptions("style");
  const singleStyle = styles.length === 1 && !available("generate");
  $("operation-cutout").textContent = background.length === 1
    ? (background[0] === "replace" ? "背景更换" : "背景移除") : OPERATIONS.cutout;
  $("create-choices").classList.toggle("hidden", singleStyle);
  $("create-heading").classList.toggle("hidden", !singleStyle);
  $("create-heading").textContent = singleStyle ? (styles[0] === "transfer" ? "风格迁移" : "风格参考") : "";
  $("background-section").classList.toggle("hidden", currentOperation !== "cutout" || background.length < 2);
  $("style-mode").classList.toggle("hidden", currentOperation !== "style" || styles.length < 2);
  $("free-mode").classList.toggle("hidden", supportedOptions("free").length < 2);
}
function gate(id, supported, busy) {
  setDisabled(id, busy || !supported);
  $(id).classList.toggle("hidden", !supported);
}
function refresh() {
  const busy = !!activeJob || checking;
  setDisabled("editor-model", busy);
  for (const row of Array.from($("free-layer-list").children)) {
    for (const button of [row.children[1], row.children[2]]) {
      if (busy) button.setAttribute("disabled", ""); else button.removeAttribute("disabled");
    }
  }
  for (const model of registry.all) {
    setDisabled("reset-model-" + model.id, busy);
    setDisabled("toggle-model-" + model.id, busy);
  }
  setDisabled("free-back", busy); setDisabled("free-add", busy || freeLayers.length >= editor.maxInputs);
  for (const id of ["remove", "check", "free-memory", "toggle-settings", ...modelFields.keys(), "upscale-factor", "instruction", "clear-instruction"]) setDisabled(id, busy);
  renderLauncher();
  for (const id of ["style-base", "style-ref", ...Object.keys(groups).map(key => "toggle-" + key)]) setDisabled(id, busy);
  for (const name of operations) {
    if (name === "free") setDisabled("operation-free", busy || !available(name));
    else gate("operation-" + name, available(name), busy);
  }
  for (const [group, values] of Object.entries(radioOptions)) for (const value of values) setDisabled(group + "-" + value, busy);
  for (const { group, modes } of Object.values(submodes)) {
    for (const [option, mode] of Object.entries(modes)) {
      gate(group + "-" + option, supports(editor, mode), busy);
    }
  }
  for (const mode of radioOptions.precision) setDisabled("base-" + mode, busy);
  setDisabled("reset-precision", busy);
  setDisabled("toggle-preview", busy);
  updateFreeRatio();
  updateSource();
  updatePrecision();
  updateStyleAction();
  setDisabled("cancel", !activeJob || activeJob.cancelled || activeJob.committing);
}
function selectOperation(operation, open = true) {
  if (activeJob || checking || !operations.includes(operation) || !available(operation)) return;
  const sub = submodes[operation];
  if (sub && !supports(editor, selectedMode(operation))) {
    setChoice(sub.group, supportedOptions(operation)[0]);
  }
  if (operation !== "free") {
    currentGroup = Object.keys(groups).find(id => groups[id].includes(operation));
    lastTool[currentGroup] = operation;
    expanded = open;
  }
  if (operation !== currentOperation) {
    currentOperation = operation;
    status("就绪"); $("timing").textContent = "";
  }
  $("panel-content").scrollTop = 0;
  updateOperation(); refresh();
}
function updateOperation() {
  const op = currentOperation, free = op === "free", scale = op === "upscale";
  const settings = !$("settings").classList.contains("hidden");
  const style = op === "style", create = choice("style-mode") === "create";
  const text = free && choice("free-mode") === "text";
  const mode = selectedMode(op);
  const visible = formVisible();
  const host = free ? "free-host" : "tools-" + currentGroup;
  switchDraft(mode);
  if (visible && host !== formHost) {
    // Only the form changes parent. The section headings never change order.
    $(host).appendChild($("tool-body"));
    formHost = host;
  }
  const hide = (id, hidden) => $(id).classList.toggle("hidden", hidden);
  hide("operation", settings || free);
  hide("operation-free", settings || free || !available("free"));
  hide("free-heading", settings || !free);
  hide("free-back", settings || !free);
  hide("free-host", settings || !free);
  hide("tool-body", !visible);
  hide("main-actions", !visible);
  hide("work-area", !visible || scale);
  hide("upscale-section", !visible || !scale);
  hide("free-section", !free);
  hide("free-inputs", !free || text);
  renderToolChoices();
  hide("style-section", !style || create);
  hide("series-level", !style || !create || !supports(editor, "series"));
  hide("pinned-options", settings);
  hide("source-section", free);
  hide("free-ratio-section", !free);
  updatePrecision();
  updateSource();
  for (const operation of operations) {
    const button = $("operation-" + operation);
    button.classList.toggle("active", operation === op);
    button.setAttribute("aria-pressed", String(operation === op));
  }
  updateGroups();
  fitPanel();
  if (scale) { $("remove").textContent = "图像放大"; return; }
  const [hint, label, action] = panelCopy[mode];
  $("operation-hint").textContent = (editor.hints && editor.hints[mode]) || hint;
  $("instruction-label").textContent = label;
  if (style && create) updateStyleAction();
  else $("remove").textContent = action;
}
function selectedSeriesLevel(operation, instruction) {
  if (operation !== "style" || choice("style-mode") !== "create" || instruction.trim()) return null;
  return choice("series-level");
}
function updateStyleAction() {
  if (currentOperation !== "style" || choice("style-mode") !== "create") return;
  const manual = !!$("instruction").value.trim();
  const series = supports(editor, "series");
  const action = manual || !series ? "按描述生成" : panelCopy.create[2];
  setDisabled("remove", !!activeJob || checking || (!manual && !series));
  $("operation-hint").textContent = (editor.hints && editor.hints.create) || (manual || !series ? "参考当前图层，按描述生成。" : panelCopy.create[0]);
  $("instruction-label").textContent = series ? panelCopy.create[1] : "新内容（必填）";
  for (const level of radioOptions["series-level"]) gate("series-level-" + level, series, manual || !!activeJob || checking);
  if ($("remove").textContent !== action) $("remove").textContent = action;
}
function effectiveSource() {
  if (currentOperation === "generate") return "text";
  if (currentOperation === "style") return choice("style-mode") === "create" ? "text" : "layer";
  if (currentOperation === "free") return choice("free-mode") === "text" ? "text" : "layer";
  return usesReference(currentOperation) ? "composite" : sourcePreference;
}
function capabilityMode(operation) {
  const mode = selectedMode(operation);
  return mode === "free" && imageRatio === "canvas" ? "free-canvas" : mode;
}
function readSettings(model, task) {
  const precision = choice("precision");
  return taskSettings(localStorage, model, id => $(id).value,
    model === editor ? { precision, resolutionBase: bases[precision] } : {}, () => { task.unsaved = true; });
}
function cancelled(job) { if (job.cancelled) throw new Error("已取消。本次结果不会回填。"); }
function renderLauncher() {
  const local = localServer($("server").value);
  const busy = !!activeJob || checking || starting;
  setDisabled("server", busy);
  for (const id of ["launcher-file", "launcher-clear", "launch-comfy"]) setDisabled(id, busy || !local);
  $("launcher-row").classList.toggle("hidden", !local);
  $("launcher-clear").classList.toggle("hidden", !launcher);
  $("launcher-file").textContent = launcher ? launcher.path.split("\\").pop() : "选择 BAT / CMD";
  $("launcher-file").setAttribute("title", launcher ? launcher.path : "选择本机 ComfyUI 启动文件");
  $("launch-comfy").classList.toggle("hidden", !local);
  $("launch-comfy").textContent = starting ? "启动中…" : "启动 ComfyUI";
  $("launch-comfy").setAttribute("title", launcher ? launcher.path : "首次点击选择启动文件");
  $("free-memory").textContent = local ? "释放缓存" : "释放模型与执行缓存";
}
async function configureLauncher(clear = false) {
  if (activeJob || checking || starting || !localServer($("server").value)) return;
  checking = true; refresh();
  try {
    const selected = clear ? null : await selectLauncher(storage.localFileSystem);
    if (!clear && !selected) return;
    if (clear) localStorage.removeItem(LAUNCHER_KEY);
    else localStorage.setItem(LAUNCHER_KEY, JSON.stringify(selected));
    launcher = selected;
    status(clear ? "已清除启动文件设置。" : "已选择文件，点击启动 ComfyUI。");
  } catch (error) { showError(error); }
  finally { checking = false; refresh(); }
}
async function launchComfy() {
  const address = $("server").value.trim();
  if (activeJob || checking || starting || !localServer(address)) return;
  if (!launcher) return configureLauncher();
  const client = new ComfyClient(address);
  client.timeout = 3500;
  checking = true; refresh(); status("检查本地服务…");
  try {
    if (await client.isRunning()) {
      $("connection-state").textContent = "已连接";
      status("ComfyUI 已在运行。");
      return;
    }
    $("connection-state").textContent = "未连接";
    status("正在打开启动文件…");
    await openLauncher(storage.localFileSystem, shell, launcher);
    starting = true;
  } catch (error) {
    $("connection-state").textContent = "未连接";
    showError(error);
    return;
  } finally { checking = false; refresh(); }

  // Keep editing available during cold start. Don't overwrite a newer task's status.
  const waiting = "等待 ComfyUI 就绪…";
  status(waiting);
  try {
    await waitForServer(client);
    if (!activeJob && !checking) {
      $("connection-state").textContent = "已连接";
      if ($("status").textContent === waiting) status("ComfyUI 已就绪。");
    }
  } catch (error) {
    if ($("status").textContent === waiting) showError(error);
  } finally { starting = false; renderLauncher(); }
}
async function freeMemory() {
  if (activeJob || checking) return;
  checking = true; refresh(); status("正在请求清理缓存…");
  try {
    const client = new ComfyClient($("server").value.trim());
    await client.freeMemory();
    status("已请求清理缓存。");
  } catch (error) { showError(error); }
  finally { checking = false; refresh(); }
}
async function check() {
  if (activeJob || checking) return;
  checking = true; refresh(); status("检查连接…");
  try {
    const op = expanded || currentOperation === "free" ? currentOperation : null;
    const settingsOpen = !$("settings").classList.contains("hidden");
    const configuring = settingsOpen && !$("settings-models-content").classList.contains("hidden") && modelPanel.open;
    const model = configuring || modelFor(op);
    const task = {}, settings = readSettings(model, task), client = new ComfyClient(settings.server);
    const series = !configuring && supports(model, "series") ? selectedSeriesLevel(op, $("instruction").value) : null;
    await client.check(model, settings, series, configuring ? null : capabilityMode(op));
    $("connection-state").textContent = "已连接";
    status(task.unsaved ? "连接正常，设置仅本次生效。" : configuring ? model.name + " 连接正常。" : "连接正常。");
  } catch (error) { $("connection-state").textContent = "连接失败"; showError(error); }
  finally { checking = false; refresh(); }
}
async function diagnostic(job, write) {
  try { return await write(); }
  catch (error) { job.diagnosticFailed = true; console.error(error); }
}
function completed(job, message) {
  status(job.visibilitySkipped ? "已放入结果，原层显隐未改。" : message);
  if (job.unsaved) $("timing").textContent += " · 设置仅本次生效";
  if (job.diagnosticFailed) $("timing").textContent += " · 诊断未保存";
}
async function generate(job, graph) {
  const client = job.client;
  // Wait for the acknowledged ID. Older servers may replace the client UUID.
  job.submitting = true;
  try { await client.submit(graph, job); }
  finally {
    job.submitting = false;
    if (job.cancelled) await stopServerJob(job);
  }
  cancelled(job);
  const upscale = job.model === upscaler;
  if (!upscale) status(job.seriesLevel ? "读图并构思新画面…" : "等待生成…");
  const output = await client.wait(job, text => {
    if (!job.cancelled) status(upscale ? "图像放大 · " + text : text);
  });
  cancelled(job);
  clearPreview(job);
  job.output = output;
  status("下载生成结果…");
  const result = await client.download(output);
  cancelled(job);
  return { output, result };
}
async function runUpscale(job, settings, source, factor, outputMode, started) {
  try {
    status("读取放大范围…");
    const snapshot = await ps.captureUpscale(source, factor, job.model.prepareInput); cancelled(job);
    const client = new ComfyClient(settings.server); job.client = client;
    status("检查 " + job.model.name + "…"); await client.check(job.model, settings); cancelled(job);
    $("connection-state").textContent = "已连接";
    status("上传原始图像…");
    const image = await client.upload(encodePNG(snapshot.rgba, snapshot.width, snapshot.height, 4), "upscale-original"); cancelled(job);
    const graph = job.model.buildGraph({ settings, image, factor });
    status("图像放大中…");
    const { output, result } = await generate(job, graph);
    const folder = await storage.localFileSystem.getDataFolder();
    const fileName = "upscaled-" + Date.now() + ".png";
    const file = await folder.createFile(fileName, { overwrite: false });
    await file.write(result.buffer, { format: storage.formats.binary });
    const metadata = { modelId: job.model.id, operation: "upscale", artboard: snapshot.artboard, source, sourceLayerID: snapshot.sourceLayerID, sourceLayerName: snapshot.sourceLayerName, documentName: snapshot.documentName, crop: snapshot.crop, inputSize: { width: snapshot.width, height: snapshot.height }, size: snapshot.target, factor, outputMode, seed: graph[job.model.nodes.sampler].inputs.seed, settings, promptID: job.promptID, output, fileName };
    await diagnostic(job, async () => {
      const metaFile = await folder.createFile("last-result.json", { overwrite: true });
      await metaFile.write(JSON.stringify(metadata, null, 2));
    });
    cancelled(job);
    job.committing = true; refresh(); status(outputMode === "document" ? "打开新页面…" : "放置智能对象…");
    const token = outputMode === "place" ? storage.localFileSystem.createSessionToken(file) : null;
    await ps.applyUpscale(file, snapshot, job, outputMode, token);
    $("timing").textContent = snapshot.target.width + " × " + snapshot.target.height + " · " + factor + " 倍 · " + ((Date.now() - started) / 1000).toFixed(1) + " 秒";
    completed(job, outputMode === "document" ? "已在新页面打开。" : "智能对象已放回原位。");
  } catch (error) {
    if (/out of memory|CUDA_ERROR_OUT_OF_MEMORY|allocation on device|显存不足/i.test(error.message || "")) {
      console.error(error); throw new Error("放大失败，请降低倍数。");
    }
    throw error;
  }
}
async function startUpscale() {
  if (activeJob || checking) return;
  const job = { model: upscaler, cancelled: false }, started = Date.now(); activeJob = job;
  refresh(); $("timing").textContent = "";
  try {
    assertSupported(job.model, "upscale");
    saveUpscaleOptions();
    const factor = Number($("upscale-factor").value), outputMode = choice("upscale-output");
    const source = sourcePreference, settings = readSettings(job.model, job);
    await runUpscale(job, settings, source, factor, outputMode, started);
  } catch (error) { showError(error, job.cancelled); }
  finally { activeJob = null; refresh(); }
}
function captureInput(operation, source, styleInput, bindings, model) {
  const { fullCanvas, separateFusion } = model;
  const options = fullCanvas ? [true] : [];
  switch (operation) {
    case "background": return ps.captureBackground(source, ...options);
    case "style": return ps.captureStyle(styleInput.base, styleInput.ref, styleInput.output, ...options);
    case "free": return source === "text" ? ps.captureFree(source, ...options) : ps.captureFreeLayers(bindings, fullCanvas, imageRatio);
    case "enhance": return ps.captureQuality(source, ...options);
    case "generate": return ps.captureGeneration();
    case "reference": return ps.captureReference(...options);
    case "fusion":
      if (fullCanvas || separateFusion) return ps.capturePlacedLayer(operation, { fullCanvas, separateFusion });
      return ps.capturePlacedLayer(operation);
    default: return ps.capture(source, operation, ...options);
  }
}
async function runEdit() {
  if (activeJob || checking) return;
  const job = { model: editor, preview: previewEnabled, cancelled: false }, started = Date.now();
  activeJob = job; refresh(); $("timing").textContent = "";
  try {
    const mode = selectedMode(currentOperation);
    const operation = mode === "background" ? mode : currentOperation;
    const source = effectiveSource(), instruction = $("instruction").value;
    const bindings = freeLayers.slice();
    job.seriesLevel = selectedSeriesLevel(operation, instruction);
    assertSupported(job.model, mode, mode === "free" ? bindings.filter(Boolean).length : 0);
    if (job.seriesLevel && !supports(job.model, "series")) {
      throw new Error("当前模型不支持自动衍生，请填写新内容。");
    }
    const settings = readSettings(job.model, job);
    if (operation === "free" && source !== "text" && !bindings[0]) throw new Error("请先选择图1的编辑底图。");
    let styleInput = null;
    if (operation === "style" && source === "text") {
      // Snapshot the selection before the connection check, independently of transfer bindings.
      styleInput = { output: "scene", base: null, ref: ps.bindFreeLayer() };
    } else if (operation === "style") {
      if (!styleLayers.base) throw new Error("请先绑定原图图层。");
      if (!styleLayers.ref) throw new Error("请先绑定风格图层。");
      styleInput = { output: "transfer", ...styleLayers };
    }
    cancelled(job);
    if (["edit", "generate", "free"].includes(operation) && !instruction.trim()) throw new Error(operation === "free" ? "请填写提示词。" : operation === "generate" ? "请先填写素材描述。" : "请先填写编辑指令。");
    if (operation !== "background" && !Object.prototype.hasOwnProperty.call(OPERATIONS, operation)) throw new Error("未知编辑功能。");
    if (operation === "background" && !instruction.trim()) throw new Error("请填写新背景的描述。");
    if (operation === "reference" && !instruction.trim()) throw new Error("请填写替换描述。");
    const client = new ComfyClient(settings.server);
    job.client = client;
    const requiredMode = capabilityMode(operation);
    status(operation === "reference" ? "读取选区和参考图…" : operation === "fusion" ? "读取素材和场景…" : "读取图像和选区…");
    const snapshot = await captureInput(operation, source, styleInput, bindings, job.model); cancelled(job);
    snapshot.operation = operation;
    status("连接中…"); await client.check(job.model, settings, job.seriesLevel, requiredMode); cancelled(job);
    $("connection-state").textContent = "已连接";
    if (job.seriesLevel) snapshot.seriesLevel = job.seriesLevel;
    const reference = snapshot.reference || null, placement = snapshot.placement || null;
    const inputs = await job.model.prepareInputs({ operation, settings, source, snapshot, instruction }, async (bytes, label) => {
      cancelled(job);
      status(label === "selection" ? "上传选区约束…" : label.includes("reference") ? "上传参考图…" : "上传图像…");
      const name = await client.upload(bytes, label);
      cancelled(job);
      return name;
    }, size => {
      $("timing").textContent = (operation === "free" ? "输出 " : source === "text" ? "画布 " : "取图 ") + snapshot.width + "×" + snapshot.height + " → 处理 " + size.width + "×" + size.height;
    });
    cancelled(job);
    const { size, reference: referenceName } = inputs;
    const seed = Math.floor(Math.random() * 2147483647);
    const graph = job.model.buildGraph({ operation, settings, seed, instruction, snapshot, ...inputs });
    if (job.preview && job.model.preview) {
      job.previewRatio = size.width / size.height;
      job.onPreview = (bytes, type) => showPreview(job, bytes, type);
    }
    status(operation === "background" ? "更换背景…" : "提交任务…");
    const { output, result } = await generate(job, graph);
    const folder = await storage.localFileSystem.getDataFolder();
    // Photoshop decodes this internal temporary image before placing the result.
    // Invalidate the previous record before reusing its filename. If that fails,
    // keep the old pair intact and decode this task from a separate scratch file.
    const metaFile = await diagnostic(job, async () => {
      const file = await folder.createFile("last-result.json", { overwrite: true });
      await file.write("{}");
      return file;
    });
    const fileName = metaFile ? "last-generated.png" : "pending-generated.png";
    const rawFile = await folder.createFile(fileName, { overwrite: true });
    await rawFile.write(result.buffer, { format: storage.formats.binary });
    const metadata = { modelId: job.model.id, operation, artboard: snapshot.artboard, freeMode: snapshot.freeMode, enhanceLayer: snapshot.enhanceLayer, qualityInput: snapshot.qualityInput, referenceBinding: snapshot.referenceBinding, region: snapshot.region, source: snapshot.source, styleOutput: snapshot.styleOutput, seriesLevel: snapshot.seriesLevel, seriesPrompt: job.seriesPrompt, subjectPolicy: snapshot.subjectPolicy, sourceLayerID: snapshot.sourceLayerID, sourceLayerName: snapshot.sourceLayerName, layerRead: snapshot.layerRead, instruction, placement, outpaintInfo: snapshot.outpaintInfo, reference: reference ? { name: reference.name, width: reference.width, height: reference.height, uploadedName: referenceName } : null, documentName: snapshot.documentName, documentID: snapshot.documentID, crop: snapshot.crop, documentWidth: snapshot.documentWidth, documentHeight: snapshot.documentHeight, seed, settings, promptID: job.promptID, output, size, fileName, masked: false };
    if (operation === "free") {
      metadata.outputRatio = snapshot.outputRatio;
      metadata.inputBounds = snapshot.inputBounds;
    }
    cancelled(job);
    status(operation === "fusion" ? "准备融合结果…" : "准备结果…");
    let rgba;
    try { rgba = await ps.decodeResult(rawFile, snapshot); }
    catch (error) {
      if (metaFile) await diagnostic(job, () => metaFile.write(JSON.stringify(metadata, null, 2)));
      throw error;
    }
    cancelled(job);
    if (operation === "generate") metadata.nativeTransparency = true;
    const layerMask = snapshot.editMask || snapshot.cutoutAlpha || snapshot.outpaintAlpha;
    if (layerMask && metaFile) await diagnostic(job, async () => {
      const maskFile = await folder.createFile("last-mask.png", { overwrite: true });
      await maskFile.write(encodePNG(layerMask, snapshot.width, snapshot.height, 1).buffer, { format: storage.formats.binary });
      metadata.maskFile = "last-mask.png";
    });
    metadata.masked = !!snapshot.editMask;
    if (metaFile) await diagnostic(job, () => metaFile.write(JSON.stringify(metadata, null, 2)));
    cancelled(job); job.committing = true; refresh(); status("放入新图层…");
    await ps.applyResult(snapshot, rgba, job);
    $("timing").textContent = size.width + " × " + size.height + " · " + ((Date.now() - started) / 1000).toFixed(1) + " 秒";
    completed(job, "已放入新图层。");
  } catch (error) { showError(error, job.cancelled); }
  finally { clearPreview(job); activeJob = null; refresh(); }
}
async function stopServerJob(job) {
  if (!job.client || !job.promptID || job.output) return;
  try {
    const stopped = await job.client.cancel(job.promptID);
    job.stopMessage = stopped ? "已请求停止任务。" : "已停止回填，任务可能仍在运行。";
  } catch (error) {
    job.stopMessage = "已停止回填，取消未确认。";
    console.error(error);
  }
  if (activeJob === job) status(job.stopMessage);
}
async function cancel() {
  const job = activeJob;
  if (!job || job.cancelled || job.committing) return;
  job.cancelled = true; clearPreview(job); refresh(); status("正在取消…");
  if (job.client) job.client.stopReading();
  if (!job.submitting) await stopServerJob(job);
}
function resizePrompt(reveal = false) {
  const visible = formVisible() && currentOperation !== "upscale";
  fitPrompt(visible ? document.body.clientHeight : 0, promptFont, reveal,
    $(currentOperation === "free" ? "free-host" : "operation"));
}
function fitPanel() {
  fitPreview();
  // Spectrum centers its content slot. Give every label the same measured width.
  const width = $("toggle-settings-server").clientWidth || $("toggle-edit").clientWidth;
  if (width > 16) document.body.style.setProperty("--ps7ce-heading-width", (width - 16) + "px");
  resizePrompt(document.activeElement === $("instruction"));
}
function init() {
  if (initialized) return;
  try {
    try {
      const fontSize = ps.interfaceFontSize();
      if (Number.isFinite(fontSize) && fontSize > 0) {
        promptFont = fontSize;
        document.body.style.setProperty("--ps7ce-font-size", fontSize + "px");
        document.body.style.setProperty("--ps7ce-font-size-smaller", (fontSize - 1) + "px");
      }
    } catch (_) { /* Font matching must never block panel initialization. */ }
    fitPrompt = createPromptLayout($("instruction"), $("panel-content"), $("prompt-text-height"),
      callback => typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : setTimeout(callback, 16));
    let preferred;
    try { preferred = localStorage.getItem(EDITOR_KEY); } catch (_) { /* Default editor. */ }
    editor = registry.resolve("editor", preferred);
    if (!modelPanel) modelPanel = createModelPanel(document, registry.all, resetModel);
    const fields = loadSettings(localStorage, registry.all);
    for (const [id, value] of Object.entries(fields)) $(id).value = value;
    launcher = savedLauncher(localStorage);
    try { previewEnabled = localStorage.getItem(PREVIEW_KEY) !== "off"; } catch (_) { /* Use default. */ }
    renderPreviewSetting();
    listen("sampling-preview", "error", () => {
      if (activeJob && activeJob.previewURL) clearPreview(activeJob);
    });
    listen("toggle-preview", "click", () => {
      if (activeJob || checking) return;
      previewEnabled = !previewEnabled;
      renderPreviewSetting();
      try { localStorage.setItem(PREVIEW_KEY, previewEnabled ? "on" : "off"); }
      catch (_) { status("预览设置仅本次生效。", true); }
    });
    $("plugin-version").textContent = "版本 " + version;
    listen("project-home", "click", () => openProjectLink(PROJECT_URL, "项目主页"));
    listen("project-release", "click", handleUpdate);
    let upscaleSaved = {};
    if (upscaler) {
      try { upscaleSaved = JSON.parse(localStorage.getItem(upscaler.optionsKey)) || {}; } catch (_) { /* Recover malformed quick settings. */ }
      const { scale } = upscaler, factor = Number(upscaleSaved.factor);
      $("upscale-factor").value = String(scale.valid(factor) ? factor : scale.initial);
      $("upscale-factor").setAttribute("aria-label", "放大倍数（" + scale.min + "～" + scale.max + "）");
    }
    setChoice("upscale-output", upscaleSaved.newDocument === false ? "place" : "document");
    // Older versions only persisted a source for upscale.
    let savedSource;
    try { savedSource = localStorage.getItem("ps7ce.source.v1"); } catch (_) { /* Use the fallback below. */ }
    sourcePreference = radioOptions.source.includes(savedSource) ? savedSource
      : upscaleSaved.composite === false ? "layer" : "composite";
    if (!savedSource && typeof upscaleSaved.composite === "boolean") {
      try { localStorage.setItem("ps7ce.source.v1", sourcePreference); } catch (_) { /* Session-only preference. */ }
    }
    renderEditor();
    listen("editor-model", "change", changeEditor);
    listenPanel("compositionstart", () => { composing = true; });
    listenPanel("compositionend", () => { composing = false; updateStyleAction(); resizePrompt(true); });
    listenPanel("blur", () => { composing = false; });
    listenPanel("keydown", panelKeydown);
    listen("check", "click", check);
    listen("launcher-file", "click", () => configureLauncher());
    listen("launcher-clear", "click", () => configureLauncher(true));
    listen("launch-comfy", "click", launchComfy);
    listen("server", "input", renderLauncher);
    listen("free-memory", "click", freeMemory);
    for (const id of Object.keys(groups)) listen("toggle-" + id, "click", () => toggleGroup(id));
    for (const role of ["ref", "base"]) {
      renderLayerPicker($("style-" + role), styleLayers[role]);
      listen("style-" + role, "click", () => toggleStyleLayer(role));
    }
    for (const operation of operations) listen("operation-" + operation, "click", () => selectOperation(operation));
    setChoice("style-mode", supports(editor, "create") ? "create" : "transfer");
    setChoice("free-mode", "image");
    try {
      if (localStorage.getItem(FREE_RATIO_KEY) === "canvas") imageRatio = "canvas";
    } catch (_) { /* Use the default. */ }
    listen("free-add", "click", () => { if (activeJob || checking || freeLayers.length >= editor.maxInputs) return; freeLayers.push(null); renderFreeLayers(); });
    listen("free-back", "click", () => {
      const previous = lastTool[currentGroup];
      if (available(previous)) return selectOperation(previous, expanded);
      // An editor may offer only free editing. Return to the collapsed panel.
      if (activeJob || checking) return;
      currentOperation = previous;
      expanded = false;
      updateOperation(); refresh();
    });
    setChoice("background-mode", "remove");
    listen("instruction", "input", () => {
      updateStyleAction();
      if (!composing) resizePrompt(true);
    });
    listen("instruction", "change", () => { updateStyleAction(); resizePrompt(); });
    listen("instruction", "keyup", event => {
      if (!composing && /^(Arrow|Home|End|Page)/.test(event.key)) resizePrompt(true);
    });
    listen("clear-instruction", "click", () => {
      if (activeJob || checking) return;
      $("instruction").value = "";
      updateStyleAction();
      resizePrompt();
    });
    for (const [group, values] of Object.entries(radioOptions)) for (const value of values) listen(group + "-" + value, "click", () => {
      if (activeJob || checking) return;
      const sub = Object.values(submodes).find(item => item.group === group);
      if (sub && !supports(editor, sub.modes[value])) return;
      if (group === "free-ratio") {
        if (currentOperation !== "free" || choice("free-mode") === "text") return;
        imageRatio = value;
        try { localStorage.setItem(FREE_RATIO_KEY, value); } catch (_) { /* Session only. */ }
        updateFreeRatio();
        return;
      }
      if (group === "precision") {
        if (currentOperation === "upscale" && expanded) return;
        setChoice(group, value);
        savePrecision();
        return;
      }
      if (group === "source") {
        if (!canChooseSource()) return;
        sourcePreference = value;
        try { localStorage.setItem("ps7ce.source.v1", value); } catch (_) { /* Session-only preference. */ }
        updateSource();
        return;
      }
      if (group === "series-level") {
        if (!supports(editor, "series") || $("instruction").value.trim()) return;
        try { localStorage.setItem(editor.seriesKey, value); } catch (_) { /* Keep the panel usable. */ }
      }
      setChoice(group, value); updateOperation(); refresh();
      if (group === "upscale-output") saveUpscaleOptions();
    });
    listen("upscale-factor", "change", saveUpscaleOptions);
    listen("remove", "click", () => {
      if (!formVisible()) return;
      return currentOperation === "upscale" ? startUpscale() : runEdit();
    });
    listen("cancel", "click", cancel);
    for (const id of ["server", ...modelFields.keys()]) listen(id, "change", () => {
      $("connection-state").textContent = "待检查连接";
      try {
        if (id === "server") {
          renderLauncher();
          const server = $(id).value.trim();
          if (server) localStorage.setItem(SERVER_KEY, server);
        } else {
          const model = modelFields.get(id);
          if (Object.values(model.fields).every(field => $(field).value.trim())) saveModel(localStorage, model, field => $(field).value);
        }
      } catch (_) { status("连接设置仅本次生效。", true); }
    });
    for (const name of ["server", "models", "size"]) {
      listen("toggle-settings-" + name, "click", () => {
        const content = $("settings-" + name + "-content"), button = $("toggle-settings-" + name);
        const expanded = content.classList.contains("hidden");
        if (name === "size" && !expanded && !applyBases()) return;
        if (name === "models" && !expanded) modelPanel.expand(null);
        content.classList.toggle("hidden", !expanded);
        button.setAttribute("aria-expanded", String(expanded));
        $("settings-" + name + "-arrow").textContent = expanded ? "▾" : "▸";
        fitPanel();
      });
    }
    listen("toggle-settings", "click", () => {
      const open = $("settings").classList.contains("hidden");
      if (!open && !applyBases()) {
        renderBases();
        status("已保留上次有效分辨率。", true);
      }
      $("settings").classList.toggle("hidden", !open);
      $("project-link-error").classList.add("hidden");
      if (open && !$("project-release").disabled) {
        setDownload(null);
        $("update-note").classList.add("hidden");
      }
      $("panel-content").scrollTop = 0;
      updateOperation();
      $("toggle-settings").textContent = open ? "返回" : "设置";
      $("toggle-settings").setAttribute("aria-expanded", String(open));
    });
    updateOperation(); refresh();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("resize", fitPanel);
    initialized = true;
    status("就绪");
  } catch (error) {
    console.error(error);
    status("面板初始化失败。", true, error.message);
  }
}
entrypoints.setup({ panels: { ps7ce: { show: init } } });
