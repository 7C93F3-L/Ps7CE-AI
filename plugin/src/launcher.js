"use strict";

const LAUNCHER_KEY = "ps7ce.launcher.v1";

function localServer(value) {
  const match = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::([0-9]{1,5}))?\/*$/i.exec(value.trim());
  return !!match && (!match[1] || (+match[1] > 0 && +match[1] <= 65535));
}

function scriptParts(path) {
  if (typeof path !== "string" || !/^[a-z]:\\/i.test(path) || /[\x00-\x1f"<>|/*?:]/.test(path.slice(2))) return null;
  const parts = path.slice(3).split("\\");
  if (parts.some(part => !part || /[. ]$/.test(part)) || !/\.(bat|cmd)$/i.test(path)) return null;
  const name = parts.pop();
  return { name, directory: path.slice(0, -name.length) };
}

function savedLauncher(store) {
  try {
    const item = JSON.parse(store.getItem(LAUNCHER_KEY));
    if (item && typeof item.token === "string" && item.token && scriptParts(item.path)) return item;
  } catch (_) { /* Missing or invalid preference. */ }
  return null;
}

async function selectLauncher(fs) {
  // Windows UXP adds "*." once per filter and puts each array item in a separate row.
  const file = await fs.getFileForOpening({ types: ["bat;*.cmd"], allowMultiple: false });
  if (!file) return null;
  if (!file.isFile || !scriptParts(file.nativePath)) throw new Error("请选择本机 BAT 或 CMD 文件。");
  return { path: file.nativePath, token: await fs.createPersistentToken(file) };
}

// openPath inherits Photoshop's directory and accepts no working-directory option.
// Quote both paths, escape batch percent expansion and avoid CALL's second parse.
function launcherScript(path) {
  const parts = scriptParts(path);
  if (!parts) throw new Error("请重新选择启动文件。");
  const quote = value => '"' + value.replace(/%/g, "%%") + '"';
  return [
    "@echo off", "setlocal DisableDelayedExpansion", "chcp 65001 >nul",
    "cd /d " + quote(parts.directory) + " || exit /b 1",
    quote(".\\" + parts.name), ""
  ].join("\r\n");
}

async function openLauncher(fs, shell, item) {
  let file;
  try {
    file = await fs.getEntryForPersistentToken(item.token);
    if (!file.isFile || file.nativePath !== item.path) throw new Error();
    await file.getMetadata();
  } catch (_) { throw new Error("启动文件已失效，请重新选择。"); }
  const script = launcherScript(file.nativePath);
  const folder = await fs.getTemporaryFolder();
  const wrapper = await folder.createFile("Ps7CE-Start-ComfyUI.cmd", { overwrite: true });
  await wrapper.write(script);
  const result = await shell.openPath(wrapper.nativePath, "通过临时 CMD 在启动文件所在目录运行 " + file.nativePath);
  if (result !== "") throw new Error("未能打开启动文件。" + (result ? "\n" + result : ""));
}

async function waitForServer(client, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await client.isRunning({ starting: true })) return;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("启动超时，请检查控制台及端口。");
}

module.exports = { LAUNCHER_KEY, localServer, savedLauncher, selectLauncher, launcherScript, openLauncher, waitForServer };
