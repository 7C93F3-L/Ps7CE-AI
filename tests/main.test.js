"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function panel({ models, preferences = {}, check = async () => {}, failFile, failSave, failFirstActivation = false, scriptOverride = null, saved = {}, upscaleSaved = {}, seriesLevel = null, source = null, resolution = null, waitError = null, fontSize = null, freeMemory = async () => {}, preview = null, onWait, urls = URL } = {}) {
  const dynamic = tag => {
    const names = new Set();
    return {
      tag, value: "", textContent: "", children: [], events: {}, attributes: {},
      set id(id) { this.elementID = id; elements[id] = this; }, get id() { return this.elementID; },
      get disabled() { return "disabled" in this.attributes; },
      classList: { contains: name => names.has(name), toggle(name, on) { if (on) names.add(name); else names.delete(name); } },
      setAttribute(k,v) { this.attributes[k]=v; }, removeAttribute(k) { delete this.attributes[k]; },
      addEventListener(k,v) { this.events[k]=v; }, appendChild(c) { this.children.push(c); }
    };
  };
  const elements = {}, graphs = [], writes = {}, captures = [], applied = [], qualitySources = [], freeSources = [], uploads = [];
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  for (const [, id, rest] of html.matchAll(/<[a-z-]+\b[^>]*\bid="([^"]+)"([^>]*)>/g)) {
    const names = new Set((rest.match(/class="([^"]*)"/) || [," "])[1].split(/\s+/));
    const attributes = {}, listeners = {};
    elements[id] = {
      value: (rest.match(/value="([^"]*)"/) || [,""])[1], textContent: "", attributes, listeners,
      get checked() { return Object.prototype.hasOwnProperty.call(attributes, "checked"); },
      get disabled() { return Object.prototype.hasOwnProperty.call(attributes, "disabled"); },
      classList: { contains: n => names.has(n), add: n => names.add(n), toggle(n, force) { const next = force === undefined ? !names.has(n) : force; if (next) names.add(n); else names.delete(n); return next; } },
      setAttribute: (name, value) => {
        if (failFirstActivation && id === "operation-remove" && name === "aria-pressed") { failFirstActivation = false; throw new Error("simulated native initialization failure"); }
        attributes[name] = value;
      }, removeAttribute: name => { delete attributes[name]; },
      set innerHTML(v) { this.children = []; },
      children: [], appendChild(c) { this.children.push(c); },
      events: {}, addEventListener(name, fn) { this.events[name] = fn; listeners[name] = (listeners[name] || 0) + 1; }
    };
  }
  elements["sampling-preview"].style = {};
  const nav = elements.operation;
  nav.children = [...html.matchAll(/<div id="(group-[a-z]+)" class="tool-group">/g)].map(match => elements[match[1]]);
  nav.appendChild = child => {
    const index = nav.children.indexOf(child);
    if (index >= 0) nav.children.splice(index, 1);
    nav.children.push(child);
  };
  function choose(group, value) { elements[group + "-" + value].events.click(); }
  const stored = { "ps7ce.resolution.v1": JSON.stringify(resolution), "ps7ce.source.v1": source, "ps7ce.seriesLevel.v1": seriesLevel, "ps7ce.settings.v1": JSON.stringify(saved), "ps7ce.upscale.v1": JSON.stringify(upscaleSaved) };
  stored["ps7ce.samplingPreview.v1"] = preview;
  Object.assign(stored, preferences);
  const binding = { documentID: 7, layerID: 12, name: "Design", documentName: "Target" };
  const snapshot = { width: 2, height: 2, mask: new Uint8Array([0,255,128,0]), rgb: new Uint8Array(12), crop: { left: 1, top: 3, right: 3, bottom: 5 }, reference: { name: "Design", width: 1, height: 1, png: new Uint8Array(3) }, referenceBinding: binding, region: { left: 0, top: .1, right: 1, bottom: .9 } };
  const ps = {
    bindFreeLayer: () => binding,
    captureFreeLayers: async bindings => ps.captureFree("layer"),
    interfaceFontSize: () => fontSize,
    captureBackground: async source => ({ ...snapshot, reference: null, operation: "background", source, sourceLayerID: source === "layer" ? 12 : null, foregroundRGB: new Uint8Array(12).fill(70), contextAlpha: new Uint8Array([0,255,255,0]) }),
    captureFree: async source => { freeSources.push(source); return { ...snapshot, reference: null, operation: "free", source, freeMode: source === "text" ? "text" : "image", contextAlpha: new Uint8Array(4).fill(255), foregroundRGB: new Uint8Array(12) }; },
    captureReference: async (...args) => { captures.push(args); return snapshot; },
    captureQuality: async source => { qualitySources.push(source); return { ...snapshot, operation: "enhance", reference: null, enhanceLayer: source === "layer", contextAlpha: new Uint8Array(4).fill(255), foregroundRGB: new Uint8Array(12), sourceLayerID: 12 }; },
    capturePlacedLayer: async () => { throw new Error("must not use placed capture"); },
    decodeResult: async (_, snapshot) => { if (snapshot.operation === "cutout") snapshot.cutoutAlpha = new Uint8Array([0,255,128,0]); return new Uint8Array(16); }, applyResult: async value => applied.push(value)
  };
  class Client {
    async freeMemory() { await freeMemory(); }
    async check(model, settings, series) { await check(settings, series, model); }
    async upload(bytes, label) { uploads.push({ bytes, label }); return label + ".png"; }
    async submit(graph, job) { writes.submittedSize = elements.timing.textContent; writes.preview = !!job.onPreview; graphs.push(graph); job.promptID = "job"; }
    async wait(job) { if (onWait) await onWait(job); if (waitError) throw waitError; if (job.seriesLevel) job.seriesPrompt = "模拟读图描述"; return { filename: "result.png" }; }
    stopReading() {}
    async cancel() { return true; }
    async download() { return new Uint8Array(3); }
  }
  const folder = { getEntry: async () => { throw new Error("empty"); }, createFile: async name => ({ write: async value => { if (name === failFile) throw Error("disk full"); writes[name] = value; } }) };
  let show;
  const uxp = { shell: {}, entrypoints: { setup: value => { show = value.panels.ps7ce.show; } }, storage: { formats: { binary: "binary" }, localFileSystem: { getDataFolder: async () => folder, createSessionToken: () => "session-token" } } };
  const errors = [], styles = {}, panelEvents = {};
  const body = { addEventListener: (type, fn) => { panelEvents[type] = fn; }, style: { setProperty: (key, value) => { styles[key] = value; } } };
  const frames = [];
  const flushLayout = () => {
    for (let i = 0; i < 6 && frames.length; i++) frames.splice(0).forEach(fn => fn());
    assert.equal(frames.length, 0, "layout should settle");
  };
  vm.runInNewContext(scriptOverride || fs.readFileSync(path.resolve(__dirname, "../plugin/main.js"), "utf8"), {
    URL: urls, Blob, fetch: (...args) => uxp.fetch(...args),
    window: { addEventListener: body.addEventListener }, requestAnimationFrame: fn => frames.push(fn),
    require: name => models && name === "./src/models/registry" ? { ...require("../plugin/src/models/registry"), registry: models } : name === "uxp" ? uxp : name === "./src/photoshop" ? ps : name === "./src/comfy" ? { ComfyClient: Client } : require("../plugin/" + name.slice(2)),
    document: { body, createElement: dynamic, getElementById: id => { assert.ok(elements[id], "missing element " + id); return elements[id]; } },
    localStorage: { getItem: key => stored[key] || null, setItem: (key, value) => { if (failSave) throw Error("storage full"); stored[key] = value; }, removeItem: key => { delete stored[key]; } }, console: { ...console, error: error => errors.push(error.message) }
  });
  show();
  return { Client, uxp, elements, graphs, writes, captures, applied, binding, qualitySources, freeSources, choose, show, errors, ps, snapshot, uploads, stored, styles, panelEvents, body, flushLayout };
}

function published(version) {
  const name = "Ps7CE-AI-" + version + "-Windows.zip";
  const url = "https://github.com/7C93F3-L/Ps7CE-AI/releases/download/v" + version + "/" + name;
  return { tag_name: "v" + version, assets: [{ name, state: "uploaded", browser_download_url: url }] };
}

test("settings check on demand and require a separate click for the Windows ZIP", async () => {
  const { elements: e, uxp } = panel(), urls = [];
  const button = e["project-release"], release = published("10.0.1");
  const permissions = require("../plugin/manifest.json").requiredPermissions.launchProcess;
  assert.ok(permissions.schemes.includes("https") && permissions.extensions.includes(".cmd"));
  uxp.shell.openExternal = async url => { urls.push(url); return ""; };
  const requests = [];
  uxp.fetch = async url => { requests.push(url); return { ok: true, json: async () => release }; };
  e["toggle-settings"].events.click();
  assert.deepEqual(urls, []);
  assert.deepEqual(requests, []);
  await e["project-home"].events.click();
  const checking = button.events.click();
  assert.ok(button.disabled);
  await button.events.click();
  await checking;
  assert.deepEqual(urls, ["https://github.com/7C93F3-L/Ps7CE-AI"]);
  assert.equal(button.textContent, "点击下载");
  assert.match(e["update-note"].textContent, /10\.0\.1/);
  await button.events.click();
  assert.deepEqual(requests, ["https://api.github.com/repos/7C93F3-L/Ps7CE-AI/releases/latest"]);
  assert.equal(urls[1], release.assets[0].browser_download_url);
  assert.ok(e["project-link-error"].classList.contains("hidden"));
  e["toggle-settings"].events.click();
  e["toggle-settings"].events.click();
  assert.equal(button.textContent, "检查更新");
  assert.ok(e["update-note"].classList.contains("hidden"));
});

test("checks are retryable after errors, current version and unavailable installers", async () => {
  const { elements: e, uxp } = panel(), button = e["project-release"];
  e["toggle-settings"].events.click();
  const bad = published("10.2.0");
  bad.assets[0].browser_download_url = "https://example.org/other.zip";
  for (const [release, message] of [
    [null, /检查失败/], [{ tag_name: "v1.0.0-rc" }, /检查失败/],
    [published(require("../plugin/manifest.json").version), /已是最新版/],
    [published("0.0.1"), /已是最新版/], [bad, /暂无安装包/]
  ]) {
    uxp.fetch = async () => ({ ok: !!release, status: 403, json: async () => release });
    await button.events.click();
    assert.equal(button.disabled, false);
    assert.equal(button.textContent, "检查更新");
    assert.match(e["update-note"].textContent, message);
  }
});

test("update check compares numeric components and times out even while reading the body", async () => {
  const { checkUpdate } = require("../plugin/src/update");
  const result = await checkUpdate("0.6.9", async () => ({ ok: true, json: async () => published("0.6.10") }));
  assert.equal(result.version, "0.6.10");
  await assert.rejects(checkUpdate("0.6.2", async () => ({ ok: true, json: () => new Promise(() => {}) }), 10), /超时/);
});

test("a blocked project link shows local feedback without replacing task status", async () => {
  const { elements: e, uxp } = panel(), hint = e["project-link-error"];
  e["toggle-settings"].events.click();
  const previous = e.status.textContent;
  uxp.shell.openExternal = async () => "denied";
  await e["project-home"].events.click();
  assert.ok(!hint.classList.contains("hidden"));
  assert.match(hint.textContent, /项目主页/);
  uxp.fetch = async () => ({ ok: true, json: async () => published("10.0.1") });
  await e["project-release"].events.click();
  uxp.shell.openExternal = async () => { throw Error("no browser"); };
  await e["project-release"].events.click();
  assert.ok(!hint.classList.contains("hidden"));
  assert.match(hint.textContent, /下载链接/);
  assert.equal(e.status.textContent, previous);
  uxp.shell.openExternal = async () => "";
  await e["project-release"].events.click();
  assert.ok(hint.classList.contains("hidden"));
});

test("free ratio follows the image preference across models and locks to canvas only for text", async () => {
  const p = panel(), e = p.elements, row = e["free-ratio-section"];
  const original = e["free-ratio-original"], canvas = e["free-ratio-canvas"];
  assert.ok(row.classList.contains("hidden"));
  e["operation-free"].events.click();
  assert.ok(!row.classList.contains("hidden") && !original.disabled && !canvas.disabled);
  assert.equal(original.attributes["aria-pressed"], "true");
  p.choose("free-mode", "text");
  assert.ok(canvas.disabled && original.disabled && row.classList.contains("unavailable"));
  assert.equal(canvas.attributes["aria-pressed"], "true");
  p.choose("free-ratio","original");
  assert.equal(canvas.attributes["aria-pressed"], "true");
  p.choose("free-mode","image");
  assert.equal(original.attributes["aria-pressed"], "true");
  p.choose("free-ratio","canvas");
  chooseEditor(p, 1);
  assert.equal(canvas.attributes["aria-pressed"], "true");
  assert.ok(!canvas.disabled && !original.disabled);
  e["free-layer-list"].children[0].children[1].events.click();
  p.ps.captureFreeLayers = async (bindings, fullCanvas, ratio) => {
    assert.ok(canvas.disabled && original.disabled);
    return { ...await p.ps.captureFree("layer"), fullCanvas, outputRatio: ratio };
  };
  e.instruction.value = "edit";
  await e.remove.events.click();
  assert.equal(JSON.parse(p.writes["last-result.json"]).outputRatio, "canvas");
  p.choose("free-mode","text");
  chooseEditor(p, 0);
  assert.ok(original.disabled && canvas.disabled);
  e["free-back"].events.click();
  assert.ok(row.classList.contains("hidden"));
  const next = panel({preferences: p.stored});
  next.elements["operation-free"].events.click();
  assert.equal(next.elements["free-ratio-canvas"].attributes["aria-pressed"], "true");
});

