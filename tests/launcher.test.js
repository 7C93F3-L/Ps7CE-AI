"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { ComfyClient } = require("../plugin/src/comfy");
const { localServer, selectLauncher, launcherScript, openLauncher, waitForServer } = require("../plugin/src/launcher");

test("one Windows picker filter shows both launchers and still rejects other files", async () => {
  const picker = name => ({
    async getFileForOpening(options) {
      assert.deepEqual(options, { types: ["bat;*.cmd"], allowMultiple: false });
      return { isFile: true, nativePath: "D:\\工具\\" + name };
    },
    async createPersistentToken() { return "selected"; }
  });
  for (const name of ["run.bat", "兼容启动.CMD"]) {
    assert.equal((await selectLauncher(picker(name))).path, "D:\\工具\\" + name);
  }
  await assert.rejects(selectLauncher(picker("run.bat.txt")), /BAT 或 CMD/);
});

test("launch is limited to local loopback origins with a valid port", () => {
  for (const value of ["http://127.0.0.1:8188", " https://LOCALHOST:8999/ ", "http://[::1]"]) assert.ok(localServer(value));
  for (const value of ["", "127.0.0.1", "http://127.0.0.1.example", "http://localhost:0", "http://localhost:65536",
    "http://localhost:8888/x", "http://localhost@host", "http://0.0.0.0:8188", "http://192.168.0.10:8188"]) assert.ok(!localServer(value));
});

test("the wrapper accepts only literal absolute Windows batch paths", () => {
  for (const value of ["foo.bat", "C:foo.bat", "\\\\host\\share\\run.bat", "C:\\foo.exe", "C:\\..\\foo.bat",
    "C:\\ok.bat:alt.cmd", 'C:\\ok" & echo bad & "abc.cmd', "C:\\abc\r\nbad.bat", "C:\\foo.bat\\bar"]) {
    assert.throws(() => launcherScript(value), /重新选择/);
  }
  assert.match(launcherScript("D:\\run.BAT"), /cd \/d "D:\\" \|\| exit \/b 1\r\n"\.\\run\.BAT"/);
});

test("Windows runs BAT and CMD with the correct cwd from another directory", { skip: process.platform !== "win32" }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ps7ce-launch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "测试 目录 & (GPU) %TEMP% !PATH!");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "marker.txt"), "found");
  for (const name of ["run_nvidia_gpu.bat", "兼容启动 & %PATH% !foo!.cmd"]) {
    const target = path.join(dir, name);
    fs.writeFileSync(target, "@echo off\r\nif not exist .\\marker.txt exit /b 8\r\ntype .\\marker.txt\r\n");
    fs.writeFileSync(path.join(root, "start-test.cmd"), launcherScript(target));
    const r = spawnSync(process.env.ComSpec, ["/d", "/c", "start-test.cmd"], { cwd: root, windowsHide: true, encoding: "utf8", timeout: 5000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "found");
  }
});

test("missing, moved, or revoked launchers never run", async () => {
  const item = { token:"selected", path:"D:\\folder\\run.cmd" };
  for (const entry of [null, { isFile:true, nativePath:"D:\\other.cmd" },
    { isFile:true, nativePath:item.path, getMetadata:async () => { throw new Error("deleted"); } }]) {
    await assert.rejects(openLauncher({ getEntryForPersistentToken:async () => entry }, null, item), /重新选择/);
  }
});

test("server probe distinguishes a refused connection from a busy or unrelated port", async () => {
  const probe = fn => new ComfyClient("http://localhost:8188", fn).isRunning();
  assert.equal(await probe(async () => { throw new Error("connection refused"); }), false);
  for (const response of [new Response("other"), new Response("{}"), new Response("down", { status:503 })]) {
    await assert.rejects(probe(async () => response), /端口/);
  }
  const slow = new ComfyClient("http://localhost:8188", () => new Promise(() => {}));
  slow.timeout = 10;
  await assert.rejects(slow.isRunning(), /端口/);
  assert.equal(await slow.isRunning({starting:true}), false);
  assert.equal(await probe(async url => {
    assert.equal(url, "http://localhost:8188/system_stats");
    return new Response(JSON.stringify({system:{},devices:[]}));
  }), true);
  await assert.rejects(waitForServer(slow, 0), /启动超时/);
});

test("cold start retries temporary 503 and connects on the chosen loopback port", async t => {
  let count = 0;
  const server = require("node:http").createServer((req, res) => {
    assert.equal(req.url, "/system_stats");
    if (++count === 1) res.writeHead(503).end();
    else res.end(JSON.stringify({ system:{ comfyui_version:"test" }, devices:[] }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = new ComfyClient("http://127.0.0.1:" + server.address().port);
  await waitForServer(client, 7000);
  assert.equal(count, 2);
});
