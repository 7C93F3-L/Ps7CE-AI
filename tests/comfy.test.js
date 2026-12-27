"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { ComfyClient, normalizeServer } = require("../plugin/src/comfy");
const { model, DEFAULTS, usesReference, usesMarkedInput, buildWorkflow, buildEditWorkflow, buildFusionWorkflow, buildReferenceWorkflow } = require("../plugin/src/workflow");
test("portable graph uses supplied server model names and independent task inputs", () => {
  const a = buildWorkflow({ ...DEFAULTS, unet: "folder/custom.safetensors" }, "a.png", 123);
  const b = buildWorkflow(DEFAULTS, "c.png", 456);
  assert.equal(a["1"].inputs.unet_name, "folder/custom.safetensors");
  assert.equal(b["1"].inputs.unet_name, DEFAULTS.unet);
  assert.equal(a["8"].inputs.seed, 123);
  assert.equal(normalizeServer(" http://192.168.0.2:8188/ "), "http://192.168.0.2:8188");
  assert.throws(() => normalizeServer("file:///C:/ComfyUI"));
});
test("HTTP upload preserves binary payload; fallback cancellation never interrupts other jobs", async () => {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks); calls.push({ path: req.url, body });
    if (req.url.includes("/cancel")) { res.writeHead(404); return res.end("missing"); }
    if (req.url === "/upload/image") { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ name: "uploaded.png", subfolder: "test" })); }
    res.end("");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const client = new ComfyClient("http://127.0.0.1:" + server.address().port);
    const bytes = new Uint8Array([137, 80, 0, 255, 128, 13, 10]);
    assert.equal(await client.upload(bytes, "original"), "test/uploaded.png");
    assert.ok(calls[0].body.includes(Buffer.from(bytes)));
    assert.equal(await client.cancel("mine"), false);
    assert.deepEqual(calls.map(c => c.path), ["/upload/image", "/api/jobs/mine/cancel", "/queue"]);
    assert.deepEqual(JSON.parse(calls[2].body), { delete: ["mine"] });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test("failed prompt submission surfaces server validation errors without retry", async () => {
  let count = 0;
  const client = new ComfyClient(DEFAULTS.server, async () => { count++; return new Response('{"error":"missing node"}', { status: 400 }); });
  await assert.rejects(client.submit({}, {}), /missing node/);
  assert.equal(count, 1);
});
test("edit requires an instruction, retains source image input, and never inherits removal prompt", () => {
  assert.throws(() => buildEditWorkflow(DEFAULTS, "original.png", "mask.png", 1, "  "), /编辑指令/);
  assert.throws(() => buildWorkflow(DEFAULTS, "original.png", 1, "red", "unknown"), /未知/);
  const edit = buildEditWorkflow(DEFAULTS, "original.png", "mask.png", 1, "将外壳改成红色金属");
  const remove = buildWorkflow(DEFAULTS, "marked.png", 2);
  assert.equal(edit["4"].inputs.image, "original.png");
  assert.match(edit["6"].inputs.prompt, /将外壳改成红色金属/);
  assert.doesNotMatch(edit["6"].inputs.prompt, /magenta|removal/i);
  assert.equal(edit["10"].inputs.filename_prefix, "Ps7CE/edit");
  assert.match(remove["6"].inputs.prompt, /magenta/);
  assert.equal(remove["10"].inputs.filename_prefix, "Ps7CE/remove");
});
test("reference replacement preserves target/reference order and cannot submit without a reference", () => {
  assert.throws(() => buildReferenceWorkflow(DEFAULTS, "target.png", null, 3, "替换选中对象", null, "mask.png"), /参考图/);
  const graph = buildReferenceWorkflow(DEFAULTS, "target.png", "reference.png", 3, "替换左边产品", null, "mask.png");
  assert.equal(graph["4"].inputs.image, "target.png");
  assert.equal(graph["5"].inputs.image, "reference.png");
  assert.deepEqual(graph["6"].inputs["images.image_1"], ["4", 0]);
  assert.deepEqual(graph["6"].inputs["images.image_2"], ["5", 0]);
  assert.deepEqual(graph["8"].inputs.latent_image, ["13", 0]);
  assert.equal(graph["11"].inputs.image, "mask.png");
  assert.equal(graph["11"].inputs.channel, "red"); // grayscale PNG, not LoadImage's inverted alpha
  assert.equal(graph["12"].class_type, "VAEEncode");
  assert.deepEqual(graph["12"].inputs.pixels, ["4", 0]);
  assert.deepEqual(graph["13"].inputs.samples, ["12", 0]);
  assert.deepEqual(graph["13"].inputs.mask, ["14", 0]);
  assert.deepEqual(graph["14"].inputs.mask, ["11", 0]);
  assert.equal(graph["14"].inputs.expand, 8);
  assert.throws(() => buildReferenceWorkflow(DEFAULTS, "a", "b", 1, "x"), /选区遮罩/);
  assert.throws(() => buildWorkflow(DEFAULTS, "a", 1, "x", "reference", "b"), /专用选区工作流/);
  assert.match(graph["6"].inputs.prompt, /替换左边产品/);
  assert.equal(graph["10"].inputs.filename_prefix, "Ps7CE/reference");
  const normal = buildEditWorkflow(DEFAULTS, "normal.png", "mask.png", 4, "red");
  assert.equal(normal["11"].inputs.image, "mask.png");
  assert.equal(normal["5"], undefined);
  assert.equal(normal["6"].inputs["images.image_2"], undefined);
});