test("free mode routes text and layer edits without task presets or asset postprocessing", async () => {
  const { elements, graphs, writes, applied, freeSources, choose } = panel();
  elements["operation-free"].events.click();
  assert.equal(elements["free-section"].classList.contains("hidden"), false);
  assert.equal(elements["source-section"].classList.contains("hidden"), true);
  await elements.remove.events.click();
  assert.equal(graphs.length, 0);
  assert.match(elements.status.textContent, /底图/);
  elements["free-layer-list"].children[0].children[1].events.click();
  choose("source", "layer");
  elements.instruction.value = "  将背景改成夜晚\n保留人物  ";
  await elements.remove.events.click();
  assert.deepEqual(freeSources, ["layer"]);
  assert.equal(graphs[0]["6"].inputs.prompt, elements.instruction.value);
  assert.equal(graphs[0]["4"].inputs.image, "original.png");
  assert.equal(graphs[0]["5"], undefined);
  assert.equal(applied[0].operation, "free");
  assert.equal(JSON.parse(writes["last-result.json"]).freeMode, "image");
  choose("free-mode", "text");
  assert.equal(elements["source-section"].classList.contains("hidden"), true);
  elements.instruction.value = "一幅山水画";
  await elements.remove.events.click();
  assert.deepEqual(freeSources, ["layer", "text"]);
  assert.equal(graphs[1]["6"].inputs.prompt, "一幅山水画");
  assert.equal(graphs[1]["4"], undefined);
  assert.equal(JSON.parse(writes["last-result.json"]).freeMode, "text");
  elements["operation-edit"].events.click();
  elements["operation-free"].events.click();
  assert.equal(elements.instruction.value, "一幅山水画");
});

test("direct function buttons preserve reference routing and pass the common source into quality capture", async () => {
  const { elements, graphs, writes, captures, applied, binding, qualitySources, choose } = panel();
  choose("source", "layer");
  elements["operation-reference"].events.click();
  assert.ok(elements["source-layer"].disabled);
  elements.instruction.value = "将上衣和下装换成参考款式，保留人物姿势";
  await elements.remove.events.click();
  assert.deepEqual(captures[0], []); assert.equal(graphs.length, 1);
  assert.equal(graphs[0]["4"].inputs.image, "original.png");
  assert.equal(graphs[0]["5"].inputs.image, "reference.png");
  assert.equal(graphs[0]["11"].inputs.image, "selection.png");
  assert.deepEqual(graphs[0]["8"].inputs.latent_image, ["13", 0]);
  assert.match(graphs[0]["6"].inputs.prompt, /将上衣和下装换成参考款式/);
  assert.equal(applied[0].subjectPolicy, undefined);
  elements["operation-enhance"].events.click();
  assert.equal(elements.instruction.value, "");
  elements.instruction.value = ""; // Optional enhancement request can be cleared explicitly.
  await elements.remove.events.click();
  assert.equal(graphs.length, 2); assert.equal(graphs[1]["5"], undefined);
  assert.match(graphs[1]["6"].inputs.prompt, /超清修复/);
  assert.deepEqual(qualitySources, ["layer"]); assert.equal(applied[1].enhanceLayer, true);
  assert.equal(JSON.parse(writes["last-result.json"]).qualityInput.contentWidth, 512);
});

test("each operation and nested mode keeps a separate draft and clear only affects the current draft", () => {
  const { elements: e, choose } = panel();
  const modes = [["edit"], ["remove"], ["fusion"], ["reference"], ["outpaint"], ["enhance"], ["generate"],
    ["style","style-mode","create"], ["style","style-mode","transfer"], ["free","free-mode","image"],
    ["free","free-mode","text"], ["cutout","background-mode","remove"], ["cutout","background-mode","replace"]];
  function open([op, group, value]) {
    e["operation-" + op].events.click();
    if (group) choose(group, value);
  }
  for (const mode of modes) {
    open(mode); assert.equal(e.instruction.value, "");
    e.instruction.value = "  " + mode.join("/") + "  ";
  }
  for (const mode of modes) {
    open(mode);
    assert.equal(e.instruction.value, "  " + mode.join("/") + "  ");
    e["clear-instruction"].events.click();
  }
  for (const mode of modes) { open(mode); assert.equal(e.instruction.value, ""); }
});
test("precision and source stay together above the tools in the shared scroll area", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  const pinned = html.slice(html.indexOf('id="pinned-options"'), html.indexOf('<nav id="operation"'));
  assert.match(pinned, /id="precision-section"[\s\S]*id="source-section"[\s\S]*<\/section>/);
  assert.doesNotMatch(pinned, /aria-expanded|id="toggle-/);
  const {elements:e} = panel();
  for (const id of ["toggle-edit", "toggle-create", "toggle-create", "operation-free", "free-back"]) {
    e[id].events.click();
    assert.ok(!e["pinned-options"].classList.contains("hidden"));
    assert.equal(e["source-section"].classList.contains("hidden"), id === "operation-free");
  }
  e["toggle-settings"].events.click();
  assert.ok(e["pinned-options"].classList.contains("hidden"));
  e["toggle-settings"].events.click();
  assert.ok(!e["pinned-options"].classList.contains("hidden"));
});

test("the pinned source is shared across supported tools, survives fixed sources and returns after free mode", () => {
  const { elements: e, choose, stored } = panel();
  choose("source", "layer");
  for (const op of ["generate", "style", "reference", "fusion"]) {
    e["operation-"+op].events.click();
    assert.ok(!e["source-section"].classList.contains("hidden"));
    assert.ok(e["source-layer"].disabled && e["source-composite"].disabled);
    assert.equal(e["source-layer"].attributes["aria-pressed"], String(op === "style"));
    choose("source","composite");
    assert.equal(stored["ps7ce.source.v1"], "layer");
  }
  for (const op of ["upscale","remove","edit","outpaint","cutout","enhance"]) {
    e["operation-"+op].events.click();
    assert.ok(!e["source-layer"].disabled);
    assert.equal(e["source-layer"].attributes["aria-pressed"], "true");
  }
  e["operation-free"].events.click();
  assert.ok(e["source-section"].classList.contains("hidden"));
  e["free-back"].events.click();
  assert.ok(!e["source-section"].classList.contains("hidden"));
  assert.equal(e["source-layer"].attributes["aria-pressed"], "true");
});

test("an active connection check locks every function and choice, and settings navigation returns to the form", async () => {
  let release; const waiting = new Promise(resolve => { release = resolve; });
  const { elements } = panel({ check: () => waiting });
  elements["toggle-edit"].events.click();
  const checking = elements.check.events.click();
  assert.equal(elements["operation-edit"].disabled, true);
  assert.equal(elements["source-layer"].disabled, true);
  assert.equal(elements["toggle-create"].disabled, true);
  assert.equal(elements["style-mode-create"].disabled, true);
  assert.equal(elements["precision-high"].disabled, true);
  elements["operation-edit"].events.click();
  assert.equal(elements["operation-remove"].attributes["aria-pressed"], "true");
  release(); await checking;
  assert.equal(elements["operation-edit"].disabled, false);
  elements["toggle-settings"].events.click();
  assert.equal(elements.settings.classList.contains("hidden"), false);
  assert.equal(elements["work-area"].classList.contains("hidden"), true);
  elements["toggle-settings"].events.click();
  assert.equal(elements.settings.classList.contains("hidden"), true);
  assert.equal(elements["work-area"].classList.contains("hidden"), false);
});

test("native mode buttons migrate old size settings and leave action buttons bound", async () => {
  const { elements, errors } = panel({ saved: { maxSide: 768 } });
  assert.deepEqual(errors, []);
  assert.equal(elements["precision-balanced"].classList.contains("active"), true);
  assert.equal(elements["source-composite"].classList.contains("active"), true);
  assert.equal(elements["subject-policy-harmonize"], undefined);
  assert.equal(elements["style-mode-create"].classList.contains("active"), true);
  await elements.check.events.click();
  assert.equal(elements["connection-state"].textContent, "已连接");
  elements["toggle-settings"].events.click();
  assert.equal(elements.settings.classList.contains("hidden"), false);
});

test("initialization failure is visible and reopening retries without duplicate event handlers", () => {
  const { elements, errors, show } = panel({ failFirstActivation: true });
  assert.equal(errors.length, 1); assert.match(elements.status.textContent, /面板初始化失败/);
  show();
  assert.equal(elements["operation-remove"].attributes["aria-pressed"], "true");
  assert.equal(elements.status.textContent, "就绪");
  assert.equal(elements["toggle-settings"].listeners.click, 1);
  assert.equal(elements["operation-edit"].listeners.click, 1);
  elements["operation-edit"].events.click();
  assert.equal(elements["operation-edit"].attributes["aria-pressed"], "true");
  elements["toggle-settings"].events.click();
  assert.equal(elements.settings.classList.contains("hidden"), false);
});

test("missing selection is reported before network requests and leaves the editor scroll position unchanged", async () => {
  let connections = 0;
  const { elements, graphs, ps } = panel({ check: async () => { connections++; } });
  ps.capture = async () => { throw new Error("请先在画布上创建选区，再执行此功能。"); };
  elements["toggle-edit"].events.click();
  elements["panel-content"].scrollTop = 20; elements["panel-content"].scrollHeight = 900;
  await elements.remove.events.click();
  assert.equal(connections,0); assert.equal(graphs.length,0);
  assert.match(elements.status.textContent,/创建选区/); assert.equal(elements.status.className,"error");
  assert.equal(elements["panel-content"].scrollTop,20);
});

test("clear button empties the current prompt and stays disabled during work", async () => {
  let release; const waiting = new Promise(resolve=>{ release=resolve; });
  const { elements } = panel({ check: () => waiting });
  elements.instruction.value = "文字"; elements["clear-instruction"].events.click();
  assert.equal(elements.instruction.value,"");
  elements["operation-free"].events.click(); assert.equal(elements.instruction.value,"");
  elements.instruction.value = "保留";
  const checking = elements.check.events.click();
  assert.equal(elements["clear-instruction"].disabled,true);
  elements["clear-instruction"].events.click(); assert.equal(elements.instruction.value,"保留");
  release(); await checking; assert.equal(elements["clear-instruction"].disabled,false);
});

test("background editing sends the selected source and description through exactly one image-edit job", async () => {
  for (const source of ["layer","composite"]) {
    const { elements, graphs, applied, choose, writes } = panel();
    elements["operation-cutout"].events.click();
    choose("background-mode","replace");
    assert.equal(elements.source.classList.contains("hidden"),false);
    choose("source",source);
    await elements.remove.events.click(); assert.equal(graphs.length,0);
    elements.instruction.value = "a warm studio";
    await elements.remove.events.click();
    assert.equal(graphs.length,1); assert.equal(graphs[0]["4"].inputs.image,"original.png");
    assert.equal(graphs[0]["10"].inputs.filename_prefix,"Ps7CE/background");
    assert.equal(applied.length,1); assert.equal(applied[0].operation,"background");
    assert.equal(applied[0].source,source); assert.equal(applied[0].cutoutAlpha,undefined);
    assert.equal(JSON.parse(writes["last-result.json"]).extractionPromptID,undefined);
  }
});
test("saved device endpoint and model subdirectories reach the submitted workflow and metadata", async () => {
  const saved={server:"http://render.example.test:9123",unet:"自定义/主模型.safetensors",clip:"编码器/clip.safetensors",vae:"解码器/vae.safetensors"};
  const {elements,graphs,writes}=panel({saved});
  for(const key of ["server","unet","clip","vae"]) assert.equal(elements[key].value,saved[key]);
  elements["operation-free"].events.click();elements["free-layer-list"].children[0].children[1].events.click();elements.instruction.value="修改描述";
  await elements.remove.events.click();assert.equal(graphs.length,1);
  assert.equal(graphs[0]["1"].inputs.unet_name,saved.unet);
  assert.equal(graphs[0]["2"].inputs.clip_name,saved.clip);
  assert.equal(graphs[0]["3"].inputs.vae_name,saved.vae);
  assert.equal(JSON.parse(writes["last-result.json"]).settings.server,saved.server);
});


test("every primary operation uses model-sized input while final placement retains the original small target", async()=>{
  const modes=["remove","edit","reference","fusion","outpaint","cutout","background","enhance","generate","free-image","free-text"];
  for(const mode of modes){
    const p=panel(),{ps,snapshot,elements,choose,graphs,writes,applied,uploads}=p;
    const scene={...snapshot,reference:null,source:"composite",contextAlpha:new Uint8Array(4).fill(255),foregroundRGB:new Uint8Array(12)};
    ps.capture=async()=>({...scene});
    ps.captureGeneration=async()=>({...scene});
    ps.capturePlacedLayer=async()=>({...scene,subjectPolicy:"harmonize",placement:{left:0.1,top:0.1,right:0.9,bottom:0.9},reference:snapshot.reference});
    ps.decodeResult=async(_,target)=>{if(target.operation==="generate"){target.generatedRGB=new Uint8Array(12);target.generatedAlpha=new Uint8Array([0,255,255,0]);}return new Uint8Array(16);};
    const operation=mode.startsWith("free-")?"free":mode==="background"?"cutout":mode;
    elements["operation-"+operation].events.click();
    if(mode==="background")choose("background-mode","replace");
    if(mode==="free-image")elements["free-layer-list"].children[0].children[1].events.click();
    if(mode==="free-text")choose("free-mode","text");
    elements.instruction.value="测试物体";
    await elements.remove.events.click();
    assert.equal(applied.length,1,mode+": "+p.errors.join(";"));
    const meta=JSON.parse(writes["last-result.json"]);
    assert.equal(Math.max(meta.size.width,meta.size.height),512,mode);
    assert.equal(applied[0].width,2,mode);assert.equal(applied[0].height,2,mode);
    assert.equal(applied[0].crop.left,1,mode);assert.equal(applied[0].crop.top,3,mode);
    const mainImage=uploads.find(u=>["original","marked","canvas"].includes(u.label));
    if(mainImage){const view=new DataView(mainImage.bytes.buffer,mainImage.bytes.byteOffset,mainImage.bytes.byteLength);assert.equal(view.getUint32(16),512,mode);assert.equal(view.getUint32(20),512,mode);}
    if(mode==="generate"||mode==="free-text")assert.equal(graphs[0]["11"].inputs.width,512,mode);
    if(mode==="generate"){
      assert.equal(meta.nativeTransparency,true,mode);
      assert.equal(meta.maskFile,undefined,mode);
      assert.equal(writes["last-mask.png"],undefined,mode);
    }
    if (mode==="generate") {
      assert.equal(graphs.length,1);
      assert.equal(uploads.length,0);
    }
  }
});


