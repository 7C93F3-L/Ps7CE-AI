"use strict";

const repo = "7C93F3-L/Ps7CE-AI";
const PROJECT_URL = "https://github.com/" + repo;
const latest = "https://api.github.com/repos/" + repo + "/releases/latest";

function findUpdate(current, release) {
  const tag = release && release.tag_name;
  if (typeof tag !== "string" || !/^v?\d+\.\d+\.\d+$/.test(tag) || release.draft || release.prerelease) {
    throw new Error("无效的正式版信息");
  }
  const version = tag.replace(/^v/, "");
  const local = current.split(".").map(Number), remote = version.split(".").map(Number);
  const changed = remote.findIndex((value, i) => value !== local[i]);
  if (changed < 0 || remote[changed] < local[changed]) return null;

  // Only hand off the expected installer on our own release to the browser.
  const name = "Ps7CE-AI-" + version + "-Windows.zip";
  const url = PROJECT_URL + "/releases/download/" + tag + "/" + name;
  const ready = Array.isArray(release.assets) && release.assets.some(asset =>
    asset.name === name && asset.state === "uploaded" && asset.browser_download_url === url);
  return { version, download: ready ? url : null };
}

async function checkUpdate(current, request, timeout = 10000) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer;
  async function readRelease() {
    const response = await request(latest, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Ps7CE-AI" },
      ...(controller ? { signal: controller.signal } : {})
    });
    if (!response.ok) throw new Error("GitHub HTTP " + response.status);
    return findUpdate(current, await response.json());
  }
  try {
    return await Promise.race([readRelease(), new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("检查更新超时"));
        if (controller) controller.abort();
      }, timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { PROJECT_URL, checkUpdate };