test("reference replacement follows free-form instructions without inheriting fusion locks", () => {
  const region = { left: .1, top: .2, right: .8, bottom: .9 };
  for (const instruction of ["将椅子换成参考款式", "只替换上衣，保留下装和人物姿势"]) {
    const graph = buildReferenceWorkflow(DEFAULTS, "original.png", "design.png", 23, instruction, region, "mask.png");
    assert.equal(graph["4"].inputs.image, "original.png"); assert.equal(graph["5"].inputs.image, "design.png");
    assert.deepEqual(graph["8"].inputs.latent_image, ["13", 0]);
    assert.match(graph["6"].inputs.prompt, /10.0% to 80.0%/);
    assert.ok(graph["6"].inputs.prompt.includes(instruction));
    assert.doesNotMatch(graph["6"].inputs.prompt, /pixels unchanged|Keep the existing material at these bounds|BOTH the upper and lower/);
  }
  assert.throws(() => buildReferenceWorkflow(DEFAULTS, "a", "b", 1, "", null, "mask.png"), /描述/);
  assert.throws(() => buildReferenceWorkflow(DEFAULTS, "a", "b", 1, "x", { ...region, right: 0 }, "mask.png"), /选区无效/);
});

test("fusion uses one relighting graph with two references and no placement or sampling mask",()=>{
  const graph=buildFusionWorkflow(DEFAULTS,"scene.png","material.png",8,"保留标识");
  assert.equal(graph["4"].inputs.image,"scene.png");assert.equal(graph["5"].inputs.image,"material.png");
  assert.deepEqual(graph["6"].inputs["images.image_1"],["4",0]);assert.deepEqual(graph["6"].inputs["images.image_2"],["5",0]);
  assert.equal(graph["6"].inputs["images.image_3"],undefined);
  for(const id of ["11","12","13","14","15"])assert.equal(graph[id],undefined);
  assert.deepEqual(graph["8"].inputs.latent_image,["6",2]);
  assert.equal(graph["8"].inputs.seed,8);assert.equal(graph["8"].inputs.steps,25);
  assert.match(graph["6"].inputs.prompt,/保留标识/);assert.match(graph["6"].inputs.prompt,/重新打光/);
  assert.equal(Object.values(graph).filter(node=>node.class_type==="KSampler").length,1);
  assert.throws(()=>buildFusionWorkflow(DEFAULTS,"scene",null,1),/素材参考/);
  assert.throws(()=>buildWorkflow(DEFAULTS,"scene",1,"","fusion"),/专用选区/);
});