test("local edit submits the actual selection to the model while retaining the captured final soft mask",async()=>{
  const p=panel(),{ps,snapshot,elements,uploads,graphs,applied}=p;
  ps.capture=async(source)=>({...snapshot,source,reference:null});
  elements["operation-edit"].events.click();elements.instruction.value="添加一辆车";
  await elements.remove.events.click();
  assert.equal(p.errors.length,0);assert.equal(graphs.length,1);assert.equal(applied.length,1);
  assert.equal(uploads.filter(u=>u.label==="selection").length,1);
  assert.equal(uploads.filter(u=>u.label==="original").length,1);
  assert.equal(graphs[0]["5"],undefined);assert.equal(graphs[0]["11"].inputs.image,"selection.png");
  assert.equal(graphs[0]["6"].inputs["images.image_2"],undefined);
  assert.deepEqual(graphs[0]["8"].inputs.latent_image,["13",0]);
  assert.deepEqual([...applied[0].mask],[0,255,128,0]);
  assert.equal(applied[0].crop.left,1);assert.equal(applied[0].crop.top,3);
});


test("fusion has no mode selector and submits only the scene and material in one job",async()=>{
  for(const precision of ["fast","balanced","high"]){
    const p=panel({saved:{subjectPolicy:"perspective"},resolution:{mode:precision}}),{elements,ps,snapshot,graphs,uploads,applied}=p,calls=[];
    ps.capturePlacedLayer=async(...args)=>{calls.push(args);return {...snapshot,source:"placed-layer",sourceLayerID:12,subjectPolicy:"harmonize",placement:{left:.2,top:.2,right:.8,bottom:.8}};};
    assert.equal(elements["subject-policy"],undefined);assert.equal(elements["reference-section"],undefined);
    elements["operation-fusion"].events.click();elements.instruction.value="保持标识";
    await elements.remove.events.click();
    assert.equal(p.errors.length,0,p.errors.join(";"));assert.deepEqual(calls,[["fusion"]]);
    assert.equal(graphs.length,1);assert.equal(applied.length,1);
    assert.equal(graphs[0]["11"],undefined);assert.deepEqual(graphs[0]["8"].inputs.latent_image,["6",2]);
    assert.deepEqual(uploads.map(u=>u.label),["original","reference"]);
    assert.equal(applied[0].subjectPolicy,"harmonize");assert.equal(applied[0].width,2);assert.equal(applied[0].height,2);
    assert.deepEqual([...applied[0].mask],[0,255,128,0]);
  }
});

test("H3 outpaint keeps the PS mask and sends only the cropped picture to conditioning", async () => {
  const p = panel(), e = p.elements;
  chooseEditor(p, 1);
  const mask = new Uint8Array([0, 255, 0, 255]);
  p.ps.capture = async (source, operation, fullCanvas) => {
    assert.equal(operation, "outpaint");
    assert.equal(fullCanvas, true);
    return { ...p.snapshot, source, fullCanvas, reference: null, mask,
      contextAlpha: new Uint8Array([255, 0, 255, 0]), outpaintInfo: { automatic: true } };
  };
  e["operation-outpaint"].events.click();
  e.instruction.value = "接续灯带";
  await e.remove.events.click();
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.uploads.map(u => u.label), ["original", "selection"]);
  const g = p.graphs[0], cond = g["32"].inputs;
  assert.match(cond.prompt, /向右扩展/);
  assert.match(cond.prompt, /接续灯带$/);
  assert.equal(cond["images.image_2"], undefined);
  assert.equal(g[cond["images.image_1"][0]].class_type, "ImageCrop");
  assert.equal(g[g["38"].inputs.latent_image[0]].class_type, "SetLatentNoiseMask");
  assert.deepEqual(p.applied[0].mask, mask);
  assert.equal(JSON.parse(p.writes["last-result.json"]).outpaintInfo.content.right, 1);
});

test("H3 fusion requests separate aligned inputs and records both uploads in the same job", async () => {
  const p = panel(), e = p.elements;
  chooseEditor(p, 1);
  p.ps.capturePlacedLayer = async (operation, options) => {
    assert.equal(operation, "fusion");
    assert.equal(options.fullCanvas, true);
    assert.equal(options.separateFusion, true);
    return { ...p.snapshot, source: "placed-layer", fullCanvas: true,
      reference: { name: "Design", width: 2, height: 2, rgb: new Uint8Array(12).fill(255) } };
  };
  e["operation-fusion"].events.click();
  await e.remove.events.click();
  assert.deepEqual(p.errors, []);
  assert.equal(p.graphs.length, 1);
  assert.deepEqual(p.uploads.map(u => u.label), ["original", "reference"]);
  assert.equal(p.graphs[0]["45"].inputs.image, "original.png");
  assert.equal(p.graphs[0]["46"].inputs.image, "reference.png");
  assert.match(p.graphs[0]["32"].inputs.prompt, /仅依据图一已有的光源为产品重新打光/);
  assert.equal(JSON.parse(p.writes["last-result.json"]).reference.uploadedName, "reference.png");
});

test("upscale defaults to two times and new document, uploads native pixels and bypasses Qwen inference",async()=>{
 for(const mode of["document","place"]){
  const p=panel(),calls=[];p.ps.captureUpscale=async(source,factor)=>{calls.push([source,factor]);return {width:180,height:161,rgba:new Uint8Array(180*161*4).fill(255),target:{width:360,height:322},factor,crop:{left:5,top:7,right:185,bottom:168},sourceLayerID:12,documentName:"small.webp"};};
  p.ps.applyUpscale=async(file,snapshot,job,output,token)=>{calls.push([output,token,snapshot.width,snapshot.target.width]);};
  assert.equal(p.elements["upscale-factor"].value,"2");assert.equal(p.elements["upscale-output-document"].attributes["aria-pressed"],"true");
  assert.equal(p.elements["prompt-section"].classList.contains("hidden"),false);
  if(mode==="place")p.choose("upscale-output", "place");
  p.elements["operation-upscale"].events.click();
  assert.equal(p.graphs.length,0);
  await p.elements.remove.events.click();
  assert.equal(p.errors.length,0,p.errors.join(";"));assert.equal(p.graphs.length,1);assert.equal(p.applied.length,0);
  assert.equal(p.graphs[0]["54"].inputs.steps,1);assert.equal(p.graphs[0]["57"].inputs["resize_type.multiplier"],2);
  assert.equal(p.writes.preview, false);
  assert.equal(p.elements.status.textContent, mode === "document" ? "已在新页面打开。" : "智能对象已放回原位。");
  assert.equal(p.uploads.length,1);const upload=p.uploads[0],view=new DataView(upload.bytes.buffer,upload.bytes.byteOffset,upload.bytes.byteLength);
  assert.equal(view.getUint32(16),180);assert.equal(view.getUint32(20),161);
  assert.deepEqual(calls,[["composite",2],[mode,mode==="place"?"session-token":null,180,360]]);
  const meta=JSON.parse(p.writes["last-result.json"]);assert.equal(meta.factor,2);assert.equal(meta.outputMode,mode);assert.equal(meta.operation,"upscale");assert.equal(meta.size.width,360);
 }
});

test("upscale generation failures have a concise retry message without changing source documents",async()=>{
 const p=panel({waitError:new Error("生成失败：CUDA out of memory")});let writes=0;
 p.ps.captureUpscale=async()=>({width:2,height:2,rgba:new Uint8Array(16),target:{width:4,height:4},factor:2});p.ps.applyUpscale=async()=>{writes++;};
 p.elements["operation-upscale"].events.click();
  assert.equal(p.graphs.length,0);
  await p.elements.remove.events.click();
 assert.equal(writes,0);assert.equal(p.elements.status.textContent,"放大失败，请降低倍数。");
 assert.equal(p.elements.remove.disabled,false);assert.equal(p.elements["upscale-factor"].disabled,false);
});

test("upscale uses the pinned source and preserves the free editor draft", async () => {
  const p = panel({ upscaleSaved: { factor: 1.5, newDocument: false, composite: true } });
  p.choose("source", "layer"); p.elements["operation-free"].events.click();
  p.elements.instruction.value = "保留这段描述";
  let source;
  p.ps.captureUpscale = async (value, factor) => { source = value; return { width: 2, height: 2, rgba: new Uint8Array(16), target: { width: 2, height: 2 }, factor }; };
  p.ps.applyUpscale = async () => {};
  p.elements["operation-upscale"].events.click();
  assert.equal(p.graphs.length,0);
  await p.elements.remove.events.click();
  assert.equal(source, "layer"); assert.equal(p.elements["upscale-factor"].value, "1.5");
  assert.equal(p.elements["operation-upscale"].attributes["aria-pressed"], "true");
  assert.equal(p.elements["work-area"].classList.contains("hidden"),true);
  assert.equal(p.elements["upscale-section"].classList.contains("hidden"),false);
  assert.equal(p.elements["source-layer"].attributes["aria-pressed"], "true");
  assert.equal(p.elements.instruction.value, "");
  p.elements["operation-free"].events.click();
  assert.equal(p.elements.instruction.value, "保留这段描述");
  assert.equal(p.elements["prompt-section"].classList.contains("hidden"), false);
  assert.deepEqual(JSON.parse(p.stored["ps7ce.upscale.v1"]), { factor: 1.5, newDocument: false });
  assert.equal(JSON.parse(p.writes["last-result.json"]).outputMode, "place");
});

test("precision starts balanced, ignores obsolete longest-edge preferences and persists independent adjustments", () => {
  for (const maxSide of [512, 768, 1024, 1536]) {
    const p = panel({ saved: { maxSide } });
    assert.equal(p.elements["precision-balanced"].attributes["aria-pressed"], "true");
    assert.equal(p.elements["base-balanced"].value, "1536");
  }
  const p = panel(), e = p.elements;
  p.choose("precision", "high");
  e["toggle-settings"].events.click();
  assert.ok(e["pinned-options"].classList.contains("hidden"));
  e["toggle-settings-size"].events.click();
  e["base-fast"].value = "768";
  e["base-balanced"].value = "1280";
  e["base-high"].value = "1792";
  e["base-high"].events.change();
  const resolution = JSON.parse(p.stored["ps7ce.resolution.v1"]);
  assert.deepEqual(resolution, {mode:"high", bases:{fast:768,balanced:1280,high:1792}});
  const again = panel({resolution});
  assert.equal(again.elements["precision-high"].attributes["aria-pressed"],"true");
  assert.equal(again.elements["base-balanced"].value,"1280");
  for (const val of ["", "511", "513", "9000", "1024.5", "1792"]) {
    e["base-balanced"].value = val; e["base-balanced"].events.change();
    assert.ok(e["precision-note"].classList.contains("error"));
    assert.deepEqual(JSON.parse(p.stored["ps7ce.resolution.v1"]), resolution);
  }
  e["toggle-settings"].events.click();
  assert.equal(e["base-balanced"].value,"1280");
  assert.match(e.status.textContent,/上次有效/);
  e["toggle-settings"].events.click();
  e["reset-precision"].events.click();
  assert.deepEqual(JSON.parse(p.stored["ps7ce.resolution.v1"]), {mode:"high",bases:{fast:1024,balanced:1536,high:2048}});
  assert.equal(panel({resolution:{mode:"bad",bases:{}}}).elements["base-fast"].value, "1024");
});
test("free editing exposes precision and SeedVR2 ignores the disabled control", () => {
  const p=panel(),e=p.elements;
  p.choose("precision","fast");
  e["operation-upscale"].events.click();
  assert.equal(e["precision-balanced"].disabled,true);
  p.choose("precision","high");
  assert.equal(e["precision-fast"].attributes["aria-pressed"],"true");
  e["operation-free"].events.click();
  assert.equal(e["precision-high"].disabled,false);
  assert.ok(!e["pinned-options"].classList.contains("hidden"));
  p.choose("precision","high");
  e["free-back"].events.click();
  assert.equal(e["precision-high"].disabled,true);
  e["toggle-quality"].events.click();
  assert.equal(e["precision-high"].disabled,false);
  assert.equal(e["precision-high"].attributes["aria-pressed"],"true");
});

