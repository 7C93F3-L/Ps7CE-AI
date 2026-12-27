"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
function bridge({ changed = false, fail = false } = {}) {
  const events = [], history = [], created = [], reads = [];
  const doc = { id: 7, title: "Test", width: 2, height: 2, mode: "RGB", bitsPerChannel: 8, selection: { bounds: { left: 0, top: 0, right: 2, bottom: 2 } }, activeLayers: [{ id: 12 }], activeHistoryState: { id: changed ? 99 : 4 }, layers: [{ id: 1 }], createLayer: async (_, options) => { events.push("create"); created.push(options); return { id: 8, move: () => events.push("move") }; } };
  const ps = {
    action: { batchPlay: async () => [] },
    app: { documents: [doc], activeDocument: doc },
    constants: { DocumentMode: { RGB: "RGB" }, BitsPerChannelType: { THIRTYTWO: 32 }, LayerKind: { NORMAL: "normal", SMARTOBJECT: "smartObject" }, AnchorPosition: { TOPLEFT: "topLeft" }, BlendMode: { NORMAL: "normal" }, ElementPlacement: { PLACEBEFORE: "before", PLACEAFTER: "after" } },
    core: { executeAsModal: async fn => fn({ hostControl: { suspendHistory: async () => "suspended", resumeHistory: async (_, commit) => history.push(commit), registerAutoCloseDocument: () => {}, unregisterAutoCloseDocument: () => {} } }) },
    imaging: {
      getPixels: async options => {
        reads.push(options);
        const layer = options.layerID !== undefined || options.documentID === 98;
        return { level: 0, sourceBounds: { left: layer ? 1 : 0, top: 0, right: 2, bottom: 2 }, imageData: { width: layer ? 1 : 2, height: 2, components: 3, getData: async () => new Uint8Array(layer ? 6 : 12).fill(layer ? 90 : 30), dispose: () => {} } };
      },
      getSelection: async () => ({ sourceBounds: { left: 0, top: 0, right: 2, bottom: 2 }, imageData: { width: 2, height: 2, components: 1, componentSize: 8, getData: async () => new Uint8Array(4).fill(255), dispose: () => {} } }),
      createImageDataFromBuffer: async (rgba, options) => ({ rgba, options, dispose: () => events.push("dispose") }),
      encodeImageData: async () => "dGVzdA==",
      putPixels: async options => { events.push(options); if (fail) throw new Error("simulated write failure"); }
    }
  };
  const source = { id: 12, name: "Source", visible: true, opacity: 100, blendMode: "normal", bounds: { left: 1, top: 0, right: 2, bottom: 2 } };
  doc.layers = [source, { id: 1, visible: true }]; doc.activeLayers = [source];
  doc.duplicate = async () => {
    const copy = { id: 98, layers: doc.layers.map(layer => ({ ...layer })), closeWithoutSaving: async () => {} };
    ps.app.activeDocument = copy;
    return copy;
  };
  const module = { exports: {} }, filename = path.resolve(__dirname, "../plugin/src/photoshop.js");
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), { module, require: name => name === "photoshop" ? ps : require(path.resolve(path.dirname(filename), name)), Uint8Array, Array, Number, Error }, { filename });
  return { api: module.exports, events, history, doc, created, reads, ps };
}
const snapshot = { documentID: 7, documentWidth: 2, documentHeight: 2, historyID: 4, width: 2, height: 2, crop: { left: 0, top: 0, right: 2, bottom: 2 } };

test("interface font preference can be read without opening a document or modifying Photoshop settings", () => {
  const b = bridge(); b.ps.app.documents = [];
  b.ps.constants.FontSize = { TINY: "tiny", SMALL: "small", MEDIUM: "medium", LARGE: "large" };
  for (const [value, expected] of [["tiny", 12], ["small", 13], ["medium", 15], ["large", 16]]) {
    b.ps.app.preferences = { interface: { get textFontSize() { return value; }, set textFontSize(_) { throw Error("must not modify font preference"); } } };
    assert.equal(b.api.interfaceFontSize(), expected);
  }
  b.ps.app.preferences = { interface: { get textFontSize() { throw Error("unsupported"); } } };
  assert.equal(b.api.interfaceFontSize(), null);
  assert.equal(b.events.length, 0); assert.equal(b.reads.length, 0);
});

test("full-scene relighting still returns a transparent patch outside the local material and shadow mask", async () => {
  const b = bridge(), width = 1024, height = 608, n = width * height;
  const region = require("../plugin/src/placed").relightRegion({ left: 600, top: 100, right: 750, bottom: 500 }, width, height);
  b.ps.app.open = async () => ({ id: 99, width, height, closeWithoutSaving: async () => {} });
  b.ps.imaging.getPixels = async () => ({ sourceBounds: region.crop, imageData: { width, height, components: 3, getData: async () => new Uint8Array(n * 3).fill(80), dispose() {} } });
  const result = await b.api.decodeResult({}, { ...snapshot, ...region, operation: "fusion", subjectPolicy: "harmonize", rgb: new Uint8Array(n * 3).fill(20), contextAlpha: new Uint8Array(n).fill(255), blendRadius: 0 });
  assert.equal(result.length, n * 4);
  // Ground beside the subject must remain available for cast shadows and reflections.
  assert.equal(result[(490 * width + 580) * 4 + 3], 255);
  assert.equal(result[3], 0); assert.equal(result[(300 * width + 650) * 4 + 3], 255);
  assert.equal(result[(607 * width + 1023) * 4 + 3], 0); assert.equal(b.created.length, 0);
});

function artboardBridge(left = 20, top = 5) {
  const b = bridge(), copies = [], commands = [], bounds = { left, top, right: left + 2, bottom: top + 2 };
  const material = { id: 12, name: "Material", visible: true, opacity: 100, blendMode: "normal", bounds: { left: left + 1, top, right: left + 2, bottom: top + 2 } };
  const background = { id: 13, name: "Scene", visible: true, bounds };
  const board = { id: 90, name: "A", kind: "group", visible: true, backgroundType: 1, bounds, layers: [material, background] };
  const other = { id: 91, name: "B", kind: "group", visible: true, backgroundType: 1, bounds: { left: left + 4, top, right: left + 6, bottom: top + 2 }, layers: [{ id: 31, visible: true }] };
  b.doc.width = 40; b.doc.height = 20; b.doc.layers = [other, board]; b.doc.activeLayers = [material]; b.doc.selection.bounds = bounds;
  b.ps.constants.LayerKind.GROUP = "group"; b.ps.constants.ElementPlacement.PLACEINSIDE = "inside";
  b.ps.action.batchPlay = async list => {
    commands.push(...list);
    return list.map(command => {
      const doc = command._target && command._target.some(item => item._ref === "document" && item._id === 98) ? copies[copies.length - 1] : b.doc;
      const id = command._target && command._target.find(item => item._ref === "layer")._id;
      const layer = doc.layers.find(item => item.id === id);
      if (command._obj === "get") return { artboardEnabled: true, artboard: { artboardRect: layer.bounds } };
      if (command._obj === "editArtboardEvent") { assert.equal(doc.id, 98); layer.backgroundType = command.artboard.artboardBackgroundType; return {}; }
      return {};
    });
  };
  b.doc.duplicate = async () => {
    const copy = { id: 98, layers: b.doc.layers.map(item => ({ ...item, id: item.id + 1000, layers: item.layers.map(child => ({ ...child, id: child.id + 1000 })) })), closeWithoutSaving: async () => { copy.closed = true; } };
    copies.push(copy); b.ps.app.activeDocument = copy; return copy;
  };
  b.ps.imaging.getPixels = async options => {
    b.reads.push(options);
    const copy = copies[copies.length - 1]; assert.equal(options.documentID, 98);
    assert.equal(copy.layers[0].visible, false, "other artboard must not contribute to composite");
    const target = copy.layers[1], rgb = new Uint8Array(16), sceneVisible = target.layers[1].visible;
    for (let i = 0; i < 4; i++) {
      rgb[i * 4] = sceneVisible ? 30 : 90;
      rgb[i * 4 + 3] = sceneVisible || target.backgroundType !== 3 || i % 2 ? 255 : 0;
    }
    return { level: 0, sourceBounds: bounds, imageData: { width: 2, height: 2, components: 4, getData: async () => rgb, dispose() {} } };
  };
  b.ps.imaging.getSelection = async options => ({ sourceBounds: options.sourceBounds, imageData: { width: options.sourceBounds.right - options.sourceBounds.left, height: options.sourceBounds.bottom - options.sourceBounds.top, components: 1, componentSize: 8, getData: async () => new Uint8Array((options.sourceBounds.right - options.sourceBounds.left) * (options.sourceBounds.bottom - options.sourceBounds.top)).fill(255), dispose() {} } });
  b.ps.imaging.putLayerMask = async options => b.events.push(options);
  b.doc.createLayer = async () => ({ id: 88, move: async (target, placement) => b.events.push({ moveTarget: target.id, placement }) });
  return { ...b, material, background, board, other, bounds, copies, commands };
}

test("capture rejects selections across boards before reading pixels", async () => {
  const b = artboardBridge();
  b.doc.selection.bounds = { ...b.bounds, right: b.other.bounds.right };
  await assert.rejects(b.api.capturePlacedLayer("fusion"), /当前画板/);
  b.doc.selection.bounds = null; b.doc.activeLayers.push(b.other.layers[0]);
  await assert.rejects(b.api.captureFree("composite"), /同一个画板/);
  assert.equal(b.copies.length, 0);
});

test("all capture paths stay inside one artboard at positive and negative document offsets", async () => {
  for (const left of [20, -8]) {
    for (const source of ["composite", "layer"]) {
      const b = artboardBridge(left, -3);
      const results = [];
      for (const operation of ["remove", "edit", "cutout", "background", "free"]) results.push(await b.api.capture(source, operation));
      results.push(await b.api.captureQuality(source));
      results.push(await b.api.captureGeneration());
      results.push(await b.api.captureUpscale(source, 2, require("../plugin/src/models/seedvr2/model").prepareInput));
      for (const result of results) {
        assert.equal(result.artboard.id, 90);
        assert.ok(result.crop.left >= b.bounds.left && result.crop.right <= b.bounds.right);
        assert.ok(result.crop.top >= b.bounds.top && result.crop.bottom <= b.bounds.bottom);
      }
      for (const copy of b.copies) assert.equal(copy.closed, true);
      assert.equal(b.ps.app.activeDocument, b.doc);
      assert.equal(b.other.visible, true); assert.equal(b.board.backgroundType, 1);
    }
    const b = artboardBridge(left, -3); b.doc.selection.bounds = null;
    for (const result of [await b.api.captureGeneration(), await b.api.captureFree("text"), await b.api.captureQuality("composite"), await b.api.captureFree("composite")]) assert.deepEqual(result.crop, b.bounds);
    b.board.backgroundType = 3; b.background.visible = false;
    for (const source of ["composite", "layer"]) {
      const result = await b.api.capture(source, "outpaint");
      assert.deepEqual(result.crop, b.bounds); assert.equal(result.outpaintInfo.automatic, true);
      assert.deepEqual([...result.mask], [255, 0, 255, 0]);
    }
  }
});

test("fusion and reference replacement isolate board scene and transparent material separately", async () => {
  {
    const b = artboardBridge();
    const result = await b.api.capturePlacedLayer("fusion");
    assert.deepEqual(result.crop, b.bounds); assert.equal(result.artboard.id, 90);
    assert.deepEqual([...result.subjectAlpha], [0, 255, 0, 255]);
    assert.equal(result.rgb[0], 30); assert.equal(b.board.backgroundType, 1);
    assert.equal(b.copies[0].closed, true); assert.equal(b.other.visible, true);
  }
  const b = artboardBridge(); const result = await b.api.captureReference();
  assert.equal(result.artboard.id, 90); assert.equal(result.referenceBinding.layerID, 12);
  assert.deepEqual(result.crop, b.bounds); assert.equal(b.material.visible, true);
  assert.equal(b.copies.length, 2); assert.ok(b.copies.every(copy => copy.closed));
});

