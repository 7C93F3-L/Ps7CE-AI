"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {buildWorkflow,outputSize,prepareInput,validateCapabilities,DEFAULTS}=require("../plugin/src/upscale");
test("SeedVR2 graph retains the supplied official template parameters and only customizes deployment and scale",()=>{
 const graph=buildWorkflow({seedUnet:"models/seed.safetensors",seedVae:"vae/seed.safetensors"},"input.png",2);
 assert.equal(graph["52"].inputs.unet_name,"models/seed.safetensors");assert.equal(graph["51"].inputs.vae_name,"vae/seed.safetensors");
 assert.deepEqual(graph["50"].inputs,{image:["1",0],alpha:["1",1]});
 assert.equal(graph["57"].inputs.resize_type,"scale by multiplier");assert.equal(graph["57"].inputs["resize_type.multiplier"],2);assert.equal(graph["57"].inputs.scale_method,"lanczos");
 for(const id of["48","55"])assert.deepEqual([graph[id].inputs.tile_size,graph[id].inputs.overlap,graph[id].inputs.temporal_size,graph[id].inputs.temporal_overlap],[512,128,4096,8]);
 assert.equal(graph["54"].inputs.steps,1);assert.equal(graph["54"].inputs.cfg,1);assert.equal(graph["54"].inputs.denoise,1);assert.equal(graph["54"].inputs.sampler_name,"euler");assert.equal(graph["54"].inputs.scheduler,"simple");assert.equal(graph["54"].inputs.seed,959948902156062);
 assert.equal(graph["59"].inputs.color_correction_method,"none");assert.deepEqual(graph["10"].inputs.images,["59",0]);
 assert.ok(!Object.values(graph).some(node=>/CLIP|Qwen/.test(node.class_type)));
 const other=buildWorkflow(DEFAULTS,"other.png",4);assert.equal(graph["57"].inputs["resize_type.multiplier"],2);assert.equal(other["57"].inputs["resize_type.multiplier"],4);
});
test("scale validation follows the template multiplier range and even postprocessor dimensions",()=>{
 assert.deepEqual(outputSize(180,161,2),{width:360,height:322});assert.deepEqual(outputSize(180,161,4),{width:720,height:644});assert.deepEqual(outputSize(101,99,1.5),{width:152,height:148});
 for(const factor of[NaN,Infinity,0,9])assert.throws(()=>outputSize(100,100,factor),/1～8/);
 assert.throws(()=>outputSize(3000,2000,8),/过大/);assert.throws(()=>outputSize(1,1,1),/太小/);
});
test("native upscale capture removes only selection context padding and keeps soft alpha and absolute placement",()=>{
 const snap={width:4,height:2,crop:{left:10,top:20,right:14,bottom:22},foregroundRGB:new Uint8Array(24).fill(90),contextAlpha:new Uint8Array([255,255,64,255,255,255,64,255]),mask:new Uint8Array([0,255,128,0,0,255,128,0]),source:"layer",hasSelection:true};
 const result=prepareInput(snap,2);
 assert.equal(result.width,2);assert.equal(result.height,2);assert.deepEqual(result.crop,{left:11,top:20,right:13,bottom:22});
 assert.deepEqual([...result.rgba].filter((_,i)=>i%4===3),[255,32,255,32]);assert.deepEqual(result.target,{width:4,height:4});assert.equal(snap.width,4);
 const transparent={...snap,contextAlpha:new Uint8Array(8)};assert.throws(()=>prepareInput(transparent,2),/没有可放大/);
});
test("SeedVR2 capability checks are independent of Qwen and accept portable model subdirectories",()=>{
 const graph=buildWorkflow(DEFAULTS,"input",2),info={};for(const node of Object.values(graph))info[node.class_type]={};
 info.UNETLoader.input={required:{unet_name:[["remote/seed.safetensors"]]}};info.VAELoader.input={required:{vae_name:[["remote/vae.safetensors"]]}};
 assert.doesNotThrow(()=>validateCapabilities(info,{seedUnet:"remote/seed.safetensors",seedVae:"remote/vae.safetensors"}));
 assert.throws(()=>validateCapabilities(info,DEFAULTS),/模型名称/);delete info.SeedVR2Preprocess;assert.throws(()=>validateCapabilities(info,DEFAULTS),/放大节点/);
});