test("upscale output and source each select exactly one option, persist independently and lock while busy", async () => {
  let release; const pending = new Promise(resolve => { release = resolve; });
  const p = panel({ check: () => pending });
  p.choose("upscale-output", "place");
  p.choose("source", "composite");
  p.choose("source", "composite");
  assert.equal(p.elements["source-layer"].attributes["aria-pressed"], "false");
  assert.equal(p.elements["upscale-output-place"].attributes["aria-pressed"], "true");
  assert.equal(p.elements["upscale-output-document"].attributes["aria-pressed"], "false");
  assert.equal(p.elements["source-composite"].attributes["aria-pressed"], "true");
  const saved = JSON.parse(p.stored["ps7ce.upscale.v1"]);
  assert.deepEqual(saved, { factor: 2, newDocument: false });
  const restored = panel({ upscaleSaved: saved, source: p.stored["ps7ce.source.v1"] });
  const migrated = panel({upscaleSaved: {composite: false}});
  assert.equal(migrated.elements["source-layer"].attributes["aria-pressed"], "true");
  assert.equal(migrated.stored["ps7ce.source.v1"], "layer");
  assert.equal(restored.elements["source-composite"].attributes["aria-pressed"], "true");
  const checking = p.elements.check.events.click();
  assert.equal(p.elements["source-composite"].disabled, true);
  p.choose("source", "layer");
  assert.equal(p.elements["source-composite"].attributes["aria-pressed"], "true");
  release(); await checking;
});

test("font matching uses the host preference and safely retains defaults when unavailable", () => {
  const p = panel({ fontSize: 15 });
  assert.equal(p.styles["--ps7ce-font-size"], "15px");
  assert.equal(p.styles["--ps7ce-font-size-smaller"], "14px");
  const fallback = panel(); assert.deepEqual(fallback.styles, {}); assert.deepEqual(fallback.errors, []);
});

test("area budgets reach every primary workflow while original placement remains 1920 by 1080", async () => {
  for (const [precision, width, height] of [["fast",1376,768], ["balanced",1920,1088], ["high",1920,1088]]) for (const mode of ["remove", "edit", "reference", "fusion", "outpaint", "cutout", "background", "enhance", "generate", "free-image", "free-text"]) {
    const p = panel({resolution: {mode:precision}}), { ps, elements } = p;
    const n = 1920 * 1080;
    const scene = { ...p.snapshot, width: 1920, height: 1080, crop: { left: 10, top: 20, right: 1930, bottom: 1100 }, reference: null, source: "composite", rgb: new Uint8Array(n * 3), foregroundRGB: new Uint8Array(n * 3), contextAlpha: new Uint8Array(n).fill(255), mask: new Uint8Array(n).fill(255) };
    ps.capture = async () => ({ ...scene });
    ps.captureBackground = async () => ({ ...scene });
    ps.captureReference = async () => ({ ...scene, reference: p.snapshot.reference, region: p.snapshot.region });
    ps.capturePlacedLayer = async () => ({ ...scene, reference: p.snapshot.reference, placement: { left: .1, top: .1, right: .9, bottom: .9 }, subjectPolicy: "harmonize" });
    ps.captureQuality = async () => ({ ...scene });
    ps.captureFree = async source => ({ ...scene, freeMode: source === "text" ? "text" : "image" });
    ps.captureGeneration = async () => ({ ...scene });
    ps.decodeResult = async (_, target) => { if (target.operation === "generate") { target.generatedRGB = scene.rgb; target.generatedAlpha = scene.mask; } return new Uint8Array(16); };
    elements["operation-" + (mode.startsWith("free-") ? "free" : mode === "background" ? "cutout" : mode)].events.click();
    if (mode === "background") p.choose("background-mode", "replace");
    if (mode === "free-image") elements["free-layer-list"].children[0].children[1].events.click();
    if (mode === "free-text") p.choose("free-mode", "text");
    elements.instruction.value = "海报背景";
    await elements.remove.events.click();
    assert.equal(p.applied.length, 1, mode + ": " + p.errors.join(";"));
    const meta = JSON.parse(p.writes["last-result.json"]);
    assert.equal(meta.settings.precision, precision);
    assert.equal(meta.size.width, width, mode); assert.equal(meta.size.height, height, mode);
    assert.equal(p.applied[0].width, 1920); assert.equal(p.applied[0].height, 1080);
    if (["generate", "context", "free-text"].includes(mode)) assert.equal(p.graphs[0]["11"].inputs.width, width, mode);
    const uploaded = p.uploads.find(item => ["original", "marked", "canvas"].includes(item.label));
    if (uploaded) { const bytes = new DataView(uploaded.bytes.buffer, uploaded.bytes.byteOffset, uploaded.bytes.byteLength); assert.equal(bytes.getUint32(16), width, mode); assert.equal(bytes.getUint32(20), height, mode); }
  }
});

test("free page binds, clears, adds and deletes slots and preserves them across navigation", () => {
  const p = panel(), e = p.elements;
  assert.equal(e["free-layer-list"].children.length, 1);
  e["operation-free"].events.click();
  assert.equal(e.operation.classList.contains("hidden"), true);
  assert.equal(e["free-heading"].classList.contains("hidden"), false);
  e["free-layer-list"].children[0].children[1].events.click();
  assert.equal(e["free-layer-list"].children[0].children[1].textContent, "Design");
  e["free-add"].events.click(); assert.equal(e["free-layer-list"].children.length, 2);
  e["free-back"].events.click(); e["operation-free"].events.click();
  assert.equal(e["free-layer-list"].children.length, 2);
  p.choose("free-mode", "text"); assert.equal(e["free-inputs"].classList.contains("hidden"), true);
  p.choose("free-mode", "image"); assert.equal(e["free-inputs"].classList.contains("hidden"), false);
  e["free-layer-list"].children[0].children[1].events.click();
  assert.equal(e["free-layer-list"].children[0].children[1].textContent, "点击选择图层");
  e["free-layer-list"].children[1].children[2].events.click(); assert.equal(e["free-layer-list"].children.length, 1);
  for (let i=0;i<15;i++) e["free-add"].events.click();
  assert.equal(e["free-layer-list"].children.length, 10); assert.equal(e["free-add"].disabled,true);
});

function withLauncher(preferences = {}) {
  const p = panel({ preferences }), file = { isFile:true, nativePath:"D:\\测试 目录\\run.bat", getMetadata:async () => ({}) };
  const wrapper = { nativePath:"D:\\Temp\\Ps7CE-Start-ComfyUI.cmd", write:async text => { p.script = text; } };
  Object.assign(p.uxp.storage.localFileSystem, {
    getFileForOpening: async () => file,
    createPersistentToken: async f => f === file ? "persistent" : "",
    getEntryForPersistentToken: async token => token === "persistent" ? file : null,
    getTemporaryFolder: async () => ({ createFile:async () => wrapper })
  });
  p.opened = [];
  p.uxp.shell.openPath = async (path, message) => { p.opened.push({path, message}); return ""; };
  p.Client.prototype.isRunning = async () => false;
  return p;
}

test("launcher picker persists only explicit choices and is hidden for remote servers", async () => {
  const p = withLauncher(), e = p.elements;
  await e["launch-comfy"].events.click();
  assert.equal(p.opened.length, 0);
  const next = withLauncher(p.stored), n = next.elements;
  assert.equal(n["launcher-file"].textContent, "run.bat");
  next.uxp.storage.localFileSystem.getFileForOpening = async () => null;
  await n["launcher-file"].events.click();
  assert.equal(n["launcher-file"].textContent, "run.bat");
  n.server.value = "http://other.local:8188";
  n.server.events.change();
  for (const id of ["launcher-row", "launch-comfy"]) assert.ok(n[id].classList.contains("hidden"));
  await n["launch-comfy"].events.click();
  assert.equal(next.opened.length, 0);
  n.server.value = "http://localhost:8123";
  n.server.events.input();
  assert.ok(!n["launch-comfy"].disabled);
  await n["launcher-clear"].events.click();
  assert.equal(withLauncher(next.stored).elements["launcher-file"].textContent, "选择 BAT / CMD");
});

test("startup checks the service before opening once, stays editable and confirms readiness", async () => {
  const p = withLauncher(), e = p.elements, launch = e["launch-comfy"];
  await e["launcher-file"].events.click();
  p.Client.prototype.isRunning = async () => true;
  await launch.events.click();
  assert.equal(p.opened.length, 0);
  assert.match(e.status.textContent, /已在运行/);
  let ready, probes = 0;
  p.Client.prototype.isRunning = async () => ++probes === 1 ? false : new Promise(resolve => { ready = resolve; });
  const pending = launch.events.click();
  await launch.events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(launch.disabled && e.server.disabled && !e.instruction.disabled);
  await launch.events.click();
  assert.equal(p.opened.length, 1);
  assert.equal(p.opened[0].path, "D:\\Temp\\Ps7CE-Start-ComfyUI.cmd");
  assert.ok(p.opened[0].message.includes("run.bat"));
  assert.ok(p.script.includes('cd /d "D:\\测试 目录\\"'));
  ready(true);
  await pending;
  assert.equal(e["connection-state"].textContent,"已连接");
  assert.match(e.status.textContent, /已就绪/);
  assert.ok(!launch.disabled && !e.server.disabled);
});

test("launch fails closed on probe errors and releases controls after consent refusal", async () => {
  const p = withLauncher(), e = p.elements;
  await e["launcher-file"].events.click();
  p.Client.prototype.isRunning = async () => { throw new Error("端口占用"); };
  await e["launch-comfy"].events.click();
  assert.equal(p.opened.length, 0);
  assert.match(e.status.textContent, /端口/);
  p.Client.prototype.isRunning = async () => false;
  p.uxp.shell.openPath = async () => "denied";
  await e["launch-comfy"].events.click();
  assert.match(e.status.textContent, /未能打开/);
  assert.ok(!e["launch-comfy"].disabled && !e.server.disabled);
});

test("offline checks and cleanup show one short message, keep diagnostics and recover on reconnect", async () => {
  const detail = "无法连接 ComfyUI（http://127.0.0.1:8188）：Network request failed";
  for (const id of ["check", "free-memory"]) {
    let offline = false;
    const request = async () => { if (offline) throw new Error(detail); };
    const { elements, errors } = panel({ check: request, freeMemory: request });
    await elements.check.events.click();
    offline = true;
    await elements[id].events.click();
    assert.equal(elements.status.textContent, "连接 ComfyUI 失败");
    assert.equal(elements["connection-state"].classList.contains("hidden"), true);
    assert.equal(errors.at(-1), detail);
    offline = false;
    await elements.check.events.click();
    assert.equal(elements["connection-state"].classList.contains("hidden"), false);
    assert.equal(elements["connection-state"].textContent, "已连接");
  }
});
test("footer summarizes long errors, retains details and clears stale tooltips on success", async () => {
  for (const [message, summary] of [
    ["找不到模型：" + "long-name".repeat(8) + ".safetensors。请检查模型。", "请检查模型名称。"],
    ["ComfyUI 缺少内置节点，请更新或补齐：TextEncodeQwenImage21, KSampler", "ComfyUI 缺少所需节点。"],
    ["取图范围内没有可见像素，请更换图层、扩大选区或使用可见图层。", "取图范围内没有可见像素。"],
    ["Unexpected host exception\n" + "details ".repeat(12), "操作失败，悬停查看详情。"]
  ]) {
    const { elements: e, errors } = panel({ check: async () => { throw new Error(message); } });
    await e.check.events.click();
    assert.equal(e.status.textContent, summary);
    assert.equal(e.status.attributes.title, message);
    assert.equal(errors.at(-1), message);
    assert.equal(e.status.className, "error");
    await e["free-memory"].events.click();
    assert.equal(e.status.textContent, "已请求清理缓存。");
    assert.equal(e.status.attributes.title, undefined);
    assert.equal(e.status.className, "");
  }
});

test("cleanup button prevents concurrent requests and reports acknowledgement or failure without model checks", async () => {
  let release, calls=0;
  const p = panel({ check: async () => { throw new Error("must not validate models"); }, freeMemory: () => { calls++; return new Promise(resolve => { release=resolve; }); } });
  p.elements.unet.value = "";
  const pending = p.elements["free-memory"].events.click();
  assert.equal(p.elements.status.textContent, "正在请求清理缓存…");
  assert.equal(calls,1); assert.equal(p.elements["free-memory"].disabled,true);
  assert.equal(p.elements.remove.disabled,true);
  await p.elements["free-memory"].events.click(); assert.equal(calls,1);
  release(); await pending;
  assert.equal(p.elements.status.textContent,"已请求清理缓存。"); assert.equal(p.elements["free-memory"].disabled,false);
  const failed = panel({freeMemory:async()=>{throw new Error("connection failed");}});
  await failed.elements["free-memory"].events.click(); assert.match(failed.elements.status.textContent,/connection failed/);
  assert.equal(failed.elements["free-memory"].disabled,false);
});