test("artboard apply places results inside saved board and hides only its source layers", async () => {
  for (const operation of ["cutout", "reference", "enhance", "free", "outpaint", "generate", "edit", "fusion"]) {
    const b = artboardBridge();
    if (operation === "enhance") b.doc.selection.bounds = null;
    const captured = operation === "cutout" ? await b.api.capture("composite", "cutout")
      : operation === "reference" ? await b.api.captureReference()
      : operation === "enhance" ? await b.api.captureQuality("layer")
      : await b.api.captureGeneration();
    b.doc.activeLayers = [b.other.layers[0]];
    const snap = { ...captured, operation, source: "composite", sourceLayerID: null, foregroundRGB: new Uint8Array(12).fill(30), cutoutAlpha: new Uint8Array(4).fill(255), outpaintRGB: new Uint8Array(12).fill(30), outpaintAlpha: new Uint8Array(4).fill(255), generatedRGB: new Uint8Array(12).fill(30), generatedAlpha: new Uint8Array(4).fill(255) };
    if (operation === "reference") snap.referenceBinding = { documentID: 7, layerID: 12 };
    if (operation === "enhance") { snap.enhanceLayer = true; snap.sourceLayerID = 12; }
    if (operation === "free") snap.sourceLayerID = 12;
    await b.api.applyResult(snap, new Uint8Array(16).fill(255), {});
    const move = b.events.find(item => item.moveTarget); assert.equal(move.moveTarget, 12);
    const write = b.events.find(item => item.targetBounds); assert.deepEqual({ ...write.targetBounds }, { left: captured.crop.left, top: captured.crop.top });
    assert.equal(b.other.visible, true); assert.equal(b.other.layers[0].visible, true); assert.equal(b.board.visible, true);
    assert.equal(b.material.visible, !["cutout", "reference", "enhance"].includes(operation));
    assert.equal(b.background.visible, operation !== "cutout");
    assert.deepEqual(b.history, [true]);
  }
});

test("board copies close on failed transparency reads and reordered boards are located by ID", async () => {
  const b = artboardBridge(), batch = b.ps.action.batchPlay;
  b.ps.action.batchPlay = async list => list.some(item => item._obj === "editArtboardEvent") ? [{ _obj: "error" }] : batch(list);
  await assert.rejects(b.api.capture("layer", "free"), /透明素材/);
  assert.equal(b.copies[0].closed, true); assert.equal(b.ps.app.activeDocument, b.doc); assert.equal(b.other.visible, true);
  const c = artboardBridge(), captured = await c.api.captureGeneration();
  c.doc.layers.reverse();
  c.doc.activeLayers = [c.other.layers[0]];
  c.doc.selection.bounds = c.other.bounds;
  await c.api.applyResult({ ...captured, operation: "edit" }, new Uint8Array(16), {});
  assert.deepEqual(c.history, [true]);
  assert.equal(c.events.find(event => event.moveTarget).moveTarget, c.material.id);
});

test("removed, moved, resized and unreadable boards block writes before creating a layer", async () => {
  for (const change of ["removed", "moved", "resized", "unreadable"]) {
    const b = artboardBridge(), captured = await b.api.captureGeneration();
    if (change === "removed") b.doc.layers.pop();
    if (change === "moved") { b.board.bounds.left++; b.board.bounds.right++; }
    if (change === "resized") b.board.bounds.top--;
    if (change === "unreadable") b.ps.action.batchPlay = async () => [{_obj:"error"}];
    await assert.rejects(b.api.applyResult({ ...captured, operation:"edit" }, new Uint8Array(16), {}), /画板.*结果已保留/);
    assert.deepEqual(b.history, []); assert.equal(b.events.length, 0);
  }
});

test("empty artboard results are inserted inside the saved container", async () => {
  const b = artboardBridge(), captured = await b.api.captureGeneration(); b.board.layers = [];
  await b.api.applyResult({ ...captured, operation: "edit" }, new Uint8Array(16), {});
  assert.equal(b.events.find(item => item.moveTarget).moveTarget, 90);
  assert.equal(b.events.find(item => item.moveTarget).placement, "inside"); assert.equal(b.other.visible, true);
});

test("selection-required operations report missing selections before any pixel read", async () => {
  const b = bridge(); b.doc.selection.bounds = null;
  for (const operation of ["remove","edit","reference"]) {
    await assert.rejects(operation === "reference" ? b.api.captureReference() : b.api.capture("composite", operation),/请先在画布上创建选区，再执行此功能/);
  }
  assert.equal(b.reads.length,0);
  b.ps.app.documents = [];
  await assert.rejects(b.api.captureFree("text"),/打开或新建/);
});

test("background reads the full canvas without selection and keeps current-layer rendering isolated", async () => {
  const b = placedBridge();
  const captured = await b.api.captureBackground("layer");
  assert.equal(captured.operation,"background"); assert.equal(captured.needsExtraction,undefined);
  assert.equal(captured.sourceLayerID,12); assert.equal(captured.width,2); assert.equal(captured.height,2);
  assert.deepEqual([...captured.contextAlpha],[0,255,0,64]);
  assert.equal(b.source.visible,true); assert.equal(b.ps.app.activeDocument,b.doc); assert.equal(b.closed(),true);
});

test("background selection capture respects composite and layer sources and the original soft mask", async () => {
  const b = bridge();
  b.ps.imaging.getSelection = async () => ({ sourceBounds:snapshot.crop,imageData:{width:2,height:2,components:1,componentSize:8,getData:async()=>new Uint8Array([0,255,128,0]),dispose(){} } });
  const captured = await b.api.captureBackground("composite");
  assert.equal(captured.sourceLayerID,null); assert.equal(captured.source,"composite");
  assert.deepEqual([...captured.mask],[0,255,128,0]);
  assert.equal(captured.foregroundRGB.length,12); assert.equal(captured.contextAlpha.length,4);
  const layer = placedBridge(); layer.doc.selection.bounds=snapshot.crop; layer.ps.imaging.getSelection=b.ps.imaging.getSelection;
  const selected = await layer.api.captureBackground("layer");
  assert.deepEqual([...selected.mask],[0,255,128,0]); assert.equal(selected.sourceLayerID,12);
});

test("background returns one normal result layer without hiding source layers or adding masks", async () => {
  for (const failWrite of [false,true]) {
    const b = placedBridge(), writes = [];
    b.ps.imaging.putPixels = async options => { writes.push(options); if(failWrite) throw new Error("write failed"); };
    b.ps.imaging.putLayerMask = async () => { throw new Error("must not write a mask"); };
    const rgba = new Uint8Array(16), result = { ...snapshot, operation:"background",sourceLayerID:12 };
    if(failWrite) {
      await assert.rejects(b.api.applyResult(result,rgba,{}),/write failed/);
      assert.deepEqual(b.history,[false]);
    } else {
      await b.api.applyResult(result,rgba,{});
      assert.equal(b.created.length,1); assert.match(b.created[0].name,/Ps7CE-AI/);
      assert.equal(writes[0].imageData.rgba,rgba); assert.deepEqual(b.history,[true]);
    }
    assert.equal(b.source.visible,true); assert.equal(b.doc.layers[1].visible,true);
  }
});

