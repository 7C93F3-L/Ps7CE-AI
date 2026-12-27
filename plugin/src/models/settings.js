"use strict";
const DEFAULT_SERVER = "http://127.0.0.1:8188";
const SERVER_KEY = "ps7ce.server.v1";
const modelKey = model => "ps7ce.model." + model.id + ".v1";

function storedObject(storage, key) {
  try {
    const value = JSON.parse(storage.getItem(key));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (_) { return {}; }
}

// The previous release saved both sets of filenames and the server together.
// Read only the declared fields, and never overwrite the old record on migration.
function loadSettings(storage, models) {
  const legacy = storedObject(storage, "ps7ce.settings.v1");
  let server;
  try { server = storage.getItem(SERVER_KEY); } catch (_) { /* Fall back to the previous address. */ }
  const fields = { server: server || (typeof legacy.server === "string" && legacy.server) || DEFAULT_SERVER };
  for (const model of models) {
    const stored = storedObject(storage, modelKey(model));
    for (const [key, id] of Object.entries(model.fields)) {
      const value = stored[key] || (model.legacySettings && legacy[key]);
      fields[id] = typeof value === "string" && value.trim() ? value : model.defaults[key];
    }
  }
  return fields;
}

function readModel(model, read) {
  const fields = {};
  for (const [key, id] of Object.entries(model.fields)) {
    const value = read(id).trim();
    if (!value) throw new Error(model.missingSetting || "连接设置中有空值，请补全。");
    fields[key] = value;
  }
  return fields;
}

function saveModel(storage, model, read) {
  const fields = readModel(model, read);
  storage.setItem(modelKey(model), JSON.stringify(fields));
  return fields;
}

function taskSettings(storage, model, read, precision, onUnsaved) {
  const server = read("server").trim();
  if (!server) throw new Error("连接设置中有空值，请补全。");
  const fields = readModel(model, read);
  try {
    storage.setItem(modelKey(model), JSON.stringify(fields));
    storage.setItem(SERVER_KEY, server);
  } catch (error) { if (onUnsaved) onUnsaved(error); }
  return Object.freeze({ ...model.defaults, ...fields, server, ...precision });
}
module.exports = { DEFAULT_SERVER, SERVER_KEY, loadSettings, saveModel, taskSettings };