function shortcut(overrides={}) {
  return {key:"Enter",code:"Enter",ctrlKey:true,shiftKey:false,altKey:false,metaKey:false,repeat:false,
    prevented:false,stopped:false,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...overrides};
}
test("panel shortcut submits current edit once, keeps Enter and IME input, and ignores settings",async()=>{
  const p=panel(), e=p.elements;
  e["operation-free"].events.click(); p.choose("free-mode","text"); e.instruction.value="山水画";
  const plain=shortcut({ctrlKey:false}); await p.panelEvents.keydown(plain); assert.equal(plain.prevented,false);
  p.panelEvents.compositionstart(); await p.panelEvents.keydown(shortcut()); assert.equal(p.graphs.length,0);
  p.panelEvents.compositionend();
  for(const extra of [{isComposing:true},{keyCode:229},{repeat:true},{metaKey:true},{altKey:true},{getModifierState:()=>true}]) await p.panelEvents.keydown(shortcut(extra));
  assert.equal(p.graphs.length,0);
  e["toggle-settings"].events.click(); await p.panelEvents.keydown(shortcut()); assert.equal(p.graphs.length,0);
  e["toggle-settings"].events.click();
  const submit=shortcut(); await p.panelEvents.keydown(submit);
  assert.equal(p.graphs.length,1); assert.equal(submit.prevented,true); assert.equal(submit.stopped,true);
  assert.equal(e.instruction.value,"山水画");
});
test("upscale shortcuts are not registered and Ctrl Enter never routes to upscale",async()=>{
  const p=panel(); let called=false;
  p.ps.captureUpscale=async()=>{called=true;throw new Error("must not upscale");};
  for (const extra of [{key:"4",code:"Digit4",altKey:true},{shiftKey:true}]) {
    const key=shortcut(extra); await p.panelEvents.keydown(key); assert.equal(key.prevented,false);
  }
  p.elements["operation-free"].events.click();p.choose("free-mode","text");p.elements.instruction.value="风景";
  await p.panelEvents.keydown(shortcut({target:p.elements["upscale-section"]}));
  assert.equal(called,false);assert.equal(p.graphs.length,1);
});
test("busy keyboard shortcuts are consumed without changing factor or starting duplicate tasks",async()=>{
  let release;
  const p=panel({check:()=>new Promise(resolve=>{release=resolve;})});
  p.elements["toggle-edit"].events.click();
  const pending=p.elements.check.events.click();
  const key=shortcut({target:p.elements["upscale-section"]}); await p.panelEvents.keydown(key);
  assert.equal(key.prevented,true); assert.equal(p.elements["upscale-factor"].value,"2");
  assert.equal(p.graphs.length,0); release(); await pending;
});

test("only one group opens, with per-group selection and free/settings return", async () => {
  const p=panel(), e=p.elements, click=id=>e[id].events.click();
  const visible=id=>!e[id].classList.contains("hidden");
  assert.ok(!visible("tools-edit")&&!visible("tools-create")&&!visible("tools-quality"));
  click("toggle-edit");
  click("operation-reference"); click("toggle-create");
  assert.ok(!visible("tools-edit")&&visible("tools-create"));
  click("operation-style"); p.choose("style-mode","transfer"); click("toggle-create");
  assert.ok(!visible("tools-create")&&!visible("work-area"));
  click("toggle-edit"); assert.equal(e["operation-reference"].attributes["aria-pressed"],"true");
  click("toggle-create"); assert.ok(visible("style-section"));
  click("operation-free"); click("toggle-settings"); click("toggle-settings"); click("free-back");
  assert.ok(visible("style-section")&&visible("tools-create"));
  click("toggle-quality"); click("operation-upscale");
  await p.panelEvents.keydown(shortcut({}));
  assert.ok(!visible("work-area")&&visible("upscale-section")); assert.equal(p.errors.length,0);
  click("toggle-settings"); assert.ok(!visible("upscale-section")&&!visible("main-actions"));
  click("toggle-settings"); assert.ok(visible("upscale-section")&&!visible("work-area"));
  click("toggle-create"); assert.ok(visible("style-section")&&!visible("upscale-section"));
});
test("section order is fixed and the form follows the one open category", () => {
  const { elements: e } = panel();
  const ids = ["edit", "create", "quality"];
  for (const id of ["edit","create","quality","quality","edit","edit","create"]) {
    e["toggle-" + id].events.click();
    const open = ids.filter(k => !e["tools-" + k].classList.contains("hidden"));
    assert.ok(open.length <= 1);
    ids.forEach((k,i) => assert.equal(e.operation.children[i], e["group-" + k]));
    if (open.length) {
      assert.equal(open[0], id);
      assert.equal(e["tools-" + id].children.at(-1), e["tool-body"]);
    }
  }
});
test("folding all groups hides actions and ignores submit, including after returning from free and settings", async () => {
  const p = panel(), e = p.elements;
  for (const id of [null,"toggle-edit","toggle-edit","operation-free","free-back","toggle-settings","toggle-settings"]) {
    if (id) e[id].events.click();
    if (id === "operation-free" || e["toggle-edit"].attributes["aria-expanded"] === "true") continue;
    assert.ok(e["work-area"].classList.contains("hidden"));
    assert.ok(e["main-actions"].classList.contains("hidden"));
    await p.panelEvents.keydown(shortcut()); await e.remove.events.click();
    assert.equal(p.graphs.length,0);
  }
});
test("style modes sit under reference creation and follow the expanded group", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  const group = html.slice(html.indexOf('id="tools-create"'), html.indexOf('id="toggle-quality"'));
  assert.match(group, /id="operation-style"[\s\S]*id="style-mode"[\s\S]*>方式<\/span>\s*<div class="choice-row"[\s\S]*id="style-mode-create"[\s\S]*id="style-mode-transfer"/);
  const { elements: e, choose } = panel();
  const click = id => e[id].events.click();
  const shown = () => !e["tools-create"].classList.contains("hidden") && !e["style-mode"].classList.contains("hidden");
  click("toggle-create"); assert.equal(shown(), false);
  click("operation-style"); assert.equal(shown(), true);
  choose("style-mode", "create");
  click("toggle-create"); assert.equal(shown(), false);
  click("toggle-create"); assert.equal(shown(), true);
  assert.equal(e["style-mode-create"].attributes["aria-pressed"], "true");
  click("operation-generate"); assert.equal(shown(), false);
  click("operation-style"); assert.equal(shown(), true);
  click("toggle-quality"); assert.equal(shown(), false);
});

test("category headings keep the same descriptions and only highlight an open group", () => {
  const { elements: e } = panel();
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  const groups = ["edit", "create", "quality"];
  const headers = [...html.matchAll(/class="tool-title">([^<]+)<\/span>\s*<span class="tool-detail">([^<]+)<\/span>/g)];
  assert.deepEqual(headers.map(m => m[1] + " " + m[2]), [
    "编辑合成 · 对已有图层进行编辑", "生成创作 · 根据提示词生成资产", "画面处理 · 放大或修复图像"
  ]);
  function check(active, expanded) {
    for (const group of groups) {
      const button = e["toggle-" + group], open = expanded && group === active;
      assert.equal(button.classList.contains("selected-group"), open);
      assert.equal(button.attributes["aria-expanded"], String(open));
      assert.equal(e["arrow-" + group].textContent, open ? "▾" : "▸");
    }
  }
  check("edit", false);
  e["operation-reference"].events.click(); check("edit", true);
  e["toggle-create"].events.click(); check("create", true);
  e["operation-style"].events.click(); check("create", true);
  e["toggle-create"].events.click(); check("create", false);
  e["toggle-quality"].events.click(); check("quality", true);
  e["operation-upscale"].events.click(); check("quality", true);
  e["toggle-quality"].events.click(); check("quality", false);
});
test("style pickers show style first and share free editing's selection states", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  const section = html.slice(html.indexOf('id="style-section"'), html.indexOf('id="free-section"'));
  const pickers = [...section.matchAll(/<sp-action-button\b([^>]+)>/g)];
  assert.deepEqual(pickers.map(m => m[1].match(/id="([^"]+)"/)[1]), ["style-ref", "style-base"]);
  for (const [, attrs] of pickers) assert.doesNotMatch(attrs, /\bquiet\b/);

  const { elements: e, choose, binding, ps } = panel();
  const free = () => e["free-layer-list"].children[0].children[1];
  const ref = e["style-ref"], base = e["style-base"];
  e["operation-style"].events.click();
  choose("style-mode", "transfer");
  for (const button of [ref, base]) {
    assert.ok(button.classList.contains(free().className));
    assert.equal(button.textContent, free().textContent);
    assert.equal(button.attributes.title, free().attributes.title);
  }
  free().events.click();
  ref.events.click();
  assert.equal(ref.textContent, binding.name);
  assert.equal(ref.attributes.title, free().attributes.title);
  ps.bindFreeLayer = () => ({ ...binding, layerID: 13, name: "Original" });
  base.events.click();
  choose("style-mode", "create");
  assert.equal(ref.textContent, binding.name);
  choose("style-mode", "transfer");
  assert.equal(base.textContent, "Original");
  for (const button of [ref, base]) {
    button.events.click();
    assert.equal(button.textContent, "点击选择图层");
  }
});

test("style creation routes a single job with the correct bindings, target and output", async () => {
  const p=panel(),e=p.elements;
  e["operation-style"].events.click();
  p.choose("style-mode", "transfer");
  await e.remove.events.click(); assert.match(e.status.textContent,/原图/);
  e["style-base"].events.click();e["style-ref"].events.click();
  assert.match(e.status.textContent,/不同/);
  p.ps.bindFreeLayer=()=>({...p.binding,layerID:2,name:"Style"});
  e["style-ref"].events.click();
  let selected = 30;
  p.ps.bindFreeLayer = () => ({ ...p.binding, layerID: selected });
  p.ps.captureStyle=async(base,ref,output)=>{
    if (output === "transfer") {
      assert.equal(base.layerID,12);assert.equal(ref.layerID,2);
    } else {
      assert.equal(base, null);
      assert.equal(ref.layerID, selected);
    }
    return {...await p.ps.captureFree(output==="transfer"?"layer":"text"),styleOutput:output,
      freeReferences:[{width:2,height:2,alpha:new Uint8Array(4).fill(255),rgb:new Uint8Array(12)}]};
  };
  await e.remove.events.click();assert.equal(p.graphs.length,1,p.errors.join(","));
  assert.equal(p.graphs[0][4].inputs.image,"original.png");
  assert.equal(p.graphs[0][20].inputs.image,"free-reference.png");
  p.choose("style-mode","create");
  assert.ok(e["style-section"].classList.contains("hidden"));
  for(const input of ["", "一辆自行车"]){
    selected++;
    e.instruction.value = input;
    await e.remove.events.click();
    const g=p.graphs.at(-1);
    assert.equal(g[10].inputs.filename_prefix,"Ps7CE/style-scene");
    assert.equal(g[4].inputs.image,"free-reference.png");
    assert.equal(g[11].inputs.width,512);
    assert.equal(p.applied.at(-1).styleOutput,"scene");
    assert.equal(p.applied.at(-1).operation,"style");
    assert.equal(!!p.applied.at(-1).seriesLevel, !input);
    if (input) assert.match(g[6].inputs.prompt, /一辆自行车.*完整不透明/);
    else assert.deepEqual(g[6].inputs.prompt, ["22",0]);
  }
  assert.equal(p.graphs.length,3);assert.equal(p.uploads.length,4);
  p.choose("style-mode", "transfer");
  assert.ok(!e["style-section"].classList.contains("hidden"));
  await e.remove.events.click();
  assert.equal(p.applied.at(-1).styleOutput, "transfer");
});

test("series uses the current reference once per run, records its description, and keeps modes separate", async () => {
  const checks = [];
  const p = panel({ check: async (_, series) => checks.push(series) }), { elements: e, choose, graphs, ps } = p;
  const run = () => e.remove.events.click();
  e["operation-style"].events.click();
  assert.equal(e["style-creation-row"], undefined);
  assert.equal(e["style-output-row"], undefined);
  choose("style-mode", "create");
  assert.match(e["instruction-label"].textContent, /可选/);
  assert.equal(e.remove.textContent, "系列衍生");
  assert.ok(e["style-section"].classList.contains("hidden"));
  assert.match(e["operation-hint"].textContent, /当前图层/);
  const bind = ps.bindFreeLayer;
  ps.bindFreeLayer = () => { throw new Error("请在 PS 中只选中一个图层。"); };
  await run();
  assert.match(e.status.textContent, /只选中一个图层/);
  assert.equal(graphs.length, 0);
  ps.bindFreeLayer = bind;
  ps.captureStyle = async (base, ref, output) => {
    assert.equal(ref.layerID, p.binding.layerID);
    return { ...await ps.captureFree("text"), styleOutput: output,
      freeReferences: [{ width: 2, height: 2, alpha: new Uint8Array(4).fill(255), rgb: new Uint8Array(12) }] };
  };
  const apply = ps.applyResult;
  ps.applyResult = async () => { throw new Error("模拟回填失败"); };
  await run();
  assert.match(e.status.textContent, /模拟回填失败/);
  ps.applyResult = apply;
  await run();
  await run();
  for (const graph of graphs) assert.equal(graph[20].inputs["sampling_mode.seed"], graph[8].inputs.seed);
  assert.equal(graphs.length, 3);
  assert.equal(p.applied.length, 2);
  assert.equal(p.uploads.length, 3);
  assert.equal(e.instruction.value, "");
  const meta = JSON.parse(p.writes["last-result.json"]);
  assert.equal(meta.seriesPrompt, "模拟读图描述");
  assert.equal(meta.seriesLevel, "medium");
  assert.equal(graphs[2][8].inputs.denoise, 0.95);
  assert.equal(p.applied[1].seriesLevel, "medium");
  e.instruction.value = "  雪山  ";
  e.instruction.events.input();
  assert.equal(e.remove.textContent, "按描述生成");
  await p.panelEvents.keydown(shortcut());
  assert.match(graphs[3][6].inputs.prompt, /雪山/);
  assert.doesNotMatch(graphs[3][6].inputs.prompt, /同系列|RGBA/);
  assert.equal(p.applied[2].seriesLevel, undefined);
  assert.equal(JSON.parse(p.writes["last-result.json"]).seriesPrompt, undefined);
  assert.equal(p.applied[2].styleOutput, "scene");
  assert.equal(JSON.parse(p.writes["last-result.json"]).nativeTransparency, undefined);
  choose("style-mode", "transfer");
  assert.equal(e.remove.textContent, "风格迁移");
  choose("style-mode", "create");
  assert.equal(e.instruction.value, "  雪山  ");
  assert.equal(e.remove.textContent, "按描述生成");
  e["clear-instruction"].events.click();
  assert.equal(e.remove.textContent, "系列衍生");
  e.instruction.value = " \t\n　 ";
  e.instruction.events.change();
  await run();
  assert.equal(graphs.length, 5);
  assert.equal(e.remove.textContent, "系列衍生");
  assert.equal(graphs[4][20].class_type, "TextGenerateV2");
  assert.equal(p.applied[3].seriesLevel, "medium");
  assert.deepEqual(checks, ["medium", "medium", "medium", null, "medium"]);
});

