"use strict";
const { concat, ascii } = require("./png");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function uuid() { return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === "x" ? r : (r & 3) | 8).toString(16); }); }
function normalizeServer(value) {
  const text = String(value).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[a-z0-9.\-\[\]:]+$/i.test(text)) throw new Error("服务地址应类似 http://127.0.0.1:8188，不要附加路径。");
  return text;
}
// ComfyUI sends a big-endian event id followed by either a JSON length or an image format.
function receivePreview(data, job, sampler, allowLegacy) {
  if (!job.onPreview || !(data instanceof ArrayBuffer) || data.byteLength < 12 || data.byteLength > 4194304) return;
  const view = new DataView(data), event = view.getUint32(0), header = view.getUint32(4);
  let offset = 8, mime;
  if (event === 4) {
    if (header > 4096 || offset + header + 4 > data.byteLength) return;
    // The server serializes metadata with ASCII escapes. UXP need not provide TextDecoder.
    const meta = JSON.parse(String.fromCharCode(...new Uint8Array(data, offset, header)));
    if (meta.prompt_id !== job.promptID || String(meta.node_id) !== sampler) return;
    offset += header;
    mime = meta.image_type;
  } else if (event === 1 && allowLegacy) {
    mime = header === 1 ? "image/jpeg" : header === 2 ? "image/png" : null;
  } else return;
  if ((mime === "image/jpeg" && view.getUint16(offset) === 0xffd8) ||
      (mime === "image/png" && view.getUint32(offset) === 0x89504e47)) {
    job.onPreview(data.slice(offset), mime);
  }
}
class ComfyClient {
  constructor(server, fetchFn = fetch) {
    this.server = normalizeServer(server);
    this.fetch = fetchFn;
    this.clientID = uuid();
    this.readers = new Set();
    this.timeout = 30000;
  }
  stopReading() {
    this.stopped = true;
    for (const stop of this.readers) stop();
  }
  async request(path, options = {}, read = response => response) {
    const get = !options.method;
    if (get && this.stopped) throw new Error("已取消。");
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer, stop;
    let receivedResponse = false;
    const fetchResponse = async () => {
      const response = await this.fetch(this.server + path, { ...options, ...(controller ? { signal: controller.signal } : {}) });
      receivedResponse = true;
      if (!response.ok) {
        const error = new Error("ComfyUI HTTP " + response.status + "：" + (await response.text()).slice(0, 1600));
        error.status = response.status; throw error;
      }
      return read(response);
    };
    try {
      // Include body consumption in the deadline, even on hosts without AbortController.
      return await Promise.race([fetchResponse(), new Promise((_, reject) => {
        function interrupt(message) {
          reject(new Error(message));
          if (controller) controller.abort();
        }
        stop = () => interrupt("已取消。");
        if (get) this.readers.add(stop);
        timer = setTimeout(() => interrupt("ComfyUI 请求超时，请检查连接。"), this.timeout);
      })]);
    } catch (error) {
      if (error.status || /超时|已取消/.test(error.message)) throw error;
      const failure = new Error("无法连接 ComfyUI（" + this.server + "）：" + error.message);
      failure.unreachable = !receivedResponse;
      throw failure;
    } finally {
      clearTimeout(timer);
      this.readers.delete(stop);
    }
  }
  async retryRead(read) {
    for (let attempt = 0; ; attempt++) {
      if (this.stopped) throw new Error("已取消。");
      try { return await read(); }
      catch (error) {
        if (this.stopped || attempt >= 2 || (error.status && error.status < 500 && ![408, 429].includes(error.status))) throw error;
        await sleep(350 * (attempt + 1));
      }
    }
  }
  async json(path, body) {
    const options = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    return this.request(path, options, response => response.json());
  }
  async isRunning({ starting = false } = {}) {
    // A slow server, HTTP error or unrelated responder is not a vacant port.
    let stats;
    try { stats = await this.json("/system_stats"); }
    catch (error) {
      if (error.unreachable || (starting && (error.status === 503 || /^ComfyUI 请求超时/.test(error.message)))) return false;
      throw new Error("地址无响应或已被占用，请检查端口。");
    }
    if (!stats || !stats.system || !Array.isArray(stats.devices)) throw new Error("该端口未返回 ComfyUI 信息。");
    return true;
  }
  async freeMemory() {
    // /free returns an empty HTTP 200 response; it acknowledges queued cleanup.
    await this.request("/free", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }) });
  }
  async check(model, settings, seriesLevel = null, operation = null) {
    const [stats, info] = await Promise.all([operation ? null : this.retryRead(() => this.json("/system_stats")), this.retryRead(() => this.json("/object_info"))]);
    model.validateCapabilities(info, settings, seriesLevel, operation);
    return { stats, info };
  }
  async upload(bytes, label) {
    const boundary = "Ps7CE" + uuid().replace(/-/g, ""), filename = "ps7ce-" + uuid() + "-" + label + ".png";
    const body = concat([
      ascii("--" + boundary + '\r\nContent-Disposition: form-data; name="image"; filename="' + filename + '"\r\nContent-Type: image/png\r\n\r\n'), bytes,
      ascii("\r\n--" + boundary + '\r\nContent-Disposition: form-data; name="type"\r\n\r\ninput\r\n--' + boundary + "--\r\n")
    ]);
    const result = await this.request("/upload/image", { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=" + boundary }, body: body.buffer }, response => response.json());
    return (result.subfolder ? result.subfolder + "/" : "") + result.name;
  }
  async submit(graph, job) {
    // New servers accept our UUID; old ones return their own prompt_id. Never retry POST.
    job.promptID = uuid();
    let result;
    try {
      result = await this.json("/prompt", {
        prompt: graph, prompt_id: job.promptID, client_id: this.clientID,
        extra_data: { preview_method: job.onPreview && typeof WebSocket !== "undefined" ? "latent2rgb" : "none" }
      });
    } catch (error) {
      if (job.cancelled || error.status) throw error;
      // The server may have accepted the request before the connection dropped.
      // Recover only a positively identified job. Never submit the graph twice.
      try {
        const history = await this.json("/history/" + job.promptID);
        if (history[job.promptID]) return job.promptID;
        const queue = await this.json("/queue");
        if (this.inQueue(queue, job.promptID)) return job.promptID;
      } catch (_) { /* Keep the original submission error. */ }
      throw error;
    }
    job.promptID = result.prompt_id;
    if (!job.promptID) throw new Error("ComfyUI 未返回任务编号。");
    return job.promptID;
  }
  async cancel(promptID) {
    if (!promptID) return false;
    try {
      const result = await this.json("/api/jobs/" + encodeURIComponent(promptID) + "/cancel", {});
      return result.cancelled === true;
    } catch (error) {
      if (error.status !== 404 && error.status !== 405) throw error;
      // Older servers lack atomic targeted cancellation. Delete only our queued item;
      // an already running job may finish, but its result will never be applied.
      await this.request("/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ delete: [promptID] }) });
      return false;
    }
  }
  inQueue(queue, id) {
    return ["queue_running", "queue_pending"].some(key => (queue[key] || []).some(item => item[1] === id));
  }
  async wait(job, onProgress) {
    const { nodes } = job.model;
    let socket = null, legacyStep = false, taggedPreviews = false;
    if (typeof WebSocket !== "undefined") {
      try {
        socket = new WebSocket(this.server.replace(/^http/, "ws") + "/ws?clientId=" + this.clientID);
        socket.onmessage = event => {
          if (!socket || job.cancelled) return;
          try {
            if (typeof event.data !== "string") {
              const allowLegacy = legacyStep && !taggedPreviews;
              legacyStep = false;
              receivePreview(event.data, job, nodes.sampler, allowLegacy);
              return;
            }
            const msg = JSON.parse(event.data), d = msg.data || {};
            if (msg.type === "feature_flags") taggedPreviews = !!d.supports_preview_metadata;
            // Older servers send one untagged frame after a matching sampler step.
            legacyStep = msg.type === "progress" && d.prompt_id === job.promptID && String(d.node) === nodes.sampler;
            if (d.prompt_id !== job.promptID) return;
            if (job.seriesLevel && String(d.node) === nodes.describe && (msg.type === "executing" || msg.type === "progress")) {
              onProgress("读图并构思新画面…");
              return;
            }
            if (msg.type === "progress") onProgress("生成中 " + d.value + " / " + d.max);
            if (msg.type === "executing" && d.node) onProgress(String(d.node) === nodes.conditioning ? "理解图像与描述…" : String(d.node) === nodes.sampler ? "生成中…" : "处理图像…");
          } catch (_) { /* Ignore malformed events and preview failures. */ }
        };
        socket.onerror = () => {}; // Polling remains authoritative.
        if (job.onPreview) {
          socket.binaryType = "arraybuffer";
          socket.onopen = () => {
            if (!socket || job.cancelled) return;
            try { socket.send(JSON.stringify({ type: "feature_flags", data: { supports_preview_metadata: true } })); }
            catch (_) { /* Servers without negotiation can still send legacy frames. */ }
          };
        }
      } catch (_) { /* WebSocket availability does not block the task. */ }
    }
    let misses = 0, polls = 0;
    try {
      for (;;) {
        if (job.cancelled) throw new Error("已取消。本次结果不会回填。");
        const history = await this.retryRead(() => this.json("/history/" + encodeURIComponent(job.promptID)));
        const result = history[job.promptID];
        if (result) {
          if (result.status && result.status.status_str === "error") {
            const failure = (result.status.messages || []).find(m => m[0] === "execution_error" || m[0] === "execution_interrupted");
            throw new Error("生成失败：" + (failure ? failure[1].exception_message || failure[0] : JSON.stringify(result.status)));
          }
          const images = result.outputs && result.outputs[nodes.output] && result.outputs[nodes.output].images;
          if (images && images.length) {
            if (job.seriesLevel) {
              const preview = result.outputs[nodes.description];
              const text = preview && preview.text;
              const description = Array.isArray(text) ? text[0] : text;
              // A missing diagnostic preview must not discard a successfully generated image.
              if (typeof description === "string" && description.trim()) job.seriesPrompt = description.trim();
            }
            return images[0];
          }
          if (result.status && result.status.completed) throw new Error("任务已完成但没有输出图像。");
        }
        // History is authoritative. A queue lookup is only a progress hint.
        if (misses || polls++ % 4 === 0) {
          let queue;
          try { queue = await this.json("/queue"); }
          catch (error) { if (job.cancelled) throw error; }
          if (queue && !result && !this.inQueue(queue, job.promptID)) {
            if (++misses >= 5) throw new Error("任务已离开队列但没有可用结果，可能已被外部取消。");
          } else misses = 0;
          if (queue && (queue.queue_pending || []).some(item => item[1] === job.promptID)) onProgress("排队中…");
        }
        await sleep(1200);
      }
    } finally {
      const connection = socket;
      socket = null;
      try { if (connection) connection.close(); } catch (_) { /* Already disconnected. */ }
    }
  }
  async download(image) {
    const query = ["filename", "subfolder", "type"].map(k => k + "=" + encodeURIComponent(image[k] || (k === "type" ? "output" : ""))).join("&");
    return new Uint8Array(await this.retryRead(() => this.request("/view?" + query, {}, response => response.arrayBuffer())));
  }
}
module.exports = { ComfyClient, normalizeServer, uuid };