test("free image edits survive a visibility round trip and return to the document the user switched to", async () => {
  for (const fullCanvas of [true, false]) {
    const b = bridge(), source = b.doc.layers[0], other = {id:55, title:b.doc.title};
    b.doc.selection.bounds = null;
    const captured = await b.api.captureFree("layer", fullCanvas);
    source.visible = false;
    source.visible = true;
    b.doc.activeHistoryState.id += 2;
    const added = {id:17, visible:true};
    b.doc.layers.unshift(added);
    b.doc.activeLayers = [added];
    b.doc.selection.bounds = {left:0,top:0,right:1,bottom:1};
    b.ps.app.documents.push(other);
    b.ps.app.activeDocument = other;
    let anchor;
    b.doc.createLayer = async () => {
      assert.equal(b.ps.app.activeDocument, b.doc);
      return {id:8, move: layer => {anchor=layer;}};
    };
    await b.api.applyResult(captured, new Uint8Array(captured.width*captured.height*(fullCanvas?3:4)).fill(128), {});
    const write = b.events.find(e=>e.targetBounds);
    assert.equal(write.documentID,b.doc.id);
    assert.equal(write.targetBounds.left,captured.crop.left);
    assert.equal(anchor,source);
    assert.equal(source.visible,true);
    assert.equal(added.visible,true);
    assert.equal(b.ps.app.activeDocument,other);
    assert.deepEqual(b.history,[true]);
  }
});
test("missing sources fall back to the top without hiding the replacement layer", async () => {
  for (const operation of ["free","enhance","background","edit"]) {
    const b = bridge({changed:true});
    b.doc.layers.shift();
    let anchor;
    b.doc.createLayer = async () => ({id:8,move: layer=>{anchor=layer;}});
    await b.api.applyResult({...snapshot,operation,source:"layer",sourceLayerID:12,
      enhanceLayer:operation==="enhance"},new Uint8Array(16).fill(255),{});
    assert.equal(anchor,b.doc.layers[0]);
    assert.equal(anchor.visible,true);
    assert.deepEqual(b.history,[true]);
  }
});
test("closed or incompatible target blocks writes even if an identically named document is open", async () => {
  for (const change of ["closed","width","height","mode","bits"]) {
    const b = bridge({changed:true});
    if (change==="closed") b.ps.app.documents=[{...b.doc,id:88}];
    if (change==="width" || change==="height") b.doc[change]++;
    if (change==="mode") b.doc.mode="CMYK";
    if (change==="bits") b.doc.bitsPerChannel=32;
    await assert.rejects(b.api.applyResult(snapshot, new Uint8Array(16), {}), /结果已保留/);
    assert.equal(b.events.length,0); assert.deepEqual(b.history,[]);
  }
});
test("write failure rolls back the entire created layer operation", async () => {
  const b = bridge({ fail: true });
  const other = {id:44};
  b.ps.app.documents.push(other);
  b.ps.app.activeDocument = other;
  await assert.rejects(b.api.applyResult(snapshot, new Uint8Array(16), {}), /simulated/);
  assert.equal(b.ps.app.activeDocument,other);
  assert.deepEqual(b.history, [false]);
  assert.ok(b.events.includes("dispose"));
});
test("successful write targets captured document and origin in one history entry", async () => {
  const b = bridge(), rgba = new Uint8Array(16);
  assert.equal(await b.api.applyResult(snapshot, rgba, {}), 8);
  const write = b.events.find(e => typeof e === "object");
  assert.equal(write.documentID, 7); assert.equal(write.layerID, 8); assert.equal(write.replace, true);
  assert.equal(write.imageData.rgba, rgba);
  assert.deepEqual(b.history, [true]);
});
test("cancelled job never creates a layer", async () => {
  const b = bridge();
  await assert.rejects(b.api.applyResult(snapshot, new Uint8Array(16), { cancelled: true }), /取消/);
  assert.equal(b.events.length, 0);
});
test("current-layer capture uses one explicit layer and preserves its trimmed absolute coordinates", async () => {
  const b = bridge(), result = await b.api.capture("layer");
  assert.equal(b.reads[0].layerID, undefined); assert.equal(b.reads[0].documentID, 98);
  assert.equal(result.sourceLayerID, 12);
  assert.deepEqual([...result.rgb], [255, 255, 255, 90, 90, 90, 255, 255, 255, 90, 90, 90]);
  const composite = await b.api.capture("composite");
  assert.equal(b.reads[1].layerID, undefined);
  assert.ok(composite.rgb.every(v => v === 30));
});
test("ambiguous multiple selected layers fail before any pixels are read", async () => {
  const b = bridge(); b.doc.activeLayers.push({ id: 13 });
  await assert.rejects(b.api.capture("layer"), /一个图层/);
  assert.equal(b.reads.length, 0);
});
test("each edit operation has its own layer name and remains a single undo transaction", async () => {
  for (const [operation, label] of [["edit", "局部修改"], ["reference", "参考图替换"], ["fusion", "图像融合"], ["outpaint", "画布扩展"]]) {
    const b = bridge();
    b.ps.imaging.putLayerMask = async () => {};
    await b.api.applyResult({ ...snapshot, operation, outpaintRGB: new Uint8Array(12), outpaintAlpha: new Uint8Array(4) }, new Uint8Array(16), {});
    assert.equal(b.created[0].name, "Ps7CE-AI · " + label);
    assert.equal(b.events.find(e => typeof e === "object").commandName, "Ps7CE-AI：" + label);
    assert.deepEqual(b.history, [true]);
  }
});
test("outpaint capture reconstructs trimmed transparency and excludes selected opaque original pixels", async () => {
  const b = bridge();
  b.doc.width = 4; b.doc.selection.bounds = { left: 1, top: 0, right: 4, bottom: 2 };
  b.ps.imaging.getSelection = async () => ({ sourceBounds: { left: 0, top: 0, right: 4, bottom: 2 }, imageData: { width: 4, height: 2, components: 1, componentSize: 8, getData: async () => new Uint8Array([0, 255, 255, 255, 0, 255, 255, 255]), dispose: () => {} } });
  const result = await b.api.capture("composite", "outpaint");
  assert.deepEqual([...result.contextAlpha], [255, 255, 0, 0, 255, 255, 0, 0]);
  assert.deepEqual([...result.mask], [0, 0, 255, 255, 0, 0, 255, 255]);
  assert.equal(result.outpaintInfo.protectedPixels, 2);
  assert.equal(result.outpaintInfo.transparencyProtection, true);
  assert.equal(b.reads[0].targetSize, undefined);
});
test("a still-transparent generated margin is rejected rather than stretching trimmed content into the gap", async () => {
  const b = bridge(); let closed = false;
  b.ps.app.open = async () => ({ id: 99, width: 4, height: 2, closeWithoutSaving: () => { closed = true; } });
  const resultSnapshot = { ...snapshot, operation: "outpaint", width: 4, height: 2, rgb: new Uint8Array(24).fill(100), mask: new Uint8Array([0, 0, 255, 255, 0, 0, 255, 255]), blendRadius: 4 };
  await assert.rejects(b.api.decodeResult({}, resultSnapshot), /透明缺口/);
  assert.equal(b.reads[0].applyAlpha, false);
  assert.equal(closed, true);
  assert.equal(b.ps.app.activeDocument.id, 7);
  assert.equal(b.created.length, 0);
});
test("cutout captures the whole image without reading an active selection and keeps unmatted source RGB", async () => {
  const b = bridge(); b.doc.selection.bounds = null;
  b.ps.imaging.getSelection = async () => { throw new Error("must not read selection"); };
  b.ps.imaging.getPixels = async () => ({ level: 0, sourceBounds: { left: 0, top: 0, right: 2, bottom: 2 }, imageData: { width: 2, height: 2, components: 4, getData: async () => new Uint8Array([10, 20, 30, 64, 40, 50, 60, 255, 70, 80, 90, 255, 0, 0, 0, 0]), dispose: () => {} } });
  const result = await b.api.capture("composite", "cutout");
  assert.equal(result.width, 2); assert.equal(result.height, 2);
  assert.deepEqual([...result.foregroundRGB.subarray(0, 3)], [10, 20, 30]);
  assert.notEqual(result.rgb[0], 10);
  assert.deepEqual([...result.contextAlpha], [64, 255, 255, 0]);
  assert.ok(result.mask.every(v => v === 255));
});
test("cutout decoding discards generated RGB and combines only its alpha with original transparency", async () => {
  const b = bridge();
  b.ps.app.open = async () => ({ id: 99, width: 2, height: 2, closeWithoutSaving: () => {} });
  b.ps.imaging.getPixels = async () => ({ sourceBounds: { left: 0, top: 0, right: 2, bottom: 2 }, imageData: { width: 2, height: 2, components: 4, getData: async () => new Uint8Array([200, 200, 200, 0, 200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 0]), dispose: () => {} } });
  const target = { ...snapshot, operation: "cutout", foregroundRGB: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), contextAlpha: new Uint8Array([255, 255, 64, 0]) };
  const rgba = await b.api.decodeResult({}, target);
  assert.deepEqual([...rgba], [0, 0, 0, 0, 4, 5, 6, 255, 7, 8, 9, 64, 0, 0, 0, 0]);
  assert.deepEqual([...target.cutoutAlpha], [0, 255, 64, 0]);
});
test("cutout writes original RGB and an independent editable mask, hiding originals in the same undo entry", async () => {
  const b = bridge(), masks = []; b.doc.layers[0].visible = true;
  b.ps.imaging.putLayerMask = async options => { masks.push(options); };
  const target = { ...await b.api.capture("composite", "cutout"), foregroundRGB: new Uint8Array(12).fill(57), cutoutAlpha: new Uint8Array([0, 255, 128, 0]) };
  await b.api.applyResult(target, new Uint8Array(16), {});
  const pixels = b.events.find(e => typeof e === "object");
  assert.equal(pixels.imageData.rgba, target.foregroundRGB);
  assert.equal(pixels.imageData.options.components, 3);
  assert.equal(masks[0].imageData.rgba, target.cutoutAlpha);
  assert.equal(masks[0].imageData.options.components, 1);
  assert.equal(masks[0].imageData.options.colorSpace, "Grayscale");
  assert.equal(b.doc.layers[0].visible, false);
  assert.equal(b.created[0].name, "Ps7CE-AI · 背景移除");
  assert.deepEqual(b.history, [true]);
});
test("cutout mask write failure rolls back and leaves original layer visibility untouched", async () => {
  const b = bridge(); b.doc.layers[0].visible = true;
  b.ps.imaging.putLayerMask = async () => { throw new Error("mask write failed"); };
  const target = { ...snapshot, operation: "cutout", foregroundRGB: new Uint8Array(12), cutoutAlpha: new Uint8Array([0, 255, 128, 0]) };
  await assert.rejects(b.api.applyResult(target, new Uint8Array(16), {}), /mask write failed/);
  assert.equal(b.doc.layers[0].visible, true);
  assert.deepEqual(b.history, [false]);
});
function placedBridge(fail = false) {
  const b = bridge(), source = { id: 12, name: "Material", visible: true, opacity: 100, blendMode: "normal", bounds: { left: 1, top: 0, right: 2, bottom: 2 } };
  b.doc.layers = [source, { id: 1, visible: true }]; b.doc.activeLayers = [source]; b.doc.selection.bounds = null;
  const copies = [{ id: 120, visible: true }, { id: 10, visible: true }];
  let closed = false;
  b.doc.duplicate = async () => {
    const temporary = { id: 99, layers: copies, closeWithoutSaving: async () => { closed = true; } };
    b.ps.app.activeDocument = temporary;
    return temporary;
  };
  b.ps.imaging.getSelection = async () => { throw new Error("must ignore existing selection"); };
  b.ps.imaging.getPixels = async options => {
    b.reads.push(options);
    if (options.documentID === 99 && fail) throw new Error("isolated render failed");
    const isolated = options.documentID === 99 && copies[0].visible;
    return { level: 0, sourceBounds: { left: isolated ? 1 : 0, top: 0, right: 2, bottom: 2 }, imageData: { width: isolated ? 1 : 2, height: 2, components: isolated ? 4 : 3, getData: async () => isolated ? new Uint8Array([80, 90, 100, 255, 80, 90, 100, 64]) : new Uint8Array(12).fill(30), dispose: () => {} } };
  };
  return { ...b, copies, source, closed: () => closed };
}

function referenceBridge({ fail = false } = {}) {
  const b = bridge(), copies = [], closed = [], disposed = [], visibility = [];
  const ref = { id: 12, name: "Reference", visible: true, bounds: { left: 1, top: 0, right: 2, bottom: 2 } };
  const refDoc = b.doc;
  refDoc.layers = [ref, { id: 1, visible: true }]; refDoc.activeLayers = [ref];
  for (const doc of new Set([b.doc, refDoc])) doc.duplicate = async () => {
    const layers = Array.from(doc.layers, layer => ({ ...layer }));
    const temporary = { id: 90 + copies.length, layers, closeWithoutSaving: async () => closed.push(temporary.id) };
    copies.push(temporary); b.ps.app.activeDocument = temporary; return temporary;
  };
  b.ps.imaging.getPixels = async options => {
    b.reads.push(options);
    const temporary = copies.find(doc => doc.id === options.documentID);
    visibility.push(temporary.layers.map(layer => layer.visible));
    if (fail && copies.length === 2) throw new Error("reference render failed");
    const isolated = !!options.targetSize;
    const bounds = isolated ? { left: 1, top: 0, right: 2, bottom: 2 } : { left: 0, top: 0, right: 2, bottom: 2 };
    return { level: isolated ? 2 : 0, sourceBounds: bounds, imageData: { width: isolated ? 1 : 2, height: 2, components: 4, getData: async () => new Uint8Array(isolated ? [80,90,100,255,80,90,100,64] : [30,30,30,255,30,30,30,255,30,30,30,255,30,30,30,255]), dispose: () => disposed.push(options.documentID) } };
  };
  return { ...b, refDoc, ref, copies, closed, disposed, visibility, binding: { documentID: refDoc.id, layerID: ref.id } };
}

test("reference result hides only the captured reference in the result undo transaction", async () => {
  const b = referenceBridge();
  const captured = await b.api.captureReference();
  assert.equal(captured.referenceBinding.layerID, 12);
  assert.equal(b.ref.visible, true); assert.deepEqual(b.history, []);
  await b.api.applyResult({ ...captured, operation: "reference" }, new Uint8Array(16), {});
  assert.equal(b.ref.visible, false); assert.equal(b.doc.layers[1].visible, true);
  assert.deepEqual(b.history, [true]);
});

test("both editors use the captured reference and mask after visibility, pixel and selection changes", async () => {
  for (const fullCanvas of [false,true]) for (const change of ["hide","show","deleted"]) {
    const b = referenceBridge();
    const captured = await b.api.captureReference(fullCanvas);
    b.doc.activeHistoryState.id++;
    b.ref.visible = change==="show";
    b.ref.bounds.left=0;
    b.doc.selection.bounds=null;
    b.doc.activeLayers=[b.doc.layers[1]];
    if (change==="deleted") b.doc.layers.shift();
    b.ps.imaging.getSelection = b.ps.imaging.getPixels = async () => { throw Error("unexpected re-read"); };
    const masks=[];
    b.ps.imaging.putLayerMask = async options => masks.push(options);
    const model = fullCanvas ? require("../plugin/src/models/minimaxh3/model") : require("../plugin/src/models/qwen21/model");
    const result = await b.api.applyResult({ ...captured, operation:"reference", editMask: fullCanvas ? captured.mask : null },
      new Uint8Array(fullCanvas ? 12 : 16), {model});
    assert.equal(result,8);
    assert.equal(b.ref.visible,change==="show");
    assert.equal(b.doc.layers.at(-1).visible,true);
    if (fullCanvas) assert.equal(masks[0].imageData.rgba,captured.mask);
    assert.deepEqual(b.history,[true]);
    assert.deepEqual(b.visibility,[[false,true],[true,false]]);
    assert.deepEqual(b.closed,[91,90]);
  }
});