test("style action follows its own draft, IME completion and clearing without changing other tools", () => {
  const { elements: e, choose, panelEvents } = panel();
  e["operation-style"].events.click();
  choose("style-mode", "create");
  e.instruction.value = "树"; e.instruction.events.input();
  assert.equal(e.remove.textContent, "按描述生成");
  e.instruction.value = "";
  e.instruction.events.input();
  assert.equal(e.remove.textContent, "系列衍生");
  panelEvents.compositionstart();
  e.instruction.value = "画";
  panelEvents.compositionend();
  assert.equal(e.remove.textContent, "按描述生成");
  e["operation-generate"].events.click();
  e["clear-instruction"].events.click();
  assert.equal(e.remove.textContent, "生成素材");
  e["operation-style"].events.click();
  assert.equal(e.remove.textContent, "按描述生成");
  assert.equal(e.instruction.value, "画");
});

test("style reference takes the PS selection at click or Ctrl+Enter before checking the server", async () => {
  let current = 7;
  const p = panel({ check: async () => { current++; } });
  const refs = [];
  p.elements["operation-style"].events.click();
  p.choose("style-mode", "create");
  p.ps.bindFreeLayer = () => ({ ...p.binding, layerID: current });
  p.ps.captureStyle = async (base, ref, output) => {
    refs.push(ref.layerID);
    assert.equal(base, null);
    return { ...await p.ps.captureFree("text"), styleOutput: output, referenceBinding: ref,
      freeReferences: [{ width: 2, height: 2, alpha: new Uint8Array(4).fill(255), rgb: new Uint8Array(12) }] };
  };
  await p.elements.remove.events.click();
  p.elements.instruction.value = "树";
  await p.panelEvents.keydown(shortcut());
  assert.deepEqual(refs, [7, 8]);
  assert.equal(JSON.parse(p.writes["last-result.json"]).referenceBinding.layerID, 8);
  assert.equal(p.graphs.length, 2);
});

test("variation is saved, only enabled for an empty style reference, and fixed for each job", async () => {
  const p = panel({ seriesLevel: "invalid" }), e = p.elements;
  const active = id => e["series-level-" + id].attributes["aria-pressed"] === "true";
  assert.ok(e["series-level"].classList.contains("hidden"));
  e["operation-style"].events.click();
  p.choose("style-mode", "transfer");
  assert.ok(e["series-level"].classList.contains("hidden"));
  p.choose("style-mode", "create");
  assert.ok(!e["series-level"].classList.contains("hidden"));
  assert.ok(active("medium"));
  p.choose("series-level", "low");
  const saved = p.stored["ps7ce.seriesLevel.v1"];
  assert.equal(saved, "low");
  assert.equal(panel({seriesLevel: saved}).elements["series-level-low"].attributes["aria-pressed"], "true");
  p.ps.captureStyle = async () => {
    assert.ok(e["series-level-high"].disabled);
    p.choose("series-level", "high");
    return { ...await p.ps.captureFree("text"), styleOutput: "scene",
      freeReferences: [{width: 2, height: 2, alpha: new Uint8Array(4).fill(255), rgb: new Uint8Array(12)}] };
  };
  await e.remove.events.click();
  assert.equal(p.graphs[0][8].inputs.denoise, 0.85);
  assert.equal(JSON.parse(p.writes["last-result.json"]).seriesLevel, "low");
  assert.ok(active("low"));
  e.instruction.value = "新内容"; e.instruction.events.input();
  assert.ok(e["series-level-high"].disabled);
  await e.remove.events.click();
  assert.equal(p.graphs[1][8].inputs.denoise, 1);
  assert.equal(p.graphs[1][20], undefined);
  assert.equal(JSON.parse(p.writes["last-result.json"]).seriesLevel, undefined);
  assert.ok(e["series-level-low"].disabled);
  e["clear-instruction"].events.click();
  assert.ok(!e["series-level-high"].disabled && active("low"));
  p.choose("series-level", "high");
  await e.remove.events.click();
  assert.equal(p.graphs[2][11].class_type, "EmptyImage");
  assert.equal(p.applied[2].seriesLevel, "high");
  e["operation-generate"].events.click();
  assert.ok(e["series-level"].classList.contains("hidden"));
});

test("style reference sizes both inputs using the customized preset and displays the processing size", async () => {
  const p = panel({ resolution: { mode:"balanced", bases:{fast:768,balanced:1280,high:1792} } });
  const e = p.elements;
  e["operation-style"].events.click();
  p.choose("style-mode","create");
  e.instruction.value = "街景";
  const n = 1920*1080;
  p.ps.captureStyle = async () => ({
    ...await p.ps.captureFree("text"), styleOutput:"scene", width:1080, height:1920,
    freeReferences:[{width:1920,height:1080,alpha:new Uint8Array(n).fill(255),rgb:new Uint8Array(3*n)}]
  });
  await e.remove.events.click();
  assert.equal(p.writes.submittedSize, "画布 1080×1920 → 处理 960×1696");
  assert.equal(p.graphs[0][11].inputs.width,960);
  const {bytes} = p.uploads.find(u=>u.label==="free-reference");
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  assert.deepEqual([view.getUint32(16),view.getUint32(20)], [1696,960]);
  assert.equal(JSON.parse(p.writes["last-result.json"]).settings.resolutionBase,1280);
});

test("Qwen memory errors suggest a lower precision and never modify the document", async () => {
  const p = panel({waitError:new Error("生成失败：CUDA out of memory")});
  p.ps.capture = async () => ({ ...p.snapshot, reference:null });
  p.elements["operation-remove"].events.click();
  await p.elements.remove.events.click();
  assert.match(p.elements.status.textContent,/降低处理精度/);
  assert.equal(p.applied.length,0);
  assert.equal(p.elements["precision-fast"].disabled,false);
});

test("settings arrows use the full row width and toggle without replacing the heading", () => {
  const {elements:e,styles} = panel();
  e["toggle-settings-server"].clientWidth = 264;
  e["toggle-settings"].events.click();
  assert.equal(styles["--ps7ce-heading-width"], "248px");
  for (const key of ["server","models","size"]) {
    const toggle = e["toggle-settings-" + key], arrow = e["settings-" + key + "-arrow"];
    for (const open of [true,false]) {
      toggle.events.click();
      assert.equal(toggle.attributes["aria-expanded"], String(open));
      assert.equal(arrow.textContent, open ? "▾" : "▸");
      assert.equal(e["settings-" + key + "-content"].classList.contains("hidden"), !open);
    }
  }
});

test("prompt grows, shrinks and tracks each draft without resizing during IME composition", () => {
  const {body, elements:e, panelEvents, flushLayout, choose} = panel({fontSize:15});
  const field=e.instruction;
  body.clientHeight=820;
  Object.assign(field, {clientWidth:300,style:{}});
  e["operation-free"].events.click();
  assert.equal(field.style.height,"124px");
  panelEvents.compositionstart();
  field.value="木屋外的丛林，阳光透过树叶。".repeat(14);
  field.events.input();
  flushLayout();
  assert.equal(field.style.height,"124px");
  panelEvents.compositionend();
  flushLayout();
  const longHeight=parseInt(field.style.height);
  assert.ok(longHeight>124);
  field.clientWidth=210;
  panelEvents.resize();
  flushLayout();
  assert.ok(parseInt(field.style.height)>longHeight);
  choose("free-mode","text");
  assert.equal(field.style.height,"124px");
  choose("free-mode","image");
  flushLayout();
  assert.ok(parseInt(field.style.height)>longHeight);
  field.value="短句";
  field.events.input();
  flushLayout();
  assert.equal(field.style.height,"124px");
  field.value="长段落\n".repeat(30);
  field.events.input();
  e["clear-instruction"].events.click();
  flushLayout();
  assert.equal(field.value,"");
  assert.equal(field.style.height,"124px");
});

test("native wrapping grows the prompt within the viewport and restores the minimum on clear", () => {
  const {body,elements:e,flushLayout,panelEvents}=panel({fontSize:14});
  const field=e.instruction, viewport=e["panel-content"];
  body.clientHeight=600;
  Object.assign(viewport,{scrollTop:0,getBoundingClientRect:()=>({top:100,bottom:480})});
  Object.assign(field,{clientWidth:280,clientHeight:78,scrollHeight:78,style:{},getBoundingClientRect:()=>({top:300-viewport.scrollTop})});
  e["operation-edit"].events.click();
  assert.equal(field.style.height,"78px");
  field.value="first line\nsecond line\n";
  e["prompt-text-height"].offsetHeight=140;
  field.selectionEnd=1;
  field.events.input();
  flushLayout();
  assert.equal(viewport.scrollTop,0);
  assert.equal(field.style.height,"158px");
  assert.ok(e["prompt-text-height"].textContent.endsWith("\n\u200b"));
  field.selectionEnd=field.value.length;
  field.scrollHeight=402;
  field.events.keyup({key:"End"});
  flushLayout();
  assert.equal(field.style.height,"194px");
  assert.ok(field.getBoundingClientRect().top + 194 <= 480);
  const scroll=viewport.scrollTop;
  field.selectionEnd=1;
  field.events.keyup({key:"Home"});
  flushLayout();
  assert.equal(viewport.scrollTop,scroll);
  field.value="";
  for (const [height,minimum] of [[680,78],[700,100],[900,124],[1100,156]]) {
    body.clientHeight=height;
    panelEvents.resize();
    assert.equal(field.style.height,minimum+"px");
  }
});

test("a burst of input measures only the last draft and waits for native reflow before scrolling", () => {
  const frames=[];
  const viewport={clientHeight:500,scrollTop:0,getBoundingClientRect:()=>({top:0,bottom:500})};
  const field={clientWidth:280,style:{},value:"",getBoundingClientRect:()=>({top:200-viewport.scrollTop})};
  const fit=require("../plugin/src/prompt-layout").createPromptLayout(field,viewport,{offsetHeight:240},fn=>frames.push(fn));
  for (let i=0; i<50; i++) {
    field.value+="W";
    fit(600,14,true);
  }
  assert.equal(frames.length,1);
  frames.shift()();
  assert.equal(field.style.height,"258px");
  field.clientHeight=258;
  field.scrollHeight=940;
  frames.shift()();
  assert.equal(field.style.height,"314px");
  assert.equal(viewport.scrollTop,0);
  field.clientHeight=parseInt(field.style.height);
  frames.shift()();
  assert.ok(field.getBoundingClientRect().top+314<=500);
  assert.ok(field.getBoundingClientRect().top>=0);
  assert.equal(frames.length,0);
});

test("typing past the cap leaves the native scroll position alone and keeps the whole field visible", () => {
  const {body,elements:e,flushLayout}=panel({fontSize:14});
  const field=e.instruction, viewport=e["panel-content"];
  body.clientHeight=860;
  Object.assign(viewport,{clientHeight:768,scrollTop:0,getBoundingClientRect:()=>({top:42,bottom:810})});
  Object.assign(field,{clientWidth:327,style:{}});
  field.getBoundingClientRect=()=>({top:478-viewport.scrollTop,bottom:478-viewport.scrollTop+parseInt(field.style.height)});
  e.operation.getBoundingClientRect=()=>({bottom:field.getBoundingClientRect().bottom+122});
  e["operation-edit"].events.click();
  let resizes=0, scrolls=0;
  for (let n=1; n<=120; n++) {
    const oldHeight=field.style.height, oldScroll=viewport.scrollTop;
    field.value=Array(n).fill("画面").join("\n");
    field.selectionEnd=field.value.length;
    e["prompt-text-height"].offsetHeight=n*18;
    field.events.input();
    flushLayout();
    const {top,bottom}=field.getBoundingClientRect();
    assert.ok(top>=42 && bottom<=810, "prompt visible on line "+n);
    assert.equal(parseInt(field.style.height),Math.min(582,Math.max(124,n*18+18)));
    if (n>45) {
      if (field.style.height!==oldHeight) resizes++;
      if (viewport.scrollTop!==oldScroll) scrolls++;
    }
  }
  assert.equal(resizes,0);
  assert.equal(scrolls,0);
  field.scrollTop=517;
  field.clientHeight=field.scrollHeight=582; // Spectrum can expose just the outer box.
  field.selectionEnd=1;
  field.events.keyup({key:"Home"});
  flushLayout();
  assert.equal(field.scrollTop,517);
  viewport.scrollTop=711; // Simulate a native control scrolled 275px above the panel.
  field.events.keyup({key:"End"});
  flushLayout();
  assert.ok(field.getBoundingClientRect().top>=42);
  assert.equal(field.scrollTop,517);
  field.value="短句";
  field.selectionEnd=2;
  e["prompt-text-height"].offsetHeight=18;
  field.events.input();
  flushLayout();
  assert.equal(field.style.height,"124px");
  assert.equal(field.scrollTop,0);
  assert.ok(field.getBoundingClientRect().top>=42);
});