test("outpaint derives a visible hole mask from RGBA without conditioning on transparent scene output", () => {
  const graph = buildWorkflow(DEFAULTS, "expanded-rgba.png", 9, "向右延续背景", "outpaint");
  assert.equal(usesMarkedInput("outpaint"), false);
  assert.equal(usesMarkedInput("edit"), false);
  assert.equal(usesReference("outpaint"), false);
  assert.equal(graph["4"].inputs.image, "expanded-rgba.png");
  assert.equal(graph["5"].class_type, "MaskToImage");
  assert.deepEqual(graph["5"].inputs.mask, ["4", 1]);
  assert.equal(graph["6"].inputs.resolution, 0);
  assert.deepEqual(graph["8"].inputs.latent_image, ["14", 0]);
  assert.deepEqual(graph["12"].inputs.pixels, ["4", 0]);
  assert.deepEqual(graph["13"].inputs.mask, ["4", 1]);
  assert.equal(graph["13"].inputs.expand, 24);
  assert.deepEqual(graph["14"].inputs.samples, ["12", 0]);
  assert.deepEqual(graph["14"].inputs.mask, ["13", 0]);
  assert.equal(graph["11"], undefined);
  assert.deepEqual(graph["6"].inputs["images.image_1"], ["4", 0]);
  assert.deepEqual(graph["6"].inputs["images.image_2"], ["5", 0]);
  assert.match(graph["6"].inputs.prompt, /向右延续背景/);
  assert.match(graph["6"].inputs.prompt, /保留已有画面的位置和大小/);
  assert.equal(graph["10"].inputs.filename_prefix, "Ps7CE/outpaint");
  const empty = buildWorkflow(DEFAULTS, "expanded-rgba.png", 9, "", "outpaint");
  assert.match(empty["6"].inputs.prompt, /完整填满<image2>白色区域/);
  assert.doesNotMatch(empty["6"].inputs.prompt, /magenta|gray area|Extension instruction/i);
  assert.equal(usesMarkedInput("remove"), true);
});
test("cutout uses a native alpha extraction workflow with optional subject instructions", () => {
  const graph = buildWorkflow(DEFAULTS, "subject.png", 12, "只保留人物", "cutout");
  assert.equal(usesReference("cutout"), false);
  assert.equal(usesMarkedInput("cutout"), false);
  assert.equal(graph["4"].inputs.image, "subject.png");
  assert.equal(graph["5"], undefined);
  assert.match(graph["6"].inputs.prompt, /transparent in the alpha channel/);
  assert.match(graph["6"].inputs.prompt, /只保留人物/);
  assert.equal(graph["10"].inputs.filename_prefix, "Ps7CE/cutout");
  assert.doesNotThrow(() => buildWorkflow(DEFAULTS, "subject.png", 12, "", "cutout"));
});


test("selected editing constrains sampling without presenting the white mask as visual reference",()=>{
  const settings={...DEFAULTS,unet:"models/custom.safetensors"};
  const graph=buildEditWorkflow(settings,"scene.png","selection.png",91,"添加一辆车");
  assert.equal(graph["1"].inputs.unet_name,settings.unet);
  assert.equal(graph["4"].inputs.image,"scene.png");
  assert.equal(graph["5"],undefined);assert.equal(graph["11"].inputs.image,"selection.png");
  assert.deepEqual(graph["6"].inputs["images.image_1"],["4",0]);assert.equal(graph["6"].inputs["images.image_2"],undefined);
  assert.deepEqual(graph["12"].inputs.pixels,["4",0]);assert.deepEqual(graph["13"].inputs.samples,["12",0]);
  assert.deepEqual(graph["13"].inputs.mask,["14",0]);assert.deepEqual(graph["14"].inputs.mask,["11",0]);
  assert.equal(graph["14"].inputs.expand,8);assert.deepEqual(graph["8"].inputs.latent_image,["13",0]);
  assert.match(graph["6"].inputs.prompt,/添加一辆车/);assert.match(graph["6"].inputs.prompt,/未要求修改/);assert.doesNotMatch(graph["6"].inputs.prompt,/蒙版|白色区域|图2/);
  assert.equal(graph["8"].inputs.seed,91);assert.equal(graph["8"].inputs.steps,25);
  assert.throws(()=>buildEditWorkflow(DEFAULTS,"scene.png",null,1,"修改"),/选区遮罩/);
  assert.throws(()=>buildWorkflow(DEFAULTS,"scene.png",1,"修改","edit"),/专用选区工作流/);
  const second=buildEditWorkflow(DEFAULTS,"other.png","other-mask.png",2,"改为蓝色");
  assert.equal(graph["11"].inputs.image,"selection.png");assert.equal(second["11"].inputs.image,"other-mask.png");
});