test("reference capture excludes reference from destination but renders it separately with its mask", async () => {
  const b = referenceBridge(), captured = await b.api.captureReference();
  assert.deepEqual(b.visibility, [[false, true], [true, false]]);
  assert.equal(b.ref.visible, true); // only the copies changed
  assert.equal(b.ps.app.activeDocument, b.doc);
  assert.deepEqual(b.closed, [91, 90]); assert.deepEqual(b.disposed, [90, 91]);
  assert.ok(captured.rgb.every(value => value === 30));
  assert.ok(captured.mask.every(value => value === 255));
  assert.equal(captured.reference.width, 1); assert.equal(captured.reference.height, 2);
  assert.equal(captured.subjectPolicy, undefined); assert.equal(captured.subjectAlpha, undefined);
  assert.equal(captured.placement, undefined); assert.equal(captured.sourceLayerID, null);
  assert.ok(b.reads[1].targetSize); assert.equal(b.reads[0].targetSize, undefined);
});

test("the selected hidden reference is rendered without changing original visibility", async () => {
  const b = referenceBridge(); b.ref.visible = false;
  await b.api.captureReference();
  assert.deepEqual(b.visibility[0], [false, true]);
  assert.deepEqual(b.visibility[1], [true, false]);
  assert.equal(b.ref.visible, false); assert.equal(b.ps.app.activeDocument, b.doc);
});

test("quality selection reads visible composition, not selected material, and protects semi-transparent edges", async () => {
  const b = bridge();
  b.ps.imaging.getPixels = async options => { b.reads.push(options); return { sourceBounds: snapshot.crop, imageData: { width: 2, height: 2, components: 4, getData: async () => new Uint8Array([30,30,30,255,30,30,30,64,30,30,30,0,30,30,30,255]), dispose() {} } }; };
  const captured = await b.api.captureQuality();
  assert.equal(captured.enhanceLayer, false); assert.equal(captured.sourceLayerID, null);
  assert.equal(b.reads[0].layerID, undefined);
  assert.deepEqual([...captured.mask], [255,0,0,255]);
});
test("whole-layer quality capture renders masks in a copy without changing originals", async () => {
  const b = placedBridge();
  const captured = await b.api.captureQuality();
  assert.equal(captured.enhanceLayer, true); assert.equal(captured.sourceLayerID, 12);
  assert.deepEqual([...captured.contextAlpha], [255,64]);
  assert.deepEqual([...captured.foregroundRGB], [80,90,100,80,90,100]);
  assert.equal(captured.crop.left, 1); assert.equal(captured.width, 1); assert.equal(captured.height, 2);
  assert.equal(b.closed(), true); assert.equal(b.source.visible, true);
  assert.equal(b.doc.layers[1].visible, true); assert.equal(b.ps.app.activeDocument, b.doc);
});
test("whole-layer quality output replaces the source's stack position and visibility in one transaction", async () => {
  const b = bridge(), moves = [];
  const original = b.doc.activeLayers[0]; b.doc.layers.reverse();
  b.doc.selection.bounds = null;
  const captured = await b.api.captureQuality("layer");
  b.doc.createLayer = async () => ({ id: 8, move: async (target, place) => moves.push([target.id, place]) });
  await b.api.applyResult(captured, new Uint8Array(8).fill(255), {});
  assert.deepEqual(moves, [[12, "before"]]); assert.equal(original.visible, false);
  assert.equal(b.doc.layers[0].visible, true); assert.deepEqual(b.history, [true]);
});
test("failed quality write preserves the visible original and rolls back the result", async () => {
  const b = bridge({ fail: true }), original = { id: 12, visible: true }; b.doc.layers = [original];
  await assert.rejects(b.api.applyResult({ ...snapshot, operation: "enhance", enhanceLayer: true, sourceLayerID: 12 }, new Uint8Array(16), {}), /simulated/);
  assert.equal(original.visible, true); assert.deepEqual(b.history, [false]);
});

test("explicit visible-composite quality source processes the canvas without requiring a selected layer", async () => {
  const b = bridge(); b.doc.selection.bounds = null; b.doc.activeLayers = [];
  const captured = await b.api.captureQuality("composite");
  assert.equal(captured.enhanceLayer, false); assert.equal(captured.sourceLayerID, null);
  assert.equal(captured.source, "composite"); assert.equal(captured.width, 2); assert.equal(captured.height, 2);
  assert.ok(captured.mask.every(value => value === 255));
  assert.equal(b.reads[0].documentID, b.doc.id); assert.equal(b.reads[0].layerID, undefined);
});

test("current-layer quality with a selection reads the isolated layer and retains only selected opaque pixels", async () => {
  const b = placedBridge(); b.doc.selection.bounds = snapshot.crop;
  b.ps.imaging.getSelection = async () => ({ sourceBounds: snapshot.crop, imageData: { width: 2, height: 2, components: 1, componentSize: 8, getData: async () => new Uint8Array([255,255,128,255]), dispose() {} } });
  const captured = await b.api.captureQuality("layer");
  assert.equal(captured.enhanceLayer, false); assert.equal(captured.sourceLayerID, 12);
  assert.deepEqual([...captured.mask], [0,255,0,0]);
  assert.equal(b.reads[0].documentID, 99); assert.equal(b.closed(), true);
  assert.equal(b.source.visible, true);
});

test("selected current-layer quality patch stays above its source without hiding it or covering upper layers", async () => {
  const b = bridge(), moves = [], original = { id: 12, visible: true };
  b.doc.layers = [{ id: 1, visible: true }, original];
  b.doc.createLayer = async () => ({ id: 8, move: async (target, place) => moves.push([target.id, place]) });
  await b.api.applyResult({ ...snapshot, operation: "enhance", enhanceLayer: false, sourceLayerID: 12 }, new Uint8Array(16), {});
  assert.deepEqual(moves, [[12, "before"]]); assert.equal(original.visible, true);
  assert.equal(b.doc.layers[0].visible, true); assert.deepEqual(b.history, [true]);
});

test("free text generation captures document coordinates and selection without reading image pixels", async () => {
  const b = bridge(), captured = await b.api.captureFree("text");
  assert.equal(captured.operation, "free"); assert.equal(captured.freeMode, "text");
  assert.equal(captured.source, "text"); assert.equal(captured.width, 2); assert.equal(captured.height, 2);
  assert.equal(b.reads.length, 0);
});
test("free image editing without a selection reads the full visible frame rather than requiring a selection", async () => {
  const b = bridge(); b.doc.selection.bounds = null;
  const captured = await b.api.captureFree("composite");
  assert.equal(captured.freeMode, "image"); assert.equal(captured.sourceLayerID, null);
  assert.equal(captured.width, 2); assert.equal(captured.height, 2);
  assert.ok(captured.mask.every(v => v === 255));
});
test("free current-layer capture isolates masks without imposing fusion or quality preservation modes", async () => {
  const b = placedBridge(), captured = await b.api.captureFree("layer");
  assert.equal(captured.width, 1); assert.equal(captured.height, 2); assert.equal(captured.crop.left, 1);
  assert.deepEqual([...captured.contextAlpha], [255,64]);
  assert.deepEqual([...captured.foregroundRGB], [80,90,100,80,90,100]);
  assert.equal(captured.subjectPolicy, undefined); assert.equal(captured.enhanceLayer, undefined);
  assert.equal(b.source.visible, true); assert.equal(b.closed(), true); assert.equal(b.ps.app.activeDocument, b.doc);
});
test("free decoder accepts ordinary opaque RGB output and keeps the selected coordinates", async () => {
  const b = bridge(); b.ps.app.open = async () => ({ id: 99, width: 2, height: 2, closeWithoutSaving: async () => {} });
  const patch = await b.api.decodeResult({}, { ...snapshot, operation: "free", mask: new Uint8Array([0,255,128,0]) });
  assert.deepEqual([...patch].filter((_, i) => i % 4 === 3), [0,255,128,0]);
  assert.equal(b.reads[0].applyAlpha, false);
  assert.equal(b.ps.app.activeDocument, b.doc);
});

test("failed reference rendering closes both copies and preserves original visibility", async () => {
  const b = referenceBridge({ fail: true });
  await assert.rejects(b.api.captureReference(), /reference render failed/);
  assert.deepEqual(b.closed, [91, 90]); assert.equal(b.ref.visible, true);
  assert.equal(b.ps.app.activeDocument, b.doc); assert.equal(b.created.length, 0);
});

test("ambiguous, nested, missing-selection and clipped references fail before reading", async () => {
  const b = referenceBridge();
  b.doc.activeLayers = [];
  await assert.rejects(b.api.captureReference(), /一个参考/);
  b.doc.activeLayers = [b.ref, { id: 2 }];
  await assert.rejects(b.api.captureReference(), /一个参考/);
  b.doc.activeLayers = [{ id: 999 }];
  await assert.rejects(b.api.captureReference(), /组外/);
  b.doc.activeLayers = [b.ref]; b.ref.isClippingMask = true;
  await assert.rejects(b.api.captureReference(), /剪贴/);
  b.ref.isClippingMask = false;
  b.doc.selection.bounds = null;
  await assert.rejects(b.api.captureReference(), /创建选区/);
  b.doc.selection.bounds = snapshot.crop; b.ref.bounds.left = -1;
  await assert.rejects(b.api.captureReference(), /超出画布/);
  assert.equal(b.reads.length, 0); assert.equal(b.copies.length, 0);
  await assert.rejects(b.api.capturePlacedLayer("reference"), /设置无效/);
});

test("failed reference output does not hide the selected reference", async () => {
  const b = referenceBridge(), captured = await b.api.captureReference();
  b.ps.imaging.putPixels = async () => { throw new Error("reference write failed"); };
  await assert.rejects(b.api.applyResult({ ...captured, operation: "reference" }, new Uint8Array(16), {}), /reference write failed/);
  assert.equal(b.ref.visible, true); assert.deepEqual(b.history, [false]);
});