test("the prompt cap tracks panel resizes and reserves only the controls below each tool", () => {
  const {body,elements:e,flushLayout,panelEvents}=panel({fontSize:15});
  const field=e.instruction, viewport=e["panel-content"];
  body.clientHeight=1285;
  viewport.clientHeight=1192;
  Object.assign(field,{clientWidth:280,style:{},getBoundingClientRect:()=>({bottom:560})});
  e["free-host"].getBoundingClientRect=()=>({bottom:602});
  e.operation.getBoundingClientRect=()=>({bottom:682});
  const long="长提示词\n".repeat(150);
  e["operation-free"].events.click();
  field.value=long;
  field.events.input();
  flushLayout();
  assert.equal(field.style.height,"1086px");
  body.clientHeight=600;
  viewport.clientHeight=508;
  panelEvents.resize();
  flushLayout();
  assert.equal(field.style.height,"402px");
  e["free-back"].events.click();
  e["operation-edit"].events.click();
  field.value=long;
  field.events.input();
  flushLayout();
  assert.equal(field.style.height,"322px");
  e["operation-free"].events.click();
  flushLayout();
  assert.equal(field.value,long);
  assert.equal(field.style.height,"402px");
  e["clear-instruction"].events.click();
  assert.equal(field.style.height,"78px");
});

test("header, options, tools, settings and preview scroll together above the status footer", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "../plugin/index.html"), "utf8");
  const content = html.slice(html.indexOf('<div id="panel-content">'), html.indexOf("<footer>"));
  assert.match(content, /^<div id="panel-content">\s*<header>[\s\S]*id="pinned-options"[\s\S]*id="operation"[\s\S]*id="free-host"[\s\S]*id="instruction"[\s\S]*id="settings"/);
  assert.match(content, /<\/section>\s*<img id="sampling-preview"[^>]*>\s*<\/div>\s*$/);
  const css = fs.readFileSync(path.resolve(__dirname, "../plugin/style.css"), "utf8");
  assert.doesNotMatch(css, /#sampling-preview\s*\{[^}]*border-radius/);
  assert.match(css, /#sampling-preview\s*\{[^}]*margin: var\(--ps7ce-block-gap\)/);
  assert.match(css, /#panel-content\s*\{[^}]*overflow-y: auto/);
  assert.match(css, /#operation\.previewing\s*\{ margin-bottom: 0/);
});

test("sampling preview defaults on and changing it persists without checking the server", async () => {
  const p = panel(), button = p.elements["toggle-preview"];
  p.elements["toggle-settings"].events.click();
  p.elements["toggle-settings-server"].events.click();
  assert.equal(button.textContent, "开");
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.ok(button.classList.contains("active"));
  button.events.click();
  assert.equal(button.textContent, "关");
  assert.equal(button.attributes["aria-pressed"], "false");
  assert.equal(button.classList.contains("active"), false);
  const saved = p.stored["ps7ce.samplingPreview.v1"];
  assert.equal(saved, "off");
  const restored = panel({ preview: saved }), e = restored.elements;
  assert.equal(e["toggle-preview"].textContent, "关");
  e["operation-enhance"].events.click();
  await e.remove.events.click();
  assert.equal(restored.writes.preview, false);
  assert.equal(restored.applied.length, 1);
  e["toggle-preview"].events.click();
  assert.equal(restored.stored["ps7ce.samplingPreview.v1"], "on");
});

test("sampling frames replace the previous URL, clear on success, failure and cancel, and reject late frames", async () => {
  for (const end of ["success", "failure", "cancel"]) {
    let start, finish;
    const ready = new Promise(resolve => { start = resolve; });
    const pending = new Promise(resolve => { finish = resolve; });
    const urls = [], revoked = [];
    const p = panel({
      onWait(job) { start(job.onPreview); return pending; },
      waitError: end === "failure" ? new Error("测试失败") : null,
      urls: {
        createObjectURL(blob) { urls.push(blob.type); return "blob:" + urls.length; },
        revokeObjectURL(url) { revoked.push(url); }
      }
    });
    const e = p.elements, preview = e["sampling-preview"];
    e["operation-enhance"].events.click();
    const running = e.remove.events.click();
    const frame = await ready;
    e["panel-content"].scrollTop = 42;
    assert.equal(p.writes.preview, true);
    assert.ok(e["toggle-preview"].disabled);
    assert.ok(preview.classList.contains("hidden"));
    frame(new ArrayBuffer(4), "image/jpeg");
    assert.equal(preview.classList.contains("hidden"), false);
    assert.ok(e.operation.classList.contains("previewing"));
    assert.equal(preview.src, "blob:1");
    assert.equal(preview.style.width, preview.style.height);
    frame(new ArrayBuffer(8), "image/png");
    assert.equal(preview.src, "blob:2");
    assert.equal(e["panel-content"].scrollTop, 42);
    assert.deepEqual(revoked, ["blob:1"]);
    if (end === "cancel") {
      await e.cancel.events.click();
      assert.ok(preview.classList.contains("hidden"));
      frame(new ArrayBuffer(4), "image/jpeg");
    }
    finish();
    await running;
    frame(new ArrayBuffer(4), "image/jpeg");
    assert.ok(preview.classList.contains("hidden"));
    assert.ok(!e.operation.classList.contains("previewing"));
    assert.deepEqual(urls, ["image/jpeg", "image/png"]);
    assert.deepEqual(revoked, ["blob:1", "blob:2"]);
    assert.equal(p.applied.length, end === "success" ? 1 : 0);
  }
});

test("missing host image support never blocks the finished Photoshop result", async () => {
  const p = panel({ urls: {}, onWait(job) { job.onPreview(new ArrayBuffer(4), "image/jpeg"); } });
  p.elements["operation-enhance"].events.click();
  await p.elements.remove.events.click();
  assert.equal(p.applied.length, 1);
  assert.ok(p.elements["sampling-preview"].classList.contains("hidden"));
});

test("model filenames and preflight settings stay isolated across editing and upscaling", async () => {
  const checked = [];
  const saved = { server: "http://host:8188", unet: "first", seedUnet: "second", steps: 999 };
  const p = panel({ saved,
    check: (settings, series, model) => checked.push([model.id, settings])
  });
  const capture = p.ps.captureFree;
  p.ps.captureFree = (...args) => { p.elements.unet.value = "too-late"; return capture(...args); };
  const e = p.elements;
  assert.equal(e.server.value, saved.server);
  assert.equal(e["seed-unet"].value, "second");
  e["seed-unet"].value = "other";
  e["seed-unet"].events.change();
  const stored = p.stored["ps7ce.model.seedvr2.v1"];
  assert.equal(JSON.parse(stored).seedUnet, "other");
  assert.equal(p.stored["ps7ce.model.qwen21.v1"], undefined);
  e["seed-vae"].value = "";
  e["operation-free"].events.click();
  p.choose("free-mode", "text");
  e.instruction.value = "月亮";
  await e.remove.events.click();
  assert.deepEqual(p.errors, []);
  assert.equal(checked[0][0], "qwen21");
  assert.ok(Object.isFrozen(checked[0][1]));
  assert.equal(checked[0][1].steps, 25);
  assert.equal(p.graphs[0]["1"].inputs.unet_name, "first");
  assert.equal(JSON.parse(p.writes["last-result.json"]).modelId, "qwen21");
  assert.equal("seedUnet" in checked[0][1], false);
  assert.equal(p.stored["ps7ce.model.seedvr2.v1"], stored);
  e["seed-vae"].value = "restored";
  e.unet.value = "";
  e["operation-upscale"].events.click();
  await e.check.events.click();
  assert.equal(checked[1][0], "seedvr2");
  assert.equal(checked[1][1].seedUnet, "other");
  assert.equal("unet" in checked[1][1], false);
  assert.equal("resolutionBase" in checked[1][1], false);
  assert.equal(JSON.parse(p.stored["ps7ce.model.qwen21.v1"]).unet, "first");
  assert.deepEqual(JSON.parse(p.stored["ps7ce.settings.v1"]), saved);
});

test("capability gates cover nested modes, reference limits and keyboard submission", async () => {
  const { registry, createRegistry } = require("../plugin/src/models/registry");
  const editor = { ...registry.resolve("editor"), id: "limited", alpha: false, preview: false, maxInputs: 1,
    modes: ["background", "create", "cutout", "generate", "free"] };
  const p = panel({ models: createRegistry([editor]) }), e = p.elements;
  assert.equal(e["operation-upscale"].disabled, true);
  assert.equal(e["operation-generate"].disabled, true);
  assert.equal(e["operation-remove"].disabled, true);
  e["toggle-edit"].events.click();
  assert.equal(e["operation-cutout"].attributes["aria-pressed"], "true");
  assert.equal(e["background-mode-remove"].disabled, true);
  assert.equal(e["background-mode-replace"].attributes["aria-pressed"], "true");
  e["operation-style"].events.click();
  assert.ok(e["style-mode-transfer"].disabled && e["series-level-low"].disabled && e.remove.disabled);
  assert.ok(e["style-mode"].classList.contains("hidden") && e["series-level"].classList.contains("hidden"));
  assert.equal(e["create-heading"].textContent, "风格参考");
  await p.panelEvents.keydown(shortcut());
  assert.match(e.status.textContent, /不支持/);
  assert.equal(p.graphs.length, 0);
  e["operation-free"].events.click();
  assert.equal(e["free-add"].disabled, true);
  assert.match(e["free-limit"].textContent, /最多1张/);
  assert.equal(e["free-mode-text"].disabled, true);
  p.choose("free-mode", "text");
  assert.equal(e["free-mode-image"].attributes["aria-pressed"], "true");
  e["free-layer-list"].children[0].children[1].events.click();
  e.instruction.value = "雪景";
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs.length, 1);
  assert.equal(p.writes.preview, false);
});

test("free text only editors can return to a collapsed panel without any enabled group", () => {
  const { registry, createRegistry } = require("../plugin/src/models/registry");
  const editor = { ...registry.resolve("editor"), modes: ["text"], maxInputs: 0 };
  const { elements: e } = panel({ models: createRegistry([editor]) });
  e["operation-free"].events.click();
  assert.equal(e["free-mode-image"].disabled, true);
  assert.equal(e["free-mode-text"].attributes["aria-pressed"], "true");
  e["free-back"].events.click();
  assert.ok(e["free-host"].classList.contains("hidden"));
  assert.ok(!e["operation-free"].classList.contains("hidden"));
});

function chooseEditor(p, index) {
  const picker = p.elements["editor-model"];
  picker.selectedIndex = index;
  picker.events.change({target:picker});
}

test("H3 suggests picture numbers only in image mode and sends user wording unchanged", async () => {
  const p = panel(), e = p.elements;
  chooseEditor(p, 1);
  e["operation-free"].events.click();
  assert.match(e["operation-hint"].textContent, /推荐使用 <Picture 1>/);
  e["free-layer-list"].children[0].children[1].events.click();
  const prompt = "  把第一张图里手柄的颜色改成粉色，保留图1的背景。  ";
  e.instruction.value = prompt;
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs[0]["32"].inputs.prompt, prompt);
  p.choose("free-mode", "text");
  assert.doesNotMatch(e["operation-hint"].textContent, /Picture/);
});

test("the same editor picker drives free editing and preserves drafts, bindings, precision and model choice", async () => {
  const p = panel(), e = p.elements;
  assert.deepEqual(e["editor-options"].children.map(item => item.textContent), ["Qwen Image 2.1", "MiniMax H3"]);
  assert.equal(e["editor-model"].selectedIndex, 0);
  e["operation-free"].events.click();
  e["free-layer-list"].children[0].children[1].events.click();
  e.instruction.value = "use <Picture 1>";
  p.choose("precision", "high");
  chooseEditor(p, 1);
  assert.match(e["free-limit"].textContent, /16张/);
  assert.equal(e.instruction.value, "use <Picture 1>");
  assert.equal(e["free-layer-list"].children[0].children[1].textContent, "Design");
  assert.ok(e["precision-fast"].classList.contains("active"));
  assert.equal(e["precision-model"].textContent, "MiniMax H3");
  assert.equal(e["base-high"].attributes.max, "4096");
  e["base-balanced"].value = "2688";
  e["base-balanced"].events.change();
  p.choose("precision", "balanced");
  await p.panelEvents.keydown(shortcut());
  assert.deepEqual(p.errors, []);
  assert.equal(p.graphs[0]["32"].inputs.prompt, "use <Picture 1>");
  assert.equal(p.graphs[0]["32"].inputs.width, 2688);
  assert.deepEqual(Array.from(p.graphs[0]["32"].inputs["images.image_1"]), ["45",0]);
  assert.equal(JSON.parse(p.writes["last-result.json"]).modelId, "minimaxh3");
  assert.equal(p.writes.preview, true);
  const restart = panel({ preferences: p.stored });
  assert.equal(restart.elements["editor-model"].selectedIndex, 1);
  assert.equal(restart.elements["base-balanced"].value, "2688");
  chooseEditor(p, 0);
  assert.equal(e["base-balanced"].value, "1536");
  assert.equal(e["base-high"].attributes.max, "2048");
  assert.ok(e["precision-high"].classList.contains("active"));
  assert.equal(e.instruction.value, "use <Picture 1>");
  chooseEditor(p, 1);
  assert.equal(e["base-balanced"].value, "2688");
  e["reset-precision"].events.click();
  assert.equal(e["base-balanced"].value, "3072");
  assert.equal(JSON.parse(p.stored["ps7ce.resolution.v1"]).mode, "high");
  assert.equal(panel({preferences:{"ps7ce.editor.v1":"retired"}}).elements["editor-model"].selectedIndex, 0);
});