test("free memory accepts an empty success response and sends both cleanup flags to the configured server", async () => {
  const calls = [];
  const client = new ComfyClient("http://render.example.test:9123", async (url, options) => {
    calls.push({url, options}); return new Response("", {status:200});
  });
  await client.freeMemory();
  assert.equal(calls.length,1); assert.equal(calls[0].url,"http://render.example.test:9123/free");
  assert.equal(calls[0].options.method,"POST");
  assert.deepEqual(JSON.parse(calls[0].options.body),{unload_models:true,free_memory:true});
  const failed = new ComfyClient(DEFAULTS.server, async () => new Response("unavailable",{status:503}));
  await assert.rejects(failed.freeMemory(), /HTTP 503/);
});

test("series captures generated text when available and keeps an image without preview metadata", async () => {
  const client = new ComfyClient("http://127.0.0.1:1");
  const image = { filename: "series.png" };
  const outputs = { 10: { images: [image] }, 21: { text: ["  侧身举杯  "] } };
  client.json = async () => ({ id: { outputs } });
  const job = { model, seriesLevel: "high", promptID: "id" };
  assert.deepEqual(await client.wait(job, () => {}), image);
  assert.equal(job.seriesPrompt, "侧身举杯");
  delete outputs[21];
  assert.deepEqual(await client.wait({ model, seriesLevel: "high", promptID: "id" }, () => {}), image);
});

function previewPacket(event, header, payload = [0xff, 0xd8, 0xff, 0xd9]) {
  const meta = event === 4 ? Buffer.from(JSON.stringify(header)) : Buffer.alloc(0);
  const data = new Uint8Array(8 + meta.length + payload.length);
  const view = new DataView(data.buffer);
  view.setUint32(0, event);
  view.setUint32(4, event === 4 ? meta.length : header);
  data.set(meta, 8);
  data.set(payload, 8 + meta.length);
  return data.buffer;
}