test("automatic outpaint reads the full canvas without a selection and protects every original pixel", async () => {
  for (const source of ["composite", "layer"]) {
    const b = bridge(); b.doc.selection.bounds = null; b.doc.width = 4;
    b.ps.imaging.getSelection = async () => { throw new Error("auto outpaint must not read selection"); };
    const result = await b.api.capture(source, "outpaint");
    const expected = source === "composite" ? [0,0,255,255,0,0,255,255] : [255,0,255,255,255,0,255,255];
    assert.deepEqual([...result.mask], expected);
    assert.equal(result.outpaintInfo.automatic, true);
    assert.equal(b.reads[0].layerID, undefined);
    assert.equal(b.reads[0].documentID, source === "layer" ? 98 : b.doc.id);
    assert.deepEqual(result.crop, { left: 0, top: 0, right: 4, bottom: 2 });
  }
  const b = bridge(); b.doc.selection.bounds = null;
  await assert.rejects(b.api.capture("composite", "outpaint"), /四周没有透明/);
});
test("automatic and two-sided selected outpaint keep a trimmed portrait at the same canvas coordinates", async () => {
  for(const selected of [false,true]) {
    const b=bridge();b.doc.width=12;b.doc.height=8;
    b.doc.selection.bounds=selected?{left:0,top:0,right:12,bottom:8}:null;
    const mask=new Uint8Array(96);
    for(let y=0;y<8;y++)for(let x=0;x<12;x++)if(x<4||x>=8)mask[y*12+x]=255;
    b.ps.imaging.getPixels=async()=>({level:0,sourceBounds:{left:4,top:0,right:8,bottom:8},imageData:{width:4,height:8,components:3,getData:async()=>new Uint8Array(96).fill(80),dispose(){}}});
    b.ps.imaging.getSelection=async()=>{
      assert.equal(selected,true);
      return {sourceBounds:{left:0,top:0,right:12,bottom:8},imageData:{width:12,height:8,components:1,componentSize:8,getData:async()=>mask,dispose(){}}};
    };
    const result=await b.api.capture("composite","outpaint");
    assert.deepEqual(result.mask,mask);assert.equal(result.outpaintInfo.automatic,!selected);
    assert.deepEqual(result.crop,{left:0,top:0,right:12,bottom:8});
    assert.equal(result.rgb[(3*12+4)*3],80);assert.equal(result.contextAlpha[3*12+4],255);
  }
});
test("placed capture reads composed scene and isolated rendered material without changing source visibility or reading selection", async () => {
  const b = placedBridge(), captured = await b.api.capturePlacedLayer("fusion");
  assert.equal(captured.sourceLayerID, 12); assert.equal(captured.subjectPolicy, "harmonize");
  assert.equal(captured.reference.name, "Material");
  assert.deepEqual([...captured.subjectAlpha], [0, 255, 0, 64]);
  assert.ok(captured.rgb.every(value => value === 30));
  assert.equal(b.reads[0].documentID, 7); assert.equal(b.reads[1].documentID, 99);
  assert.equal(b.reads[1].layerID, undefined);
  assert.equal(b.copies[1].visible, false); assert.equal(b.doc.layers[1].visible, true);
  assert.equal(b.closed(), true); assert.equal(b.ps.app.activeDocument, b.doc);
  assert.equal(b.doc.activeHistoryState.id, 4); assert.equal(b.created.length, 0);
});
test("fusion returns the full local background rather than source-pixel protection", async () => {
  const b = placedBridge(), captured = await b.api.capturePlacedLayer("fusion");
  assert.equal(captured.subjectPolicy, "harmonize");
  b.ps.app.open = async () => ({ id: 101, width: 2, height: 2, closeWithoutSaving: async () => {} });
  const result = await b.api.decodeResult({}, { ...captured, operation: "fusion", blendRadius: 0 });
  assert.deepEqual([...result].filter((_, i) => i % 4 === 3), [255, 255, 255, 255]);
  assert.equal(captured.shadowOnly, undefined);
});
test("failed isolated rendering closes the temporary document and restores original", async () => {
  const b = placedBridge(true);
  await assert.rejects(b.api.capturePlacedLayer("fusion"), /isolated render failed/);
  assert.equal(b.closed(), true); assert.equal(b.ps.app.activeDocument, b.doc);
  assert.equal(b.doc.layers[1].visible, true);
});
test("placed capture rejects hidden, multiple or nested materials before duplicating", async () => {
  const b = placedBridge(); b.source.visible = false;
  await assert.rejects(b.api.capturePlacedLayer("fusion"), /可见/);
  b.source.visible = true; b.doc.activeLayers.push({ id: 22 });
  await assert.rejects(b.api.capturePlacedLayer("fusion"), /只选中一个/);
  b.doc.activeLayers = [{ id: 33 }];
  await assert.rejects(b.api.capturePlacedLayer("fusion"), /组外/);
  assert.equal(b.reads.length, 0);
});
test("reference decode applies the target selection without protecting reference-layer pixels", async () => {
  const b = bridge(); b.ps.app.open = async () => ({ id: 99, width:2, height:2, closeWithoutSaving: async () => {} });
  const target = { ...snapshot, operation: "reference", rgb: new Uint8Array(12), mask: new Uint8Array([0, 255, 128, 0]), blendRadius: 0 };
  const protectedPatch = await b.api.decodeResult({}, target);
  assert.deepEqual([...protectedPatch].filter((_, i) => i % 4 === 3), [0, 255, 128, 0]);
});
test("independent generation reads selection coordinates but never reads document pixels", async () => {
  const b = bridge(); b.ps.imaging.getPixels = async () => { throw new Error("must not read pixels"); };
  const result = await b.api.captureGeneration();
  assert.equal(result.width, 2); assert.equal(result.height, 2);
  assert.equal(result.environment, undefined); assert.equal(result.operation, "generate");
  assert.ok(result.mask.every(value => value === 255));
  b.doc.selection.bounds = null;
  b.ps.imaging.getSelection = async () => { throw new Error("no selection"); };
  assert.equal((await b.api.captureGeneration()).width, 2);
});
test("generated asset decoding restores trimmed absolute bounds and retains genuine alpha", async () => {
  const b = bridge(); b.ps.app.open = async () => ({ id: 99, width: 4, height: 2, closeWithoutSaving: async () => {} });
  const target = { ...snapshot, width: 4, height: 2, operation: "generate", mask: new Uint8Array([255, 255, 64, 0, 255, 255, 64, 0]) };
  const rgba = await b.api.decodeResult({}, target);
  assert.deepEqual([...target.generatedAlpha], [255, 255, 0, 0, 255, 255, 0, 0]);
  assert.equal(rgba.length, 32); assert.equal(target.generatedRGB.length, 24);
  assert.equal(b.reads[0].applyAlpha, false);
  assert.equal(b.ps.app.activeDocument.id, 7);
});
test("generated assets write native RGBA without a layer mask or hiding the original scene", async () => {
  const b = bridge(), masks = []; b.doc.layers[0].visible = true;
  b.ps.imaging.putLayerMask = async options => masks.push(options);
  const target = { ...snapshot, operation: "generate", generatedRGB: new Uint8Array(12).fill(80), generatedAlpha: new Uint8Array([0, 255, 64, 0]) };
  await b.api.applyResult(target, new Uint8Array(16), {});
  assert.equal(b.doc.layers[0].visible, true); assert.equal(b.created[0].name, "Ps7CE-AI · 文生素材");
  assert.equal(masks.length, 0);
  const write = b.events.find(e => typeof e === "object");
  assert.equal(write.imageData.options.components, 4);
  assert.deepEqual([...write.imageData.rgba], [0,0,0,0,80,80,80,255,80,80,80,64,0,0,0,0]);
  assert.deepEqual(b.history, [true]);
});
function sourceCases() {
  return [
    ["remove", b => b.api.capture("layer", "remove"), true],
    ["edit", b => b.api.capture("layer", "edit"), true],
    ["outpaint", b => b.api.capture("layer", "outpaint"), false],
    ["cutout", b => b.api.capture("layer", "cutout"), false],
    ["free", b => b.api.captureFree("layer"), false],
    ["background", b => b.api.captureBackground("layer"), false],
    ["enhance", b => b.api.captureQuality("layer"), false]
  ];
}

test("all shared current-layer readers isolate the same rendered source and restore originals", async () => {
  for (const [name, capture, selection] of sourceCases()) {
    const b = placedBridge();
    b.source.visible = false; // Reading the selected hidden source must not reveal the original.
    if (selection) {
      b.doc.selection.bounds = snapshot.crop;
      b.ps.imaging.getSelection = async () => ({ sourceBounds: snapshot.crop, imageData: { width: 2, height: 2, components: 1, componentSize: 8, getData: async () => new Uint8Array(4).fill(255), dispose() {} } });
    }
    const result = await capture(b);
    assert.equal(b.reads.length, 1, name);
    assert.equal(b.reads[0].documentID, 99, name);
    assert.equal(b.reads[0].layerID, undefined, name);
    assert.equal(b.reads[0].targetSize, undefined, name);
    assert.deepEqual(b.copies.map(layer => layer.visible), [true, false], name);
    assert.equal(b.source.visible, false, name); assert.equal(b.doc.layers[1].visible, true, name);
    assert.equal(b.closed(), true, name); assert.equal(b.ps.app.activeDocument, b.doc, name);
    assert.equal(result.layerRead, "isolated-render", name);
    assert.equal(result.sourceLayerID, 12, name);
    if (result.contextAlpha) assert.deepEqual([...result.contextAlpha], name === "free" || name === "enhance" ? [255,64] : [0,255,0,64], name);
  }
});

test("all shared current-layer readers close copies on failure without touching source visibility", async () => {
  for (const [name, capture, selection] of sourceCases()) {
    const b = placedBridge(true);
    if (selection) b.doc.selection.bounds = snapshot.crop;
    await assert.rejects(capture(b), /isolated render failed/, name);
    assert.equal(b.closed(), true, name); assert.equal(b.ps.app.activeDocument, b.doc, name);
    assert.equal(b.source.visible, true, name); assert.equal(b.doc.layers[1].visible, true, name);
  }
});

test("nested and clipped current layers have a clear shared reminder before pixels or copies", async () => {
  for (const kind of ["nested", "clipped"]) for (const [name, capture, selection] of sourceCases()) {
    const b = placedBridge();
    if (selection) b.doc.selection.bounds = snapshot.crop;
    if (kind === "nested") b.doc.layers = [{ id: 55, layers: [b.source] }];
    else b.source.isClippingMask = true;
    let copies = 0; b.doc.duplicate = async () => { copies++; throw new Error("unexpected copy"); };
    await assert.rejects(capture(b), /组外的独立图层/, name);
    assert.equal(copies, 0, name); assert.equal(b.reads.length, 0, name);
  }
});

test("all shared visible readers use original composition without needing an active layer or copies", async () => {
  for (const name of ["remove", "edit", "outpaint", "cutout", "free", "background", "enhance"]) {
    const b = bridge(); b.doc.activeLayers = [];
    b.doc.duplicate = async () => { throw new Error("visible source must not duplicate"); };
    if (name === "outpaint") { b.doc.width = 4; b.doc.selection.bounds = null; }
    const result = name === "enhance" ? await b.api.captureQuality("composite") : name === "free" ? await b.api.captureFree("composite") : name === "background" ? await b.api.captureBackground("composite") : await b.api.capture("composite", name);
    assert.equal(result.sourceLayerID, null, name); assert.equal(result.layerRead, "visible-composite", name);
    assert.equal(b.reads.length, 1, name); assert.equal(b.reads[0].documentID, 7, name);
    assert.equal(b.reads[0].layerID, undefined, name);
  }
});

test("an empty isolated source and changed copy structure fail clearly and close temporary documents", async () => {
  const b = placedBridge();
  b.ps.imaging.getPixels = async () => ({ sourceBounds: snapshot.crop, imageData: { width:2,height:2,components:4,getData:async()=>new Uint8Array(16),dispose(){} } });
  await assert.rejects(b.api.capture("layer", "cutout"), /没有可见像素/);
  assert.equal(b.closed(), true); assert.equal(b.ps.app.activeDocument, b.doc);
  const c = placedBridge(); c.copies.pop();
  await assert.rejects(c.api.capture("layer", "cutout"), /图层结构不一致/);
  assert.equal(c.closed(), true); assert.equal(c.ps.app.activeDocument, c.doc); assert.equal(c.reads.length, 0);
});

test("current-layer results stay above their source and preserve upper layers and partial-edit originals", async () => {
  for (const operation of ["remove", "edit", "outpaint", "free", "background", "cutout"]) {
    const b = bridge(), moves = [], original = b.doc.activeLayers[0], upper = { id: 33, visible: true };
    b.doc.layers.unshift(upper);
    b.doc.createLayer = async () => ({ id: 8, move: async (target, place) => moves.push([target.id, place]) });
    b.ps.imaging.putLayerMask = async () => {};
    await b.api.applyResult({ ...await b.api.capture("layer", "cutout"), source: "layer", sourceLayerID: 12, operation, foregroundRGB: new Uint8Array(12), cutoutAlpha: new Uint8Array(4).fill(255), outpaintRGB: new Uint8Array(12), outpaintAlpha: new Uint8Array(4) }, new Uint8Array(16).fill(255), {});
    assert.deepEqual(moves, [[12, "before"]], operation);
    assert.equal(upper.visible, true, operation); assert.equal(b.doc.layers[2].visible, true, operation);
    assert.equal(original.visible, operation !== "cutout", operation); assert.deepEqual(b.history, [true], operation);
  }
});

