"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { backgroundPatch } = require("../plugin/src/background");
const { buildBackgroundWorkflow, DEFAULTS } = require("../plugin/src/workflow");
test("background workflow edits the supplied RGBA in one pass for both photos and transparent materials", () => {
  const graph = buildBackgroundWorkflow(DEFAULTS,"source.png",{width:512,height:512},42,"暖色摄影棚");
  assert.equal(graph["4"].inputs.image,"source.png");
  assert.equal(graph["11"].class_type,"JoinImageWithAlpha");
  assert.deepEqual(graph["6"].inputs["images.image_1"],["11",0]);
  assert.deepEqual(graph["8"].inputs.latent_image,["6",2]);
  assert.match(graph["6"].inputs.prompt,/将图像的背景更换为：暖色摄影棚/);
  assert.match(graph["6"].inputs.prompt,/完整图片/);
  assert.match(graph["6"].inputs.prompt,/暖色摄影棚/);
  assert.equal(graph["10"].inputs.filename_prefix,"Ps7CE/background");
  assert.equal(graph["8"].inputs.seed,42);
  assert.throws(() => buildBackgroundWorkflow(DEFAULTS,"source.png",{width:512,height:512},42," "), /描述/);
  assert.throws(() => buildBackgroundWorkflow(DEFAULTS,null,{width:512,height:512},42,"新背景"), /取图/);
});
test("background decode restores the full frame and rejects transparent holes", () => {
  const bounds = {left:0,top:0,right:2,bottom:2};
  const result = backgroundPatch(new Uint8Array(12).fill(77),2,2,3,bounds,2,2,{width:4,height:4,mask:new Uint8Array(16).fill(255)});
  assert.equal(result.length,64); assert.ok(result.every((v,i)=>v===(i%4===3?255:77)));
  assert.throws(()=>backgroundPatch(new Uint8Array(16),2,2,4,bounds,2,2,{width:2,height:2,mask:new Uint8Array(4).fill(255)}),/背景更换结果.*透明/);
});
test("background rejects transparent letterboxes instead of moving the subject by cropping", () => {
  const data = new Uint8Array(4*4*4);
  for(let i=0;i<16;i++) data.set([180,0,220,0],i*4);
  for(let y=1;y<3;y++) for(let x=0;x<4;x++) data.set([50,90,120,255],(y*4+x)*4);
  const snapshot={width:4,height:4,mask:new Uint8Array(16).fill(255)};
  assert.throws(()=>backgroundPatch(data,4,4,4,{left:0,top:0,right:4,bottom:4},4,4,snapshot),/背景更换结果/);
  assert.equal(snapshot.backgroundFit,undefined);
});
test("background result keeps the selection coordinates and alpha while ignoring holes outside it", () => {
  const data = new Uint8Array([180,0,220,0,30,50,70,253,90,110,130,255,180,0,220,0]);
  const snapshot={width:2,height:2,mask:new Uint8Array([0,255,128,0])};
  const out=backgroundPatch(data,2,2,4,{left:0,top:0,right:2,bottom:2},2,2,snapshot);
  assert.deepEqual([...out],[0,0,0,0,30,50,70,255,90,110,130,128,0,0,0,0]);
  assert.throws(()=>backgroundPatch(data,2,2,4,{left:0,top:0,right:2,bottom:2},2,2,{...snapshot,mask:new Uint8Array([0,0,0,128])}),/背景更换结果/);
});
