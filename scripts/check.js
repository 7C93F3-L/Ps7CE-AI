"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
function walk(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]); }
const files = [...walk(path.join(root, "plugin")), ...walk(path.join(root, "scripts")), ...walk(path.join(root, "tests"))];
for (const file of files.filter(f => f.endsWith(".js"))) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
}
const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin/manifest.json"), "utf8"));
assert.equal(manifest.host.data.apiVersion, 2);
assert.equal(manifest.version, require("../package.json").version);
assert.ok(fs.existsSync(path.join(root, "plugin", manifest.main)));
const { registry } = require("../plugin/src/models/registry");
for (const file of walk(path.join(root, "plugin/src/models")).filter(f => f.endsWith(".json") && path.basename(path.dirname(f)) === "workflows")) {
  const graph = JSON.parse(fs.readFileSync(file, "utf8"));
  const model = registry.all.find(item => item.id === path.basename(path.dirname(path.dirname(file))));
  if (model) {
    for (const field of ["sampler", "output"]) assert.ok(graph[model.nodes[field]], "Missing " + field + " node in " + file);
  }
  for (const node of Object.values(graph)) for (const value of Object.values(node.inputs)) {
    if (Array.isArray(value) && typeof value[0] === "string") assert.ok(graph[value[0]], "Missing graph link " + value[0]);
  }
}
const shipped = [...walk(path.join(root, "plugin")), ...walk(path.join(root, "installer")), ...["install-local.ps1", "plugin-local.ps1", "uninstall-local.ps1"].map(name => path.join(root, "scripts", name))];
for (const file of shipped) {
  const source = fs.readFileSync(file, "utf8");
  assert.ok(!/(?<![a-z0-9_])[a-z]:[\\/]/i.test(source), "Fixed drive path in shipped file: " + file);
  assert.ok(!/(?:^|[\s"'])\\\\[a-z0-9_.-]+[\\/]/i.test(source), "Fixed network share in shipped file: " + file);
  assert.ok(!/\/(?:Users|home|Volumes)\/|\/mnt\/[a-z]\//.test(source), "Fixed user path in shipped file: " + file);
}
console.log("Syntax, manifest, workflow links and portable-path checks passed.");