test("opaque free/background results keep the original visible", async () => {
  for (const operation of ["free", "background"]) for (const fail of [false, true]) {
    const b = bridge({ fail }), original = b.doc.activeLayers[0]; b.doc.selection.bounds = null;
    const result = operation === "free" ? await b.api.captureFree("layer") : await b.api.captureBackground("layer");
    if (fail) await assert.rejects(b.api.applyResult(result, new Uint8Array(result.width * result.height * 4).fill(255), {}), /simulated/);
    else await b.api.applyResult(result, new Uint8Array(result.width * result.height * 4).fill(255), {});
    assert.equal(original.visible, true); assert.equal(b.doc.layers[1].visible, true);
    assert.deepEqual(b.history, [!fail]);
  }
});

test("generated assets go on top even when a source layer is recorded", async () => {
  const b = bridge(), moves = [], reference = b.doc.activeLayers[0], upper = { id:33, visible:true };
  b.doc.layers.unshift(upper);
  b.doc.createLayer = async () => ({ id:8,move:async(target,place)=>moves.push([target.id,place]) });
  b.ps.imaging.putLayerMask = async () => {};
  await b.api.applyResult({ ...snapshot, operation:"generate", source:"layer", sourceLayerID:12, generatedRGB:new Uint8Array(12),generatedAlpha:new Uint8Array(4).fill(255) }, new Uint8Array(16), {});
  assert.deepEqual(moves, [[33,"before"]]); assert.equal(reference.visible,true); assert.equal(upper.visible,true);
});


test("outpaint decoder retains generated RGB under an editable overlap mask at the original coordinates", async () => {
  const b=bridge(); b.ps.app.open=async()=>({id:99,width:2,height:2,closeWithoutSaving:async()=>{}});
  const target={...snapshot,operation:"outpaint",rgb:new Uint8Array(12).fill(100),mask:new Uint8Array([0,255,0,255]),contextAlpha:new Uint8Array([255,0,255,0]),blendRadius:4,outpaintInfo:{automatic:true}};
  const rgba=await b.api.decodeResult({},target);
  assert.equal(target.outpaintRGB.length,12); assert.ok(target.outpaintRGB.every(v=>v===30));
  assert.equal(target.outpaintAlpha[1],255); assert.equal(target.outpaintAlpha[3],255);
  assert.ok(target.outpaintAlpha[0]>0 && target.outpaintAlpha[0]<255);
  assert.equal(rgba[3],target.outpaintAlpha[0]);
  assert.equal(target.outpaintInfo.editableMask,true); assert.equal(target.outpaintInfo.overlap,8);
  assert.deepEqual([...target.mask],[0,255,0,255]); assert.equal(b.ps.app.activeDocument,b.doc);
});

test("outpaint writes full RGB and a separate editable mask in one undo and preserves its source", async () => {
  for(const failMask of [false,true]) {
    const b=bridge(),original=b.doc.activeLayers[0],masks=[];
    b.ps.imaging.putLayerMask=async options=>{masks.push(options);if(failMask)throw new Error("overlap mask failed");};
    const target={...snapshot,source:"layer",sourceLayerID:12,operation:"outpaint",outpaintRGB:new Uint8Array(12).fill(87),outpaintAlpha:new Uint8Array([0,128,255,255])};
    if(failMask) await assert.rejects(b.api.applyResult(target,new Uint8Array(16),{}),/overlap mask failed/);
    else await b.api.applyResult(target,new Uint8Array(16),{});
    const write=b.events.find(e=>typeof e==="object");
    assert.equal(write.imageData.rgba,target.outpaintRGB); assert.equal(write.imageData.options.components,3);
    assert.equal(masks[0].imageData.rgba,target.outpaintAlpha); assert.equal(masks[0].imageData.options.components,1);
    assert.deepEqual({...masks[0].targetBounds},{left:0,top:0});
    assert.equal(original.visible,true); assert.equal(b.doc.layers[1].visible,true);
    assert.deepEqual(b.history,[!failMask]);
  }
});


test("opaque task decoders inspect alpha and reject the transparent-white failure before any layer writes", async () => {
  for(const operation of ["remove","edit","reference","fusion","enhance"]) {
    const b=bridge();let closed=false,disposed=false;
    b.ps.app.open=async()=>({id:99,width:2,height:2,closeWithoutSaving:async()=>{closed=true;}});
    b.ps.imaging.getPixels=async options=>{b.reads.push(options);return {sourceBounds:snapshot.crop,imageData:{width:2,height:2,components:4,getData:async()=>new Uint8Array([110,60,170,0,110,60,170,1,110,60,170,4,110,60,170,2]),dispose:()=>{disposed=true;}}};};
    const target={...snapshot,operation,rgb:new Uint8Array(12),mask:new Uint8Array(4).fill(255)};
    await assert.rejects(b.api.decodeResult({},target),/异常透明.*白块/,operation);
    assert.equal(b.reads[0].applyAlpha,false,operation);assert.equal(closed,true,operation);assert.equal(disposed,true,operation);
    assert.equal(b.ps.app.activeDocument,b.doc,operation);assert.equal(b.created.length,0,operation);
  }
});


test("native generated transparency retains soft selection alpha exactly once",async()=>{
  const b=bridge();let maskWrites=0;
  b.ps.app.open=async()=>({id:99,width:2,height:2,closeWithoutSaving:async()=>{}});
  b.ps.imaging.getPixels=async()=>({sourceBounds:snapshot.crop,imageData:{width:2,height:2,components:4,getData:async()=>new Uint8Array([255,0,255,0,40,80,120,200,60,90,120,100,80,90,100,255]),dispose(){}}});
  b.ps.imaging.putLayerMask=async()=>{maskWrites++;};
  const target={...snapshot,operation:"generate",mask:new Uint8Array([255,128,255,0])};
  const rgba=await b.api.decodeResult({},target);
  assert.deepEqual([...target.generatedAlpha],[0,100,100,0]);
  await b.api.applyResult(target,rgba,{});
  const write=b.events.find(e=>typeof e==="object");
  assert.deepEqual([...write.imageData.rgba], [...rgba]);assert.equal(maskWrites,0);
  assert.deepEqual([...write.imageData.rgba].filter((_,i)=>i%4===3),[0,100,100,0]);
});

test("text assets retain native alpha and roll back failed pixel writes",async()=>{
  for(const fail of [false,true]){
    const b=bridge({fail}),alpha=new Uint8Array([0,64,255,0]),rgb=new Uint8Array(12).fill(80);
    b.ps.imaging.putLayerMask=async()=>{throw Error("generation must not write masks");};
    const target={...snapshot,operation:"generate",generatedRGB:rgb,generatedAlpha:alpha};
    if(fail)await assert.rejects(b.api.applyResult(target,new Uint8Array(16),{}),/simulated/);
    else await b.api.applyResult(target,new Uint8Array(16),{});
    const write=b.events.find(e=>typeof e==="object");
    assert.equal(write.imageData.options.components,4);assert.equal(write.imageData.rgba[7],64);assert.equal(write.imageData.rgba[11],255);
    assert.equal(write.imageData.rgba[4],80);assert.equal(write.imageData.rgba[0],0);
    assert.equal(b.doc.layers[0].visible,true);assert.deepEqual(b.history,[!fail]);assert.ok(b.events.includes("dispose"));
  }
});


function upscaleBridge({failScale=false,width=4,height=4}={}){
 const b=bridge(),closed=[],calls=[],originals=[...b.doc.layers],frame={left:10,top:20,width:4,height:4};let resultDoc;
 const temporary={id:99,width,height,closeWithoutSaving:async()=>{closed.push(99);},duplicate:async title=>{resultDoc={id:101,title,closeWithoutSaving:async()=>{closed.push(101);}};b.ps.app.documents.push(resultDoc);b.ps.app.activeDocument=resultDoc;return resultDoc;}};
 b.ps.app.open=async()=>{b.ps.app.activeDocument=temporary;return temporary;};
 const layer={id:88,kind:"smartObject",scale:async(x,y)=>{calls.push(["scale",x,y]);if(failScale)throw Error("transform failed");frame.width*=x/100;frame.height*=y/100;},translate:async(x,y)=>{calls.push(["translate",x,y]);frame.left+=x;frame.top+=y;},move:async(target,placement)=>calls.push(["move",target.id,placement])};
 b.ps.action.batchPlay=async actions=>{const a=actions[0];calls.push(a._obj);if(a._obj==="placeEvent"){b.doc.activeLayers=[layer];b.doc.layers.unshift(layer);return [{}];}return [{smartObjectMore:{transform:[frame.left,frame.top,frame.left+frame.width,frame.top,frame.left+frame.width,frame.top+frame.height,frame.left,frame.top+frame.height]}}];};
 return {...b,closed,calls,originals,frame,get resultDoc(){return resultDoc;}};
}
const upscaleSnapshot={...snapshot,operation:"upscale",source:"layer",sourceLayerID:12,target:{width:4,height:4},factor:2,documentName:"test.png",hasSelection:false};
test("upscale opens an unsaved duplicated document at actual dimensions without touching the source",async()=>{
 const b=upscaleBridge();const result=await b.api.applyUpscale({},upscaleSnapshot,{},"document");
 assert.equal(result.documentID,101);assert.equal(b.ps.app.activeDocument.id,101);assert.equal(b.resultDoc.title,"test · 2×");assert.deepEqual(b.closed,[99]);assert.deepEqual(b.history,[]);assert.equal(b.originals[0].visible,true);
});

