"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const { ComfyClient, normalizeServer } = require("../plugin/src/comfy");
const { model, DEFAULTS, buildWorkflow, buildEditWorkflow, buildFusionWorkflow, buildReferenceWorkflow, buildGenerationWorkflow, buildStyleWorkflow, buildFreeWorkflow, buildBackgroundWorkflow } = require("../plugin/src/workflow");
function graphs(settings, image) {
  const size={width:512,height:512};
  return [
    ...["remove","outpaint","cutout","enhance"].map(op=>buildWorkflow(settings,image,7,"修改描述",op)),
    buildEditWorkflow(settings,image,"mask.png",7,"修改描述"),
    buildFusionWorkflow(settings,image,"reference.png",7,"融合描述"),
    buildReferenceWorkflow(settings,image,"reference.png",7,"替换描述",null,"mask.png"),
    buildGenerationWorkflow(settings,size,7,"花瓶"),
    buildStyleWorkflow(settings,size,7,"花瓶",image,"参考图.png","transfer"),
    buildStyleWorkflow(settings,size,7,"花瓶",null,"参考图.png","scene"),
    buildStyleWorkflow(settings,size,7,"",null,"参考图.png","scene"),
    buildFreeWorkflow(settings,size,7,"山林小屋"),
    buildFreeWorkflow(settings,size,7,"修改背景",image),
    buildBackgroundWorkflow(settings,image,size,7,"公园")
  ];
}
function capabilities(settings) {
  const info={};
  for(const file of fs.readdirSync(path.resolve(__dirname,"../plugin/src/models/qwen21/workflows"))) {
    const graph=require("../plugin/src/models/qwen21/workflows/"+file);
    for(const node of Object.values(graph)) info[node.class_type]={};
  }
  for(const [node,input,key] of [["UNETLoader","unet_name","unet"],["CLIPLoader","clip_name","clip"],["VAELoader","vae_name","vae"]]) info[node].input={required:{[input]:[[settings[key]]]}};
  return info;
}
test("all workflows apply the target device's complete model names without changing shared templates",()=>{
  const settings={...DEFAULTS,unet:"主模型/Qwen21-local.safetensors",clip:"编码器/encoder-local.safetensors",vae:"VAE/decoder-local.safetensors"};
  for(const graph of graphs(settings,"输入/上传图片.png")) {
    assert.equal(graph["1"].inputs.unet_name,settings.unet);
    assert.equal(graph["2"].inputs.clip_name,settings.clip);
    assert.equal(graph["3"].inputs.vae_name,settings.vae);
  }
  assert.equal(graphs(DEFAULTS,"other.png")[0]["1"].inputs.unet_name,DEFAULTS.unet);
  for(const origin of ["http://localhost:9000/","https://comfy.example.test:9443/","http://[::1]:8189/"]) assert.equal(normalizeServer(origin),origin.slice(0,-1));
});
test("capability check, upload, submission, history and download use one configured non-default endpoint",async()=>{
  const settings={...DEFAULTS,unet:"models/主模型.safetensors",clip:"encoders/编码器.safetensors",vae:"decoders/图像解码.safetensors"};
  const image={filename:"结果 image.png",subfolder:"输出/设备乙",type:"output"}, bytes=Buffer.from([137,80,78,71,0,255]);
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const body=Buffer.concat(chunks),url=new URL(req.url,"http://localhost");requests.push(url.pathname);
    res.setHeader("Content-Type","application/json");
    if(url.pathname==="/system_stats")return res.end(JSON.stringify({system:{comfyui_version:"portable-test"}}));
    if(url.pathname==="/object_info")return res.end(JSON.stringify(capabilities(settings)));
    if(url.pathname==="/upload/image") {
      assert.ok(body.includes(bytes));return res.end(JSON.stringify({name:"上传 image.png",subfolder:"输入/设备乙"}));
    }
    if(url.pathname==="/prompt") {
      const graph=JSON.parse(body).prompt;assert.equal(graph["1"].inputs.unet_name,settings.unet);
      assert.equal(graph["4"].inputs.image,"输入/设备乙/上传 image.png");
      return res.end(JSON.stringify({prompt_id:"portable-job"}));
    }
    if(url.pathname==="/history/portable-job")return res.end(JSON.stringify({"portable-job":{outputs:{"10":{images:[image]}},status:{completed:true}}}));
    if(url.pathname==="/view") {
      assert.equal(url.searchParams.get("filename"),image.filename);assert.equal(url.searchParams.get("subfolder"),image.subfolder);
      res.setHeader("Content-Type","image/png");return res.end(bytes);
    }
    res.writeHead(404);res.end("not found");
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    settings.server="http://127.0.0.1:"+server.address().port;
    const client=new ComfyClient(settings.server);await client.check(model, settings);
    const uploaded=await client.upload(new Uint8Array(bytes),"portable");
    const graph=buildBackgroundWorkflow(settings,uploaded,{width:512,height:512},7,"新背景"),job={ model };
    await client.submit(graph,job);const output=await client.wait(job,()=>{});
    assert.deepEqual(output,image);assert.deepEqual(Buffer.from(await client.download(output)),bytes);
    for(const route of ["/system_stats","/object_info","/upload/image","/prompt","/history/portable-job","/view"])assert.ok(requests.includes(route),route);
  } finally { server.closeAllConnections();await new Promise(resolve=>server.close(resolve)); }
});

test("only automatic style series requires generation and preview nodes", async () => {
  const info = capabilities(DEFAULTS), client = new ComfyClient(DEFAULTS.server);
  client.json = async url => url === "/object_info" ? info : {};
  await client.check(model, DEFAULTS);
  await assert.rejects(client.check(model, DEFAULTS, "high"), /TextGenerateV2.*按描述生成/);
  for (const name of ["TextGenerateV2", "StringConcatenate", "PreviewAny"]) info[name] = {};
  await client.check(model, DEFAULTS, "high");
  await assert.rejects(client.check(model, DEFAULTS, "medium"), /ImageScale/);
  info.ImageScale = {};
  await client.check(model, DEFAULTS, "low");
});

test("Qwen checks only nodes used by the selected mode, including dynamically attached nodes", () => {
  const modes = ["remove","outpaint","cutout","enhance","edit","fusion","reference","generate","transfer","create","create","text","free","background","free-canvas","create"];
  const variants = graphs(DEFAULTS,"input.png");
  variants.push(buildFreeWorkflow(DEFAULTS, {width:512,height:512}, 7, "夜景", "input.png", [], "canvas"));
  variants.push(buildStyleWorkflow(DEFAULTS,{width:512,height:512},7,"",null,"ref.png","scene",false,"medium"));
  const full = capabilities(DEFAULTS);
  variants.forEach((graph,index) => {
    const info = {};
    for (const {class_type:type} of Object.values(graph)) info[type] = full[type] || {};
    const level = index === 10 ? "high" : index === 15 ? "medium" : null;
    model.validateCapabilities(info,DEFAULTS,level,modes[index]);
    for (const node of Object.keys(info)) {
      assert.throws(() => model.validateCapabilities({...info,[node]:null},DEFAULTS,level,modes[index]), new RegExp(node));
    }
  });
});
