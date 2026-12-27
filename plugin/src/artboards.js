"use strict";
const px = value => typeof value === "number" ? value : Number(value && (value._value === undefined ? value.value : value._value));
function rect(bounds) { return Object.fromEntries(["left", "top", "right", "bottom"].map(key => [key, px(bounds[key])])); }
function contains(a, b) { return b.left >= a.left && b.top >= a.top && b.right <= a.right && b.bottom <= a.bottom; }
function entries(doc, groupKind) {
  const out = [];
  function walk(layers, path) {
    Array.from(layers).forEach((layer, index) => {
      const next = [...path, index]; out.push({ layer, path: next });
      if (layer.kind === groupKind) walk(layer.layers, next);
    });
  }
  walk(doc.layers, []); return out;
}
async function resolve(doc, action, groupKind) {
  groupKind = groupKind || "group";
  const all = entries(doc, groupKind), groups = all.filter(item => item.layer.kind === groupKind);
  if (!groups.length) return null;
  const descriptions = await action.batchPlay(groups.map(item => ({ _obj: "get", _target: [{ _ref: "layer", _id: item.layer.id }, { _ref: "document", _id: doc.id }] })), {});
  if (descriptions.length !== groups.length || descriptions.some(item => item._obj === "error")) throw new Error("无法读取画板信息。");
  const boards = groups.filter((_, i) => descriptions[i].artboardEnabled).map(item => {
    const descriptor = descriptions[groups.indexOf(item)], bounds = rect(descriptor.artboard.artboardRect);
    if (!Object.values(bounds).every(Number.isFinite) || bounds.right <= bounds.left || bounds.bottom <= bounds.top) throw new Error("画板范围无效。");
    return { id: item.layer.id, name: item.layer.name, path: item.path, bounds };
  });
  if (!boards.length) return null;
  const selected = Array.from(doc.activeLayers).map(layer => all.find(item => item.layer.id === layer.id)).filter(Boolean);
  const owners = selected.map(item => boards.filter(board => board.path.every((index, i) => item.path[i] === index)).sort((a, b) => b.path.length - a.path.length)[0]);
  const owned = owners.filter(Boolean);
  if (new Set(owned.map(board => board.id)).size > 1 || owned.length && owned.length !== selected.length) throw new Error("请只选择同一个画板中的内容。");
  const selection = doc.selection.bounds ? rect(doc.selection.bounds) : null;
  const candidates = selection ? boards.filter(board => contains(board.bounds, selection)) : boards;
  const scope = owned[0] || (candidates.length === 1 ? candidates[0] : null);
  if (!scope) throw new Error("请先选择要处理的画板或其中的图层。");
  if (selection && !contains(scope.bounds, selection)) throw new Error("请将选区限制在当前画板内。");
  return scope;
}
function container(doc, scope, copy = false) {
  if (!scope) return doc;
  let result = doc;
  for (const index of scope.path) { result = Array.from(result.layers)[index]; if (!result) throw new Error("原画板已不可用。"); }
  if (!copy && result.id !== scope.id) throw new Error("原画板已发生变化，请重新生成。");
  return result;
}
// Layer paths are valid for immediate duplicate reads only. During generation
// the user may reorder groups, change selections or switch to another board.
async function resultContainer(doc, scope, action, groupKind = "group") {
  if (!scope) return doc;
  const match = entries(doc, groupKind).find(item => item.layer.id === scope.id);
  if (!match || match.layer.kind !== groupKind) throw new Error("原画板已移除，结果已保留。");
  const [info] = await action.batchPlay([{ _obj: "get", _target: [
    { _ref: "layer", _id: scope.id }, { _ref: "document", _id: doc.id }
  ] }], {});
  if (!info || !info.artboardEnabled || !info.artboard || !info.artboard.artboardRect) {
    throw new Error("无法确认原画板，结果已保留。");
  }
  const live = rect(info.artboard.artboardRect);
  if (Object.keys(live).some(key => live[key] !== scope.bounds[key])) {
    throw new Error("画板位置或尺寸已变，结果已保留。");
  }
  return match.layer;
}
function local(bounds, scope) {
  const b = rect(bounds), x = scope ? scope.bounds.left : 0, y = scope ? scope.bounds.top : 0;
  return { left: b.left - x, top: b.top - y, right: b.right - x, bottom: b.bottom - y };
}
function absolute(bounds, scope) {
  if (!scope) return bounds;
  const { left: x, top: y } = scope.bounds;
  return { ...bounds, left: bounds.left + x, top: bounds.top + y, right: bounds.right + x, bottom: bounds.bottom + y };
}
function bounds(doc, scope) { return scope ? scope.bounds : { left: 0, top: 0, right: px(doc.width), bottom: px(doc.height) }; }
function dimensions(doc, scope) { const b = bounds(doc, scope); return { width: b.right - b.left, height: b.bottom - b.top }; }
function crop(fn, input, doc, scope, ...args) { const size = dimensions(doc, scope); return absolute(fn(input ? local(input, scope) : null, size.width, size.height, ...args), scope); }
async function isolate(doc, scope, action, transparent = false) {
  if (!scope) return;
  let current = doc;
  for (const index of scope.path) {
    const siblings = Array.from(current.layers);
    for (let i = 0; i < siblings.length; i++) if (i !== index) siblings[i].visible = false;
    current = siblings[index];
  }
  if (transparent) {
    const reply = await action.batchPlay([{ _obj: "editArtboardEvent", _target: [{ _ref: "layer", _id: current.id }, { _ref: "document", _id: doc.id }], artboard: { _obj: "artboard", artboardBackgroundType: 3 }, changeBackground: 1, _options: { dialogOptions: "dontDisplay" } }], {});
    if (!reply[0] || reply[0]._obj === "error") throw new Error("未能读取画板内的透明素材。");
  }
}
module.exports = { resolve, container, resultContainer, local, absolute, bounds, dimensions, crop, isolate, contains };