test("upscale smart object placement targets saved board and never hides other artboards", async () => {
  const b = upscaleBridge(), a = { id: 90, kind: "group", layers: b.originals }, other = { id: 91, visible: true, layers: [{ id: 31, visible: true }] };
  b.doc.layers = [other, a]; b.doc.activeLayers = [other.layers[0]];
  const scope = { id: 90, path: [1], bounds: { left: -8, top: 5, right: -6, bottom: 7 } };
  const batch = b.ps.action.batchPlay;
  b.ps.action.batchPlay = async commands => commands[0]._obj==="get" && !commands[0]._target[0]._property
    ? [{artboardEnabled:true,artboard:{artboardRect:scope.bounds}}] : batch(commands);
  await b.api.applyUpscale({}, { ...upscaleSnapshot, artboard: scope, crop: scope.bounds, source: "composite", sourceLayerID: null }, {}, "place", "token");
  assert.ok(b.calls.indexOf("select") < b.calls.indexOf("placeEvent"));
  assert.deepEqual([b.frame.left, b.frame.top, b.frame.width, b.frame.height], [-8, 5, 2, 2]);
  assert.equal(other.visible, true); assert.equal(other.layers[0].visible, true);
  assert.ok(b.originals.every(layer => layer.visible));
  assert.ok(b.calls.some(call => Array.isArray(call) && call[0] === "move" && call[1] === 12));
});
test("upscale smart object restores the original display frame and retains high-resolution embedded pixels",async()=>{
 const b=upscaleBridge(); b.doc.selection.bounds=null; b.doc.activeLayers[0].bounds=snapshot.crop;
 const captured=await b.api.captureUpscale("layer",2,require("../plugin/src/models/seedvr2/model").prepareInput);
 const result=await b.api.applyUpscale({},captured,{},"place","session-token");
 assert.equal(result.layerID,88);assert.deepEqual(b.frame,{left:0,top:0,width:2,height:2});assert.deepEqual(b.calls.filter(Array.isArray),[["scale",50,50],["translate",-10,-20],["move",12,"before"]]);
 assert.equal(b.originals[0].visible,false);assert.equal(b.originals[1].visible,true);assert.deepEqual(b.history,[true]);assert.deepEqual(b.closed,[99]);
});
test("composite cutout and in-place upscale never hide newly added layers", async () => {
  for (const upscale of [false,true]) {
    const b=upscaleBridge();
    b.doc.selection.bounds=null;
    const captured=upscale
      ? await b.api.captureUpscale("composite",2,require("../plugin/src/models/seedvr2/model").prepareInput)
      : await b.api.capture("composite","cutout");
    const added={id:65,visible:true};
    b.doc.layers.unshift(added);
    b.doc.activeHistoryState.id++;
    if (upscale) await b.api.applyUpscale({},captured,{},"place","token");
    else {
      b.ps.imaging.putLayerMask=async()=>{};
      await b.api.applyResult({...captured,cutoutAlpha:new Uint8Array(4).fill(255)},new Uint8Array(16),{});
    }
    assert.equal(added.visible,true);
    assert.ok(b.originals.every(layer=>layer.visible));
    assert.deepEqual(b.history,[true]);
  }
});
test("composite upscale keeps the layer stack with or without a selection",async()=>{
 for(const selected of[true,false]){const b=upscaleBridge();await b.api.applyUpscale({},{...upscaleSnapshot,source:"composite",sourceLayerID:null,hasSelection:selected},{},"place","token");assert.ok(b.originals.every(layer=>layer.visible));}
});
test("upscale accepts changed history, protects canvas size and rolls back failed transforms",async()=>{
 const changed=upscaleBridge();changed.doc.activeHistoryState.id=99;
 await changed.api.applyUpscale({},upscaleSnapshot,{},"place","token");
 assert.deepEqual(changed.history,[true]);
 const resized=upscaleBridge();resized.doc.width++;
 await assert.rejects(resized.api.applyUpscale({},upscaleSnapshot,{},"place","token"),/画布尺寸/);
 assert.equal(resized.calls.length,0);assert.equal(resized.closed.length,0);
 const failed=upscaleBridge({failScale:true});await assert.rejects(failed.api.applyUpscale({},upscaleSnapshot,{},"place","token"),/transform failed/);assert.deepEqual(failed.history,[false]);assert.equal(failed.originals[0].visible,true);assert.equal(failed.ps.app.activeDocument,failed.doc);
});
test("upscale cleans rejected or cancelled result documents without modifying the original",async()=>{
 const b=upscaleBridge({width:6});await assert.rejects(b.api.applyUpscale({},upscaleSnapshot,{},"document"),/尺寸/);assert.deepEqual(b.closed,[99]);assert.equal(b.ps.app.activeDocument,b.doc);
 const c=upscaleBridge();await assert.rejects(c.api.applyUpscale({},upscaleSnapshot,{cancelled:true},"document"),/取消/);assert.deepEqual(c.closed,[]);
});

test("bound free inputs read current layer pixels and restore selection on success and failure", async () => {
  for (const fail of [false,true]) {
    const b = placedBridge(fail);
    let modalDepth = 0, activeDocument = b.doc;
    const modal = b.ps.core.executeAsModal;
    b.ps.core.executeAsModal = async (...args) => {
      modalDepth++;
      try { return await modal(...args); } finally { modalDepth--; }
    };
    Object.defineProperty(b.ps.app, "activeDocument", {
      get: () => activeDocument,
      set: doc => { assert.ok(modalDepth > 0, "document activation requires a modal scope"); activeDocument = doc; }
    });
    b.ps.action.batchPlay = async commands => { assert.ok(modalDepth > 0, "layer selection requires a modal scope"); for (const c of commands) if (c._obj === "select") {
      const layer = b.doc.layers.find(l => l.id === c._target[0]._id);
      if (!layer) return [{_obj:"error"}]; b.doc.activeLayers = [layer];
    } return [{}]; };
    const binding = b.api.bindFreeLayer();
    assert.equal(binding.layerID,12);
    if (fail) await assert.rejects(b.api.captureFreeLayers([binding,binding]), /isolated render failed/);
    else {
      const result = await b.api.captureFreeLayers([binding,binding]);
      assert.equal(result.sourceLayerID,12); assert.equal(result.freeReferences.length,1);
      assert.equal(result.freeReferences[0].width,1);
      assert.deepEqual([...result.freeReferences[0].alpha],[255,64]);
    }
    assert.equal(b.doc.activeLayers[0].id,12); assert.equal(b.ps.app.activeDocument,b.doc);
    assert.equal(b.closed(),true);
    await assert.rejects(b.api.captureFreeLayers([{...binding,documentID:100}]), /同一文档/);
  }
});

test("style input uses a complete independent reference and restores the selected layer", async () => {
  const b = bridge();
  const ref = {documentID:7,layerID:12}, base = {documentID:7,layerID:1};
  b.doc.layers[1].bounds = snapshot.crop;
  b.ps.action.batchPlay = async commands => commands.map(c => {
    b.doc.activeLayers = [b.doc.layers.find(l => l.id === c._target[0]._id)];
    return {};
  });
  await assert.rejects(b.api.captureStyle(ref,ref,"transfer"),/不同/);
  await assert.rejects(b.api.captureStyle(null,{...ref,documentID:9},"scene"),/同一文档/);
  await assert.rejects(b.api.captureStyle(null,ref,"asset"),/未知参考/);
  for (const output of ["transfer","scene"]) {
    b.reads.length=0;
    const result = await b.api.captureStyle(base,ref,output);
    assert.equal(result.styleOutput,output);
    if (output === "scene") assert.equal(result.referenceBinding.layerID, ref.layerID);
    assert.equal(result.operation,"style");
    assert.equal(result.freeReferences.length,1);
    assert.equal(result.freeReferences[0].width,1);
    assert.equal(result.sourceLayerID,output==="transfer"?1:null);
    assert.equal(b.reads.length,output==="transfer"?2:1);
    assert.equal(b.doc.activeLayers[0].id,12);
  }
});
test("style scene rejects missing coverage and transparent transfer keeps the real alpha", async () => {
  const b=bridge();
  b.ps.app.open=async()=>({id:99,width:2,height:2,closeWithoutSaving:async()=>{}});
  b.ps.imaging.getPixels=async()=>({sourceBounds:snapshot.crop,imageData:{width:2,height:2,components:4,getData:async()=>new Uint8Array([0,0,0,0,40,80,120,255,60,90,120,100,80,90,100,255]),dispose(){}}});
  const target={...snapshot,operation:"style",mask:new Uint8Array([255,128,255,0])};
  await assert.rejects(b.api.decodeResult({},{...target,styleOutput:"scene"}),/完整画面/);
  const result={...target,styleOutput:"transfer",transparent:true};
  const rgba=await b.api.decodeResult({},result);
  assert.deepEqual([...rgba].filter((_,i)=>i%4===3),[0,128,100,0]);
  await b.api.applyResult(result,rgba,{});
  assert.equal(b.created.at(-1).name,"Ps7CE-AI · 风格迁移");
});

test("style results keep the PS selection for repeated runs and respect a deliberate change", async () => {
  for (const selected of [[12], [1], [1, 12]]) {
    const b = bridge(), selections = [];
    const reference = b.doc.layers[0];
    reference.visible = false;
    b.doc.activeLayers = selected.map(id => b.doc.layers.find(layer => layer.id === id));
    const create = b.doc.createLayer;
    b.doc.createLayer = async (...args) => {
      const layer = await create(...args);
      b.doc.activeLayers = [layer];
      return layer;
    };
    b.ps.action.batchPlay = async commands => commands.map((c, i) => {
      assert.equal(c._obj, "select");
      assert.equal(c.makeVisible, false);
      if (i) assert.equal(c.selectionModifier._value, "addToSelection");
      selections.push(c._target[0]._id);
      return {};
    });
    const target = { ...snapshot, operation: "style", styleOutput: "scene", referenceBinding: {documentID: 7, layerID: 12} };
    if (selected[0] === 12) target.seriesLevel = "medium";
    await b.api.applyResult(target, new Uint8Array(16), {});
    assert.deepEqual(selections, selected);
    assert.equal(reference.visible, false);
    assert.deepEqual(b.history, [true]);
    assert.equal(b.created[0].name, selected[0] === 12 ? "Ps7CE-AI · 系列衍生 · 适中" : "Ps7CE-AI · 风格参考");
  }
});

test("free edits read image 1 independently and return to the selected frame without inheriting source alpha", async () => {
  for (const h3 of [false,true]) for (const ratio of ["original","canvas"]) {
    const b = artboardBridge(-12,47);
    b.doc.selection.bounds = null;
    const target = await b.api.captureFreeLayers([b.api.bindFreeLayer()], h3, ratio);
    const expected = ratio === "original" ? b.material.bounds : b.bounds;
    assert.deepEqual({...target.crop},expected);
    assert.deepEqual({...target.inputBounds},b.material.bounds);
    assert.deepEqual({...b.reads[0].sourceBounds},b.material.bounds);
    assert.equal(target.rgb.length,6);
    target.contextAlpha[0] = 0;
    assert.ok(target.mask.every(v => v===255));
    b.ps.app.open = async () => ({id:99,width:2,height:2,closeWithoutSaving(){}});
    b.ps.imaging.getPixels = async () => ({sourceBounds:snapshot.crop,imageData:{
      width:2,height:2,components:3,getData:async()=>new Uint8Array(12).fill(90),dispose(){}
    }});
    const pixels = await b.api.decodeResult({},target);
    assert.equal(target.editMask,undefined);
    await b.api.applyResult(target,pixels,{});
    const write = b.events.find(e=>e.imageData);
    assert.equal(write.imageData.options.width,expected.right-expected.left);
    assert.deepEqual({...write.targetBounds},{left:expected.left,top:expected.top});
    assert.equal(b.events.filter(e=>e.imageData).length,1);
  }
});

test("free text and image use the whole canvas with a separate manual mask on both models",async()=>{
  for(const h3 of [false,true]) for(const text of [false,true]) {
    const b=bridge();
    b.doc.selection.bounds={left:1,top:0,right:2,bottom:1};
    b.ps.imaging.getSelection=async()=>({sourceBounds:b.doc.selection.bounds,imageData:{
      width:1,height:1,components:1,componentSize:8,getData:async()=>new Uint8Array([127]),dispose(){}
    }});
    const target=text ? await b.api.captureFree("text",h3)
      : await b.api.captureFreeLayers([b.api.bindFreeLayer()],h3,"canvas");
    assert.equal(target.outputRatio,"canvas");
    assert.deepEqual({...target.crop},snapshot.crop);
    assert.equal(b.reads.length,text?0:1);
    assert.deepEqual([...target.mask],[0,127,0,0]);
    b.ps.app.open=async()=>({id:99,width:2,height:2,closeWithoutSaving(){}});
    b.ps.imaging.putLayerMask=async options=>b.events.push(options);
    const pixels=await b.api.decodeResult({},target);
    assert.equal(target.editMask,target.mask);
    if(!h3) assert.deepEqual([...pixels].filter((_,i)=>i%4===3),[255,255,255,255]);
    await b.api.applyResult(target,pixels,{});
    assert.deepEqual(b.events.filter(e=>e.imageData).map(e=>e.imageData.options.components),[h3?3:4,1]);
  }
});

