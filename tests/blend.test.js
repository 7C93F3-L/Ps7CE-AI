"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { featherInside, matchBoundary, finishPatch, matchExtensionEdges } = require("../plugin/src/blend");
test("automatic outpaint matches all four edges only in new pixels and fades to the unmodified result", () => {
  const width = 100, height = 100, mask = new Uint8Array(10000).fill(255);
  for (let y = 40; y < 60; y++) mask.fill(0, y * width + 40, y * width + 60);
  const info = { automatic: true, content: { left: 40, top: 40, right: 60, bottom: 60 } };
  const rgb = new Uint8Array(30000).fill(90), generated = new Uint8Array(30000).fill(110);
  const target = { width, height, mask, contextAlpha: mask.map(a => 255-a), rgb, outpaintInfo: info, blendRadius: 4 };
  matchExtensionEdges(generated, target);
  const at = (x,y) => generated[(y * width + x) * 3];
  for (const [x,y] of [[39,50], [60,50], [50,39], [50,60]]) assert.equal(at(x,y), 90);
  assert.equal(at(40,50), 110);
  assert.equal(at(76,50), 100);
  assert.equal(at(99,50), 110);
  assert.equal(at(39,39), 110);
  assert.ok(rgb.every(v => v === 90));
  generated.fill(110);
  info.automatic = false;
  matchExtensionEdges(generated, target);
  assert.ok(generated.every(v => v === 110));
});
test("inner feather never expands a selection or increases fractional alpha", () => {
  const w = 20, h = 20, mask = new Uint8Array(w * h);
  for (let y = 3; y < 17; y++) for (let x = 3; x < 17; x++) mask[y * w + x] = x === 3 ? 64 : 255;
  const alpha = featherInside(mask, w, h, 4);
  for (let i = 0; i < mask.length; i++) assert.ok(alpha[i] <= mask[i]);
  assert.equal(alpha[10 * w + 10], 255);
  assert.ok(alpha[10 * w + 3] < 64);
});
test("boundary fit corrects a known color offset without copying the removed foreground", () => {
  const w = 64, h = 64, mask = new Uint8Array(w * h), original = new Uint8Array(w * h * 3).fill(100), generated = new Uint8Array(w * h * 3).fill(90);
  for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) {
    const i = y * w + x; mask[i] = 255;
    original[i * 3] = 200; // Removed object: must not influence context matching.
  }
  const result = matchBoundary(original, generated, mask, w, h, 4);
  for (let i = 0; i < mask.length; i++) assert.equal(result[i * 3], mask[i] ? 100 : 90);
});
test("outpaint preserves selection alpha at the join instead of leaving an extra translucent seam", () => {
  const mask = new Uint8Array([0, 255, 255, 0, 128, 255]);
  const original = new Uint8Array(18).fill(100), generated = new Uint8Array(18).fill(90);
  const patch = finishPatch(original, generated, mask, 3, 2, 12, "outpaint");
  for (let i = 0; i < mask.length; i++) assert.equal(patch[i * 4 + 3], mask[i]);
  const removal = finishPatch(original, generated, mask, 3, 2, 12, "remove");
  assert.ok(removal[7] < 255);
});
test("transparent unfilled canvas is excluded from outpaint boundary color fitting", () => {
  const w = 64, h = 64, mask = new Uint8Array(w * h), alpha = new Uint8Array(w * h).fill(255);
  const original = new Uint8Array(w * h * 3).fill(100), generated = new Uint8Array(w * h * 3).fill(90);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x < 18) { alpha[i] = 0; original.fill(120, i * 3, i * 3 + 3); }
    if (x >= 20 && x < 44 && y >= 20 && y < 44) mask[i] = 255;
  }
  const corrected = matchBoundary(original, generated, mask, w, h, 4, alpha);
  assert.equal(corrected[(32 * w + 32) * 3], 100);
});


test("outpaint overlap fades into opaque original content without feathering blank canvas", () => {
  const { outpaintLayer } = require("../plugin/src/blend");
  const w=96,h=64,mask=new Uint8Array(w*h),sourceAlpha=new Uint8Array(w*h),generatedAlpha=new Uint8Array(w*h).fill(255);
  const original=new Uint8Array(w*h*3).fill(100),generated=new Uint8Array(w*h*3).fill(90);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++) { const i=y*w+x; mask[i]=x>=48?255:0; sourceAlpha[i]=x<48?255:0; }
  const result=outpaintLayer(original,generated,mask,w,h,8,sourceAlpha,generatedAlpha);
  assert.equal(result.overlap,16);
  for(let x=0;x<w;x++) {
    const i=32*w+x;
    if(x>=48) assert.equal(result.alpha[i],255);
    else if(x<=32) assert.equal(result.alpha[i],0);
    else assert.ok(result.alpha[i]>0 && result.alpha[i]<255);
    assert.equal(result.rgb[i*3],100); // The same color correction continues through retained RGB.
  }
  for(let x=33;x<48;x++) assert.ok(result.alpha[32*w+x]>=result.alpha[32*w+x-1]);
  assert.equal(mask[32*w+47],0); assert.equal(generated[0],90); // Inputs remain reusable.
});

test("overlap never reveals unselected transparent holes, incomplete generated content or soft source edges", () => {
  const { outpaintLayer }=require("../plugin/src/blend");
  const mask=new Uint8Array([0,0,0,0,0,128,255]),sourceAlpha=new Uint8Array([255,0,64,255,255,0,0]),generatedAlpha=new Uint8Array([255,255,255,0,255,255,255]);
  const result=outpaintLayer(new Uint8Array(21),new Uint8Array(21),mask,7,1,4,sourceAlpha,generatedAlpha);
  assert.equal(result.alpha[1],0); assert.equal(result.alpha[2],0); assert.equal(result.alpha[3],0);
  assert.ok(result.alpha[4]>0); assert.equal(result.alpha[5],128); assert.equal(result.alpha[6],255);
});


test("outpaint color correction does not extrapolate a seam-only cast into distant new content",()=>{
  const {outpaintLayer}=require("../plugin/src/blend"),w=128,h=128;
  const original=new Uint8Array(w*h*3).fill(100),generated=new Uint8Array(w*h*3).fill(120),mask=new Uint8Array(w*h),alpha=new Uint8Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;
    if(y>=64)mask[i]=255;
    else{alpha[i]=255;generated.fill(y>=40?80:100,i*3,i*3+3);}
  }
  const result=outpaintLayer(original,generated,mask,w,h,12,alpha,new Uint8Array(w*h).fill(255));
  assert.equal(result.rgb[(64*w+64)*3],120);
  assert.equal(result.rgb[(127*w+64)*3],120);
});

test("outpaint color reference ignores transparent RGB and rejects structural outliers",()=>{
  const {outpaintLayer}=require("../plugin/src/blend"),w=128,h=128;
  const original=new Uint8Array(w*h*3).fill(100),generated=new Uint8Array(w*h*3).fill(90),mask=new Uint8Array(w*h),alpha=new Uint8Array(w*h).fill(255);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;if(y>=64){mask[i]=255;alpha[i]=0;}
    if(y<64&&x<80){alpha[i]=0;original.fill(250,i*3,i*3+3);}
    if(y<64&&x>=80&&x<90)original.fill(250,i*3,i*3+3);
  }
  const result=outpaintLayer(original,generated,mask,w,h,12,alpha,new Uint8Array(w*h).fill(255));
  assert.equal(result.rgb[(100*w+100)*3],100);
  assert.equal(original[(20*w+2)*3],250);
});