test("model settings are a generated accordion and checking or resetting a profile never switches the editor", async () => {
  const checked = [];
  const p = panel({ check:(settings,series,model) => checked.push([model.id,settings.unet]), saved:{unet:"custom",seedUnet:"untouched"} });
  const e = p.elements, visible = id => !e["fields-" + id].classList.contains("hidden");
  e["toggle-settings"].events.click();
  e["toggle-settings-models"].events.click();
  assert.ok(!visible("qwen21") && !visible("minimaxh3") && !visible("seedvr2"));
  e["toggle-model-qwen21"].events.click();
  assert.ok(visible("qwen21"));
  e["toggle-model-minimaxh3"].events.click();
  assert.ok(!visible("qwen21") && visible("minimaxh3"));
  const original = e["h3-unet"].value;
  e["h3-unet"].value = "folder/my-h3";
  e["h3-unet"].events.change();
  await e.check.events.click();
  assert.deepEqual(checked[0], ["minimaxh3","folder/my-h3"]);
  assert.equal(e["editor-model"].selectedIndex, 0);
  e["reset-model-minimaxh3"].events.click();
  assert.equal(e["h3-unet"].value, original);
  assert.equal(JSON.parse(p.stored["ps7ce.model.minimaxh3.v1"]).unet, original);
  assert.equal(e.unet.value, "custom");
  assert.equal(e["seed-unet"].value, "untouched");
  e["toggle-model-seedvr2"].events.click();
  assert.ok(!visible("minimaxh3") && visible("seedvr2"));
  e["toggle-model-seedvr2"].events.click();
  assert.ok(!visible("seedvr2"));
  await e.check.events.click();
  assert.deepEqual(checked[1], ["qwen21","custom"]);
});

test("changing to H3 never runs an unsupported tool and preserves the Qwen draft", async () => {
  const p = panel(), e = p.elements;
  e["operation-generate"].events.click();
  e.instruction.value = "透明素材";
  chooseEditor(p, 1);
  assert.ok(e["operation-generate"].disabled);
  assert.ok(e["operation-generate"].classList.contains("hidden"));
  assert.equal(e.status.textContent, "就绪");
  assert.ok(e["tool-body"].classList.contains("hidden"));
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs.length, 0);
  e["operation-cutout"].events.click();
  assert.ok(e["background-mode-remove"].disabled);
  assert.ok(e["background-mode-replace"].classList.contains("active"));
  e["operation-style"].events.click();
  assert.ok(e["style-mode-create"].disabled && e["series-level"].classList.contains("hidden"));
  assert.ok(e["style-mode-transfer"].classList.contains("active"));
  assert.ok(!e["style-section"].classList.contains("hidden"));
  assert.ok(e["style-mode"].classList.contains("hidden"));
  assert.ok(!e["operation-upscale"].disabled);
  chooseEditor(p, 0);
  e["operation-generate"].events.click();
  assert.equal(e.instruction.value, "透明素材");
  assert.ok(!e["operation-generate"].classList.contains("hidden"));
});

test("model switching guards overflow and active jobs before touching settings", async () => {
  let release;
  const p = panel({ check: () => new Promise(resolve => { release=resolve; }) }), e = p.elements;
  chooseEditor(p, 1);
  e["operation-free"].events.click();
  for(let i=0;i<16;i++) e["free-add"].events.click();
  assert.equal(e["free-layer-list"].children.length, 16);
  for (const row of e["free-layer-list"].children.slice(0,10)) row.children[1].events.click();
  e["free-layer-list"].children[15].children[1].events.click();
  chooseEditor(p, 0);
  assert.equal(e["editor-model"].selectedIndex, 1);
  assert.equal(e["free-layer-list"].children[15].children[1].textContent, "Design");
  assert.match(e.status.textContent, /图11/);
  e["free-layer-list"].children[1].children[1].events.click();
  const promise = e.check.events.click();
  assert.ok(e["editor-model"].disabled);
  chooseEditor(p, 0);
  assert.equal(e["editor-model"].selectedIndex, 1);
  release();
  await promise;
  chooseEditor(p, 0);
  assert.equal(e["editor-model"].selectedIndex, 0);
  assert.equal(e["free-layer-list"].children.length, 10);
  assert.equal(e["free-layer-list"].children[9].children[1].textContent, "Design");
});

test("H3 enables full canvas capture, stores the independent mask and leaves Qwen routing intact", async () => {
  const p = panel(), e = p.elements;
  chooseEditor(p, 1);
  e["operation-reference"].events.click();
  p.ps.decodeResult = async (_, s) => { s.editMask = s.mask; return new Uint8Array(12); };
  e.instruction.value = "替换耳机";
  await e.remove.events.click();
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.captures[0], [true]);
  assert.deepEqual(p.uploads.map(u => u.label), ["original", "reference"]);
  const meta = JSON.parse(p.writes["last-result.json"]);
  assert.equal(meta.masked, true);
  assert.ok(p.writes[meta.maskFile]);
  chooseEditor(p, 0);
  assert.doesNotMatch(e["operation-hint"].textContent, /整图生成/);
});

test("H3 directly opens transfer and background replacement, while temporary restrictions remain visible", async () => {
  let unlock;
  const p = panel({check: () => new Promise(resolve => { unlock = resolve; })});
  const e = p.elements, hidden = id => e[id].classList.contains("hidden");
  const initial = ["group-edit","group-create","group-quality"].map(id => e[id]);
  e["operation-style"].events.click();
  p.choose("series-level", "high");
  const checking = e.check.events.click();
  assert.ok(e["operation-generate"].disabled && !hidden("operation-generate"));
  assert.ok(!hidden("create-choices") && !hidden("style-mode") && hidden("create-heading"));
  unlock();
  await checking;
  e.instruction.value = "新的画面";
  e.instruction.events.input();
  chooseEditor(p, 1);
  assert.ok(hidden("operation-generate") && hidden("background-mode-remove") && hidden("style-mode-create"));
  assert.ok(hidden("tool-body") && !e["model-limit"]);
  assert.equal(e.status.textContent, "就绪");
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs.length,0);
  e["toggle-create"].events.click();
  assert.ok(!hidden("create-heading") && hidden("create-choices") && hidden("style-mode"));
  assert.equal(e["create-heading"].textContent, "风格迁移");
  assert.ok(hidden("series-level") && !hidden("style-section"));
  assert.equal(e.remove.textContent, "风格迁移");
  assert.ok(e["source-layer"].disabled && !hidden("source-section"));
  assert.equal(e.instruction.value, "");
  p.choose("style-mode", "create");
  assert.equal(e["style-mode-transfer"].attributes["aria-pressed"], "true");
  e["operation-cutout"].events.click();
  assert.ok(!hidden("operation-cutout") && hidden("background-section"));
  assert.equal(e["operation-cutout"].textContent, "背景更换");
  assert.equal(e.remove.textContent, "更换背景");
  assert.ok(!e["source-layer"].disabled);
  p.choose("background-mode","remove");
  assert.ok(e["background-mode-replace"].classList.contains("active"));
  assert.deepEqual(e.operation.children, initial);
  chooseEditor(p, 0);
  assert.equal(e["operation-cutout"].textContent, "背景编辑");
  assert.ok(!hidden("background-section") && !hidden("background-mode-remove"));
  e["operation-style"].events.click();
  assert.ok(hidden("create-heading") && !hidden("create-choices") && !hidden("style-mode"));
  assert.ok(!hidden("style-mode-create") && !e["style-mode-create"].disabled);
  p.choose("style-mode", "create");
  assert.ok(!hidden("operation-generate") && !hidden("series-level"));
  assert.ok(e["series-level-high"].disabled && !hidden("series-level-high"));
  assert.equal(e.instruction.value, "新的画面");
  e["clear-instruction"].events.click();
  assert.ok(!e["series-level-high"].disabled && e["series-level-high"].classList.contains("active"));
});
test("reopening in H3 presents one creation tool and keeps transfer bindings on model changes", () => {
  const p = panel({preferences:{"ps7ce.editor.v1":"minimaxh3"}}), e = p.elements;
  const hidden = id => e[id].classList.contains("hidden");
  e["toggle-create"].events.click();
  assert.ok(hidden("create-choices") && hidden("style-mode") && !hidden("style-section"));
  assert.ok(!hidden("create-heading") && !hidden("tool-body"));
  e["style-ref"].events.click();
  p.ps.bindFreeLayer = () => ({documentID:7, layerID:16, name:"Original"});
  e["style-base"].events.click();
  e.instruction.value = "保留构图";
  for (const index of [0,1,0]) {
    chooseEditor(p,index);
    assert.equal(hidden("create-choices"), index === 1);
    assert.equal(hidden("create-heading"), index === 0);
    assert.equal(e["style-ref"].textContent, "Design");
    assert.equal(e["style-base"].textContent, "Original");
    assert.equal(e.instruction.value, "保留构图");
    assert.equal(e.remove.textContent, "风格迁移");
    assert.ok(!hidden("tool-body"));
  }
});
test("switching away from removal never submits replacement or overwrites either draft", async () => {
  const p = panel(), e = p.elements;
  e["operation-cutout"].events.click();
  e.instruction.value = "主体";
  chooseEditor(p,1);
  assert.equal(e["toggle-edit"].attributes["aria-expanded"], "false");
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs.length,0);
  e["toggle-edit"].events.click();
  assert.equal(e.instruction.value, "");
  e.instruction.value = "新背景";
  chooseEditor(p,0);
  assert.equal(e.instruction.value, "新背景");
  p.choose("background-mode","remove");
  assert.equal(e.instruction.value, "主体");
  p.choose("background-mode","replace");
  assert.equal(e.instruction.value, "新背景");
});

test("leaving free editing cannot reopen an unsupported previous mode as another task", async () => {
  const p = panel(), e = p.elements;
  e["operation-style"].events.click();
  e.instruction.value = "系列";
  e["operation-free"].events.click();
  chooseEditor(p, 1);
  e["free-back"].events.click();
  assert.equal(e["toggle-create"].attributes["aria-expanded"], "false");
  await p.panelEvents.keydown(shortcut());
  assert.equal(p.graphs.length, 0);
  e["toggle-create"].events.click();
  assert.equal(e.remove.textContent, "风格迁移");
  assert.equal(e.instruction.value, "");
  chooseEditor(p, 0);
  p.choose("style-mode", "create");
  assert.equal(e.instruction.value, "系列");
});

test("capture precedes connection and uses the original target after a document switch", async () => {
  let current = 7;
  const p = panel({ check: () => { current = 22; } });
  p.ps.capture = async () => ({ ...p.snapshot, documentID:current, reference:null });
  p.elements["toggle-edit"].events.click();
  await p.elements.remove.events.click();
  assert.deepEqual(p.errors, []);
  assert.equal(current, 22);
  assert.equal(p.applied[0].documentID, 7);
  assert.equal(p.uploads.length, 1);
});
test("optional JSON, mask and setting failures never prevent successful placement", async () => {
  for (const issue of ["last-result.json","last-mask.png","settings"]) {
    const p = panel({failFile:issue, failSave:issue === "settings"}), e = p.elements;
    e["operation-free"].events.click();
    p.choose("free-mode","text");
    p.ps.decodeResult = async (_,target) => { target.editMask = target.mask; return new Uint8Array(16); };
    e.instruction.value = "城市";
    await e.remove.events.click();
    assert.equal(p.applied.length, 1, issue);
    assert.match(e.timing.textContent, issue === "settings" ? /设置仅本次生效/ : /诊断未保存/);
    if (issue === "last-result.json") assert.ok(p.writes["pending-generated.png"]);
    if (issue === "last-mask.png") assert.equal(JSON.parse(p.writes["last-result.json"]).maskFile, undefined);
  }
});
test("a missing required image stops placement and shows the generated server filename", async () => {
  const p = panel({failFile:"last-generated.png"}), e = p.elements;
  e["operation-free"].events.click();
  p.choose("free-mode","text");
  e.instruction.value = "城市";
  await e.remove.events.click();
  assert.equal(p.applied.length, 0);
  assert.match(e.timing.textContent, /已生成.*result.png/);
});
test("free references display actual input numbers and leave the prompt verbatim", async () => {
  const p = panel(), e = p.elements;
  chooseEditor(p, 1);
  e["operation-free"].events.click();
  const rows = () => e["free-layer-list"].children;
  rows()[0].children[1].events.click();
  e["free-add"].events.click(); e["free-add"].events.click();
  rows()[2].children[1].events.click();
  assert.deepEqual(rows().map(row => row.children[0].textContent), ["图 1","—","图 2"]);
  e.instruction.value = "保留 <Picture 3> 原文";
  await e.remove.events.click();
  assert.equal(p.graphs[0]["32"].inputs.prompt, e.instruction.value);
  rows()[1].children[1].events.click();
  assert.equal(rows()[2].children[0].textContent, "图 3");
});
test("cancelling during submit targets the acknowledged prompt only once and never places it", async () => {
  const p = panel(), e = p.elements, stopped = [];
  p.Client.prototype.submit = async (_,job) => {
    job.promptID = "provisional";
    await e.cancel.events.click();
    job.promptID = "mine";
  };
  p.Client.prototype.cancel = async id => { stopped.push(id); return true; };
  e["operation-free"].events.click(); p.choose("free-mode","text");
  e.instruction.value = "城市";
  await e.remove.events.click();
  assert.deepEqual(stopped, ["mine"]);
  assert.equal(p.applied.length, 0);
  assert.match(e.status.textContent,/请求停止/);
});
