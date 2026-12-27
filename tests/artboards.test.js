"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const boards = require("../plugin/src/artboards");
function fixture() {
  const a = { id: 1, kind: "group", name: "A", visible: true, layers: [{ id: 11, visible: true }] };
  const b = { id: 2, kind: "group", name: "B", visible: true, layers: [{ id: 22, visible: true }] };
  const rects = { 1: { left: -100, top: -10, right: 0, bottom: 90 }, 2: { left: 30, top: 20, right: 130, bottom: 120 } };
  const doc = { id: 7, width: 230, height: 130, layers: [a, b], activeLayers: [a.layers[0]], selection: { bounds: null } };
  const action = { batchPlay: async commands => commands.map(command => ({ artboardEnabled: !!rects[command._target[0]._id], artboard: { artboardRect: rects[command._target[0]._id] } })) };
  return { doc, a, b, action, rects };
}
test("scope follows the selected board or descendant, preserving negative coordinates", async () => {
  const f = fixture(); const scope = await boards.resolve(f.doc, f.action, "group");
  assert.equal(scope.id, 1); assert.deepEqual(scope.bounds, f.rects[1]);
  f.doc.activeLayers = [f.b]; assert.equal((await boards.resolve(f.doc, f.action, "group")).id, 2);
  assert.deepEqual(boards.local(f.rects[1], scope), { left: 0, top: 0, right: 100, bottom: 100 });
  assert.deepEqual(boards.absolute({ left: 0, top: 0, right: 100, bottom: 100 }, scope), f.rects[1]);
});
test("scope does not guess across multiple boards or accept conflicting selection", async () => {
  const f = fixture(); f.doc.activeLayers = [];
  await assert.rejects(boards.resolve(f.doc, f.action, "group"), /先选择/);
  f.doc.selection.bounds = { left: 40, top: 30, right: 60, bottom: 50 };
  assert.equal((await boards.resolve(f.doc, f.action, "group")).id, 2);
  f.doc.activeLayers = [f.a.layers[0]];
  await assert.rejects(boards.resolve(f.doc, f.action, "group"), /当前画板/);
  f.doc.activeLayers = [f.a.layers[0], f.b.layers[0]];
  await assert.rejects(boards.resolve(f.doc, f.action, "group"), /同一个画板/);
});
test("ordinary groups retain document scope and descriptor failures never silently expand the scope", async () => {
  const f = fixture(); delete f.rects[1]; delete f.rects[2];
  assert.equal(await boards.resolve(f.doc, f.action, "group"), null);
  f.action.batchPlay = async () => [{ _obj: "error" }, {}];
  await assert.rejects(boards.resolve(f.doc, f.action, "group"), /无法读取画板/);
});
test("a single board is usable without an active layer, while overlapping boards need explicit selection", async () => {
  const f = fixture(); f.doc.layers = [f.a]; f.doc.activeLayers = [];
  assert.equal((await boards.resolve(f.doc, f.action, "group")).id, 1);
  f.doc.layers.push(f.b); f.rects[2] = f.rects[1]; f.doc.selection.bounds = { left: -50, top: 0, right: -20, bottom: 20 };
  await assert.rejects(boards.resolve(f.doc, f.action, "group"), /先选择/);
  f.doc.activeLayers = [f.a.layers[0]]; assert.equal((await boards.resolve(f.doc, f.action, "group")).id, 1);
});
test("nested board ancestry is retained and copy isolation does not depend on copied layer IDs", async () => {
  const f = fixture(); const outer = { id: 3, kind: "group", visible: true, layers: [f.a, f.b] };
  f.doc.layers = [{ id: 44, visible: true }, outer];
  const scope = await boards.resolve(f.doc, f.action, "group"); assert.deepEqual(scope.path, [1, 0]);
  const copy = JSON.parse(JSON.stringify(f.doc)); copy.layers[1].layers[0].id = 101;
  await boards.isolate(copy, scope, f.action);
  assert.equal(copy.layers[0].visible, false); assert.equal(copy.layers[1].layers[1].visible, false);
  assert.equal(boards.container(copy, scope, true).id, 101); assert.equal(f.b.visible, true);
  await assert.rejects(async () => boards.container(copy, scope), /发生变化/);
});