test("preview negotiation and delivery isolate sampler frames by job and node without affecting polling", async t => {
  let socket, sent, closed = false;
  const original = global.WebSocket;
  t.after(() => { global.WebSocket = original; });
  global.WebSocket = class {
    constructor(url) { this.url = url; socket = this; }
    send(data) { sent = JSON.parse(data); }
    close() { closed = true; }
  };
  const client = new ComfyClient("https://comfy.test:8188");
  const frames = [], progress = [];
  const job = { model: { nodes: { sampler: "45", output: "77" } }, onPreview: (data, type) => frames.push([type, ...new Uint8Array(data)]) };
  const meta = { prompt_id: "mine", node_id: "45", image_type: "image/jpeg" };
  const emit = data => socket.onmessage({ data });
  const step = id => emit(JSON.stringify({ type: "progress", data: { prompt_id: id, node: "45", value: 1, max: 25 } }));
  client.json = async (path, body) => {
    if (path === "/prompt") {
      assert.equal(body.extra_data.preview_method, "latent2rgb");
      assert.equal(body.client_id, client.clientID);
      return { prompt_id: "mine" };
    }
    assert.equal(path, "/history/mine");
    assert.equal(socket.url, "wss://comfy.test:8188/ws?clientId=" + client.clientID);
    assert.equal(socket.binaryType, "arraybuffer");
    socket.onopen();
    assert.equal(sent.data.supports_preview_metadata, true);
    step("other");
    emit(previewPacket(1, 1));
    step("mine");
    emit(previewPacket(1, 1));
    emit(previewPacket(1, 1));
    assert.equal(frames.length, 1);
    emit(JSON.stringify({ type: "feature_flags", data: { supports_preview_metadata: true } }));
    step("mine");
    emit(previewPacket(1, 1));
    emit(previewPacket(4, { ...meta, prompt_id: "other" }));
    emit(previewPacket(4, { ...meta, node_id: "8" }));
    emit(previewPacket(4, meta, [0, 0, 0, 0]));
    emit(previewPacket(4, meta).slice(0, 15));
    emit(previewPacket(3, 1));
    emit(new ArrayBuffer(1));
    emit("invalid JSON");
    assert.equal(frames.length, 1);
    emit(previewPacket(4, meta));
    emit(previewPacket(4, { ...meta, image_type: "image/png" }, [137, 80, 78, 71]));
    job.cancelled = true;
    emit(previewPacket(4, meta));
    job.cancelled = false;
    socket.onerror();
    return { mine: { outputs: { 77: { images: [{ filename: "done.png" }] } } } };
  };
  await client.submit({}, job);
  assert.equal((await client.wait(job, msg => progress.push(msg))).filename, "done.png");
  assert.ok(closed);
  emit(previewPacket(4, meta));
  assert.deepEqual(progress, ["生成中 1 / 25", "生成中 1 / 25"]);
  assert.deepEqual(frames, [
    ["image/jpeg", 255, 216, 255, 217], ["image/jpeg", 255, 216, 255, 217],
    ["image/png", 137, 80, 78, 71]
  ]);
});

test("a disabled preview or unavailable WebSocket requests no decoding and still retrieves output", async t => {
  const original = global.WebSocket;
  t.after(() => { global.WebSocket = original; });
  const client = new ComfyClient(DEFAULTS.server);
  client.json = async (path, body) => {
    if (path === "/prompt") {
      assert.equal(body.extra_data.preview_method, "none");
      return { prompt_id: "id" };
    }
    return { id: { outputs: { 10: { images: [{ filename: "done.png" }] } } } };
  };
  await client.submit({}, {});
  global.WebSocket = undefined;
  const job = { model, onPreview: () => assert.fail("unexpected frame") };
  await client.submit({}, job);
  assert.equal((await client.wait(job, () => {})).filename, "done.png");
});

test("a transient history failure and download failure recover without resubmitting", async () => {
  const paths = [];
  const client = new ComfyClient(DEFAULTS.server, async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (paths.filter(p => p === path).length === 1) return new Response("busy", {status:503});
    if (path === "/view") return new Response(new Uint8Array([2,3]));
    return Response.json({ id: {outputs:{10:{images:[{filename:"ready.png"}]}}} });
  });
  const output = await client.wait({model,promptID:"id"}, () => {});
  assert.deepEqual([...await client.download(output)], [2,3]);
  assert.deepEqual(paths, ["/history/id","/history/id","/view","/view"]);
});
test("a lost submission response is recovered only by the same task ID", async () => {
  const paths = [], job = {};
  const client = new ComfyClient(DEFAULTS.server, async url => {
    const path = new URL(url).pathname; paths.push(path);
    if (path === "/prompt") throw Error("disconnected");
    return Response.json(path === "/queue" ? {queue_running:[[1,job.promptID]]} : {});
  });
  await client.submit({},job);
  assert.deepEqual(paths, ["/prompt","/history/"+job.promptID,"/queue"]);
});
test("request deadlines include body parsing and pending GETs can be stopped", async () => {
  const client = new ComfyClient(DEFAULTS.server, async () => ({ok:true, json: () => new Promise(()=>{})}));
  client.timeout = 20;
  await assert.rejects(client.json("/object_info"), /超时/);
  const query = client.json("/queue");
  client.stopReading();
  await assert.rejects(query, /已取消/);
  assert.equal(client.readers.size,0);
});
