"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { registry, createRegistry, supports, assertSupported } = require("../plugin/src/models/registry");
const { loadSettings, taskSettings } = require("../plugin/src/models/settings");
const { ComfyClient } = require("../plugin/src/comfy");
const editor = registry.resolve("editor"), upscaler = registry.resolve("upscaler");

test("model registration rejects ambiguous IDs, conflicting fields and incomplete task handlers", () => {
  assert.throws(() => createRegistry([editor, editor]), /编号重复/);
  assert.throws(() => createRegistry([editor, { ...editor, id: "other" }]), /控件重复/);
  assert.throws(() => createRegistry([{ ...editor, prepareInputs: null }]), /不完整/);
  assert.throws(() => createRegistry([{ ...upscaler, nodes: {} }]), /不完整/);
  assert.equal(registry.resolve("editor", "seedvr2"), editor);
  assert.equal(registry.resolve("upscaler", "removed"), upscaler);
  assert.equal(createRegistry([editor]).resolve("upscaler"), undefined);
  assert.ok(Object.isFrozen(editor) && Object.isFrozen(editor.nodes) && Object.isFrozen(registry.all));
});

test("capabilities are opt-in, including alpha output and the free editor image limit", () => {
  assert.equal(supports(editor, "unknown"), false);
  assert.equal(supports(editor, "upscale"), false);
  assert.equal(supports(upscaler, "free"), false);
  assert.equal(supports(undefined, "edit"), false);
  assert.equal(supports({ ...editor, alpha: false }, "generate"), false);
  assert.throws(() => assertSupported(upscaler, "edit"), /不支持/);
  assertSupported(editor, "free", 10);
  assert.throws(() => assertSupported(editor, "free", 11), /最多输入10张/);
});

test("a different editor reusing unet does not inherit legacy names or erase an unregistered model", () => {
  const alternative = { ...editor, id: "other", legacySettings: false, defaults: { unet: "fresh" }, fields: { unet: "other-unet" } };
  const models = createRegistry([editor, alternative, upscaler]);
  assert.equal(models.resolve("editor", "other"), alternative);
  const data = new Map([
    ["ps7ce.settings.v1", JSON.stringify({ server: "http://old", unet: "legacy", seedVae: "custom" })],
    ["ps7ce.model.qwen21.v1", "{malformed"],
    ["ps7ce.model.seedvr2.v1", JSON.stringify({ seedUnet: "current", unet: "ignored" })]
  ]);
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const values = loadSettings(storage, models.all);
  assert.equal(values.unet, "legacy");
  assert.equal(values["seed-unet"], "current");
  assert.equal(values["seed-vae"], "custom");
  assert.equal(values["other-unet"], "fresh");
  values.server = "http://new";
  values["other-unet"] = "changed";
  const settings = taskSettings(storage, alternative, key => values[key]);
  assert.deepEqual(settings, { server: "http://new", unet: "changed" });
  const without = loadSettings(storage, registry.all);
  assert.equal(without.unet, "legacy");
  assert.equal(without.server, "http://new");
  assert.equal(without["other-unet"], undefined);
  assert.equal(loadSettings(storage, models.all)["other-unet"], "changed");
});

test("the ComfyUI client validates and reads outputs using the current model only", async () => {
  let checked = false;
  const model = {
    nodes: { sampler: "45", output: "77", description: "78" },
    validateCapabilities(info, settings, series) {
      assert.deepEqual(info, { custom: true });
      assert.equal(settings.unet, "custom");
      assert.equal(series, "low");
      checked = true;
    }
  };
  const client = new ComfyClient("http://local");
  client.json = async path => path === "/object_info" ? { custom: true } : {};
  await client.check(model, { unet: "custom" }, "low");
  assert.ok(checked);
  const job = { promptID: "job", model, seriesLevel: "low" };
  client.json = async () => ({ job: { outputs: {
    10: { images: [{ filename: "wrong.png" }] }, 21: { text: ["wrong"] },
    77: { images: [{ filename: "ok.png" }] }, 78: { text: ["ok"] }
  } } });
  assert.equal((await client.wait(job, () => {})).filename, "ok.png");
  assert.equal(job.seriesPrompt, "ok");
});