test("full canvas captures keep a tiny selection at its original location across H3 tools", async () => {
  const b = bridge();
  b.doc.width = 400; b.doc.height = 320;
  const selection = { left: 80, top: 90, right: 82, bottom: 92 };
  b.doc.selection.bounds = selection;
  b.ps.imaging.getPixels = async ({ sourceBounds }) => {
    const width = sourceBounds.right - sourceBounds.left, height = sourceBounds.bottom - sourceBounds.top;
    return { sourceBounds, imageData: { width, height, components: 3,
      getData: async () => new Uint8Array(width * height * 3).fill(30), dispose() {} } };
  };
  const values = new Uint8Array([0, 64, 128, 255]);
  b.ps.imaging.getSelection = async () => ({ sourceBounds: selection, imageData: {
    width: 2, height: 2, components: 1, componentSize: 8, getData: async () => values, dispose() {}
  } });
  const binding = b.api.bindFreeLayer();
  const captures = [
    b.api.capture.bind(null, "composite", "edit", true),
    () => b.api.capture("composite", "remove", true),
    () => b.api.captureBackground("composite", true),
    () => b.api.captureQuality("composite", true),
    () => b.api.captureFree("text", true),
    () => b.api.captureFreeLayers([binding], true, "canvas"),
    () => b.api.captureStyle(null, binding, "scene", true)
  ];
  for (const take of captures) {
    const s = await take();
    assert.equal(s.fullCanvas, true);
    assert.equal(s.hasSelection, true);
    assert.deepEqual({ ...s.crop }, { left: 0, top: 0, right: 400, bottom: 320 });
    assert.equal(s.mask.length, 400 * 320);
    assert.equal(s.mask[90*400+81], 64);
    assert.equal(s.mask[91*400+80], 128);
    assert.equal(s.mask[0], 0);
  }
  const local = await b.api.capture("composite", "edit");
  assert.equal(local.width, 130);
  assert.equal(local.height, 130);
  assert.equal(local.fullCanvas, false);
  b.doc.width = 110000;
  await assert.rejects(b.api.capture("composite", "edit", true), /3200/);
});

test("full RGB survives outside the editable mask and preserves artboard coordinates and soft selection", async () => {
  for (const operation of ["edit", "remove", "fusion", "reference", "background", "enhance", "free", "style", "outpaint"]) {
    const b = artboardBridge(-12, 47);
    const target = { ...snapshot, documentWidth: 40, documentHeight: 20, operation, hasSelection: true,
      crop: b.bounds, artboard: { id: b.board.id, path: [1], bounds: b.bounds },
      fullCanvas: true, mask: new Uint8Array([0, 127, 228, 255]), outputSize: { width: 2, height: 2 } };
    const colors = Uint8Array.from({ length: 12 }, (_, i) => 101 + i);
    b.ps.app.open = async () => ({ id: 99, width: 2, height: 2, closeWithoutSaving() {} });
    b.ps.imaging.getPixels = async () => ({ sourceBounds: snapshot.crop, imageData: {
      width: 2, height: 2, components: 3, getData: async () => colors, dispose() {}
    } });
    const result = await b.api.decodeResult({}, target);
    assert.deepEqual(result, colors);
    await b.api.applyResult(target, result, {});
    const writes = b.events.filter(e => e.imageData);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].imageData.options.components, 3);
    assert.deepEqual(writes[0].imageData.rgba, colors);
    assert.deepEqual(writes[1].imageData.rgba, target.mask);
    assert.equal(writes[1].kind, "user");
    for (const write of writes) assert.deepEqual({ ...write.targetBounds }, { left: -12, top: 47 });
    assert.deepEqual(b.history, [true]);
  }
});

test("full canvas preserves unselected output without inventing a mask and rejects incorrect dimensions", async () => {
  const b = bridge();
  b.doc.selection.bounds = null;
  const target = await b.api.captureFree("text", true);
  b.ps.app.open = async () => ({ id: 99, width: 2, height: 2, closeWithoutSaving() {} });
  await assert.rejects(b.api.decodeResult({}, { ...target, outputSize: { width: 4, height: 2 } }), /尺寸不符/);
  const result = await b.api.decodeResult({}, target);
  assert.equal(result.length, 12);
  assert.equal(target.editMask, undefined);
  await b.api.applyResult(target, result, {});
  assert.deepEqual(b.history, [true]);
});

test("full canvas rolls back missing or unwritable Photoshop masks", async () => {
  const b = bridge(), target = { ...snapshot, operation: "edit", fullCanvas: true, hasSelection: true };
  b.ps.imaging.putLayerMask = async () => { throw Error("mask failed"); };
  await assert.rejects(b.api.applyResult(target, new Uint8Array(12), {}), /蒙版/);
  target.editMask = new Uint8Array([0, 50, 90, 255]);
  await assert.rejects(b.api.applyResult(target, new Uint8Array(12), {}), /mask failed/);
  assert.deepEqual(b.history, [false, false]);
});

test("full canvas fusion uses the user's selection before the automatic placement mask", async () => {
  const b = placedBridge();
  b.doc.selection.bounds = snapshot.crop;
  b.ps.imaging.getSelection = async () => ({ sourceBounds: snapshot.crop, imageData: {
    width: 2, height: 2, components: 1, componentSize: 8, getData: async () => new Uint8Array([128, 40, 0, 255]), dispose() {}
  } });
  const getPixels = b.ps.imaging.getPixels, renders = [];
  b.ps.imaging.getPixels = async options => {
    assert.equal(options.documentID, 99);
    renders.push(b.copies.map(layer => layer.visible));
    return getPixels(options);
  };
  const target = await b.api.capturePlacedLayer("fusion", { fullCanvas: true, separateFusion: true });
  assert.deepEqual(renders, [[false, true], [true, false]]);
  assert.deepEqual([...target.rgb], new Array(12).fill(30));
  assert.deepEqual([...target.reference.rgb], [255,255,255, 80,90,100, 255,255,255, 211,214,216]);
  assert.deepEqual([...target.subjectAlpha], [0,255,0,64]);
  assert.equal(b.source.visible, true);
  assert.equal(b.closed(), true);
  assert.deepEqual(Array.from(target.mask), [128, 40, 0, 255]);
  assert.equal(target.hasSelection, true);
});

test("separate fusion retains artboard coordinates and isolates the product from its background", async () => {
  const b = artboardBridge(-25, 20);
  b.doc.selection.bounds = null;
  const result = await b.api.capturePlacedLayer("fusion", { fullCanvas: true, separateFusion: true });
  assert.deepEqual(result.crop, b.bounds);
  assert.equal(result.hasSelection, false);
  assert.deepEqual([...result.reference.rgb], [255,255,255, 90,0,0, 255,255,255, 90,0,0]);
  assert.equal(b.other.visible && b.material.visible && b.background.visible, true);
  assert.equal(b.board.backgroundType, 1);
});

test("separate fusion rejects an empty background without touching the original document", async () => {
  const b = placedBridge(), getPixels = b.ps.imaging.getPixels;
  b.ps.imaging.getPixels = async options => {
    const result = await getPixels(options);
    if (!b.copies[0].visible) {
      result.imageData.components = 4;
      result.imageData.getData = async () => new Uint8Array(16);
    }
    return result;
  };
  await assert.rejects(b.api.capturePlacedLayer("fusion", { fullCanvas: true, separateFusion: true }), /场景为空/);
  assert.ok(b.closed() && b.source.visible && b.ps.app.activeDocument === b.doc);
});

test("H3 whole-layer enhancement keeps soft edge colors and RGB under the transparent mask", async () => {
  const b = bridge();
  b.ps.app.open = async () => ({ id: 99, width: 2, height: 2, closeWithoutSaving() {} });
  const target = { ...snapshot, operation: "enhance", fullCanvas: true, enhanceLayer: true,
    contextAlpha: new Uint8Array([0, 80, 255, 255]), foregroundRGB: new Uint8Array(12).fill(12) };
  const rgb = await b.api.decodeResult({}, target);
  assert.deepEqual(Array.from(rgb), [30,30,30, 12,12,12, 30,30,30, 30,30,30]);
  assert.deepEqual(target.editMask, target.contextAlpha);
});

test("capture refuses to take pixels from a different document while waiting for Photoshop", async () => {
  const b = bridge(), other = { ...b.doc, id: 20 };
  const execute = b.ps.core.executeAsModal;
  b.ps.core.executeAsModal = fn => { b.ps.app.activeDocument = other; return execute(fn); };
  await assert.rejects(b.api.capture(), /文档已切换/);
  assert.equal(b.reads.length, 0);
});

test("bound references and the base are read under one modal and transfer keeps both layers", async () => {
  for (const fullCanvas of [true, false]) {
    const b = bridge(), execute = b.ps.core.executeAsModal;
    let calls = 0;
    b.ps.core.executeAsModal = fn => { calls++; return execute(fn); };
    b.doc.selection.bounds = null;
    b.doc.layers[1].bounds = snapshot.crop;
    b.ps.action.batchPlay = async commands => commands.map(command => {
      b.doc.activeLayers = [b.doc.layers.find(layer => layer.id === command._target[0]._id)];
      return {};
    });
    const target = await b.api.captureStyle({documentID:7,layerID:1}, b.api.bindFreeLayer(), "transfer", fullCanvas);
    assert.equal(calls, 1);
    assert.equal(b.doc.activeLayers[0].id, 12);
    await b.api.applyResult(target, new Uint8Array(fullCanvas ? 12 : 16).fill(255), {});
    assert.ok(b.doc.layers.every(layer => layer.visible));
  }
});

test("empty Qwen edits, including pixels only outside a mask, never start a write", async () => {
  const b = bridge(), rgba = new Uint8Array(16), target = { ...snapshot, operation:"free", source:"layer", sourceLayerID:12 };
  await assert.rejects(b.api.applyResult(target, rgba, {}), /全透明/);
  rgba[3] = 1;
  target.editMask = new Uint8Array([0,255,255,255]);
  await assert.rejects(b.api.applyResult(target, rgba, {}), /全透明/);
  assert.deepEqual(b.history, []);
  assert.equal(b.created.length, 0);
  assert.equal(b.doc.layers[0].visible, true);
  b.ps.imaging.putLayerMask = async () => {};
  target.editMask[0] = 255;
  await b.api.applyResult(target, rgba, {});
  assert.deepEqual(b.history, [true]);
});

test("transparent free replacements hide only a confirmed original, never edited sources or canvas variants", async () => {
  for (const scenario of ["original", "canvas", "history", "moved", "unknown", "opaque"]) {
    const b = bridge(), layer = b.doc.layers[0], job = {};
    b.doc.selection.bounds = null;
    const target = await b.api.captureFreeLayers([b.api.bindFreeLayer()], false, scenario === "canvas" ? "canvas" : "original");
    if (scenario === "history") b.doc.activeHistoryState.id++;
    if (scenario === "moved") layer.bounds.left--;
    if (scenario === "unknown") delete b.doc.activeHistoryState;
    const rgba = new Uint8Array(target.width * target.height * 4).fill(255);
    if (scenario !== "opaque") rgba[3] = 0;
    await b.api.applyResult(target, rgba, job);
    assert.equal(layer.visible, scenario !== "original", scenario);
    assert.equal(!!job.visibilitySkipped, ["history","moved","unknown"].includes(scenario), scenario);
    assert.deepEqual(b.history, [true]);
  }
});

test("visible cutout protects newly revealed layers and places the result below new annotations", async () => {
  for (const scenario of ["same", "revealed", "annotation"]) {
    const b = bridge(), job = {};
    b.doc.layers[1].visible = false;
    const captured = await b.api.capture("composite", "cutout");
    captured.cutoutAlpha = new Uint8Array([0,255,255,0]);
    b.ps.imaging.putLayerMask = async () => {};
    if (scenario === "revealed") b.doc.layers[1].visible = true;
    if (scenario === "annotation") b.doc.layers.unshift({id: 88, visible:true});
    let anchor;
    b.doc.createLayer = async () => ({ id:8, move:layer => { anchor = layer.id; } });
    await b.api.applyResult(captured, new Uint8Array(16), job);
    assert.equal(anchor, 12);
    assert.equal(b.doc.activeLayers[0].visible, scenario !== "same");
    assert.equal(b.doc.layers.at(-1).visible, scenario === "revealed");
    assert.equal(!!job.visibilitySkipped, scenario !== "same");
  }
});
