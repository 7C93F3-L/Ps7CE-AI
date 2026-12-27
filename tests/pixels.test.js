"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { cropBounds, workingSize, resize, maskedRGBA, placeBuffer, mark, selectionRegion, placeAlpha, edgeTransparency, prepareOutpaint, outpaintRGBA, assertOutpaintCoverage, cutoutMask } = require("../plugin/src/pixels");

test("automatic outpaint follows edge transparency but leaves enclosed holes and opaque pixels unchanged", () => {
  const alpha = new Uint8Array([
    0,0,0,0,0,0,0,
    0,255,255,255,255,255,0,
    0,255,0,255,128,255,0,
    0,255,255,255,255,255,0,
    0,0,128,255,0,0,0
  ]);
  const edges = edgeTransparency(alpha, 7, 5), result = prepareOutpaint(edges, alpha).mask;
  assert.equal(result[16], 0); assert.equal(result[18], 0); // enclosed holes
  assert.equal(result[30], 127); // soft edge keeps original alpha
  assert.equal(result[0], 255); assert.equal(result[8], 0);
  const opaque = new Uint8Array(9).fill(255); opaque[4] = 0;
  assert.throws(() => edgeTransparency(opaque,3,3), /四周没有透明/);
  assert.throws(() => prepareOutpaint(edgeTransparency(new Uint8Array(9),3,3), new Uint8Array(9)), /周边没有/);
  assert.throws(() => edgeTransparency(new Uint8Array(3),2,2), /尺寸/);
});
test("automatic and two-island selections encode the same left/right holes and never cover original pixels", () => {
  const width=12,height=8,alpha=new Uint8Array(width*height),selection=new Uint8Array(width*height),rgb=new Uint8Array(width*height*3).fill(90);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    const i=y*width+x;
    if(x>=4&&x<8)alpha[i]=255;else selection[i]=255;
  }
  const automatic=prepareOutpaint(edgeTransparency(alpha,width,height),alpha).mask;
  assert.deepEqual(automatic,prepareOutpaint(selection,alpha).mask);
  const input=outpaintRGBA(rgb,automatic);
  const patch=require("../plugin/src/blend").finishPatch(rgb,new Uint8Array(rgb.length).fill(120),automatic,width,height,8,"outpaint",alpha);
  for(let i=0;i<alpha.length;i++) {
    assert.equal(input[i*4+3],alpha[i]);
    assert.equal(255-input[i*4+3],automatic[i]); // Native LoadImage mask used by the sampler.
    assert.equal(patch[i*4+3],alpha[i]===255?0:255);
  }
});
test("feathered irregular selection preserves every original alpha, including zero outside", () => {
  const mask = new Uint8Array([0, 1, 64, 128, 254, 255, 0, 0, 255]);
  const rgb = Uint8Array.from({ length: 27 }, (_, i) => (i * 37) % 256);
  const rgba = maskedRGBA(rgb, mask);
  for (let i = 0; i < mask.length; i++) {
    assert.equal(rgba[i * 4 + 3], mask[i]);
    assert.deepEqual([...rgba.subarray(i * 4, i * 4 + 3)], mask[i] ? [...rgb.subarray(i * 3, i * 3 + 3)] : [0, 0, 0]);
  }
});
test("trimmed PS pixels retain their absolute location and transparent RGB is matted", () => {
  const crop = { left: 10, top: 20, right: 14, bottom: 23 };
  const actual = { left: 11, top: 21, right: 13, bottom: 22 };
  const mask = placeBuffer(new Uint8Array([255, 64]), 2, 1, 1, actual, crop, true);
  assert.deepEqual([...mask], [0, 0, 0, 0, 0, 255, 64, 0, 0, 0, 0, 0]);
  const rgb = placeBuffer(new Uint8Array([20, 40, 60, 255, 0, 0, 0, 0]), 2, 1, 4, actual, crop);
  assert.deepEqual([...rgb.subarray(15, 21)], [20, 40, 60, 255, 255, 255]);
  assert.throws(() => placeBuffer(new Uint8Array(6), 2, 1, 3, { ...actual, right: 15 }, crop), /比例/);
});
test("crop clips off-canvas selections and rejects excessive allocations", () => {
  assert.deepEqual(cropBounds({ left: -20, top: -10, right: 100, bottom: 100 }, 300, 200), { left: 0, top: 0, right: 164, bottom: 164 });
  assert.throws(() => cropBounds({ left: -500, top: -500, right: -400, bottom: -400 }, 100, 100), /画布之外/);
  assert.throws(() => cropBounds({ left: 0, top: 0, right: 6000, bottom: 6000 }, 10000, 10000), /1600 万像素/);
});
test("working image uses multiples of 32; constant colors survive resampling", () => {
  for (const [w, h] of [[748, 984], [10000, 2000], [1, 3], [100, 4000]]) {
    const size = workingSize(w, h, 1024);
    assert.equal(size.width % 32, 0); assert.equal(size.height % 32, 0);
    assert.ok(size.width <= 1024 && size.height <= 1024);
  }
  const rgb = new Uint8Array(4 * 4 * 3).fill(77);
  assert.ok(resize(rgb, 4, 4, 11, 7, 3).every(v => v === 77));
  assert.deepEqual([...mark(new Uint8Array([10, 20, 30, 40, 50, 60]), new Uint8Array([0, 255]), 1)], [10, 20, 30, 255, 0, 255]);
});
test("placement region is normalized to the crop and includes disjoint soft selection pixels", () => {
  const mask = new Uint8Array(10 * 8);
  mask[2 * 10 + 1] = 1; mask[6 * 10 + 7] = 255;
  assert.deepEqual(selectionRegion(mask, 10, 8), { left: 0.1, top: 0.25, right: 0.8, bottom: 0.875 });
  assert.deepEqual(selectionRegion(new Uint8Array(4).fill(255), 2, 2), { left: 0, top: 0, right: 1, bottom: 1 });
  assert.throws(() => selectionRegion(new Uint8Array(4), 2, 2), /非空选区/);
  assert.throws(() => selectionRegion(mask, 9, 8), /尺寸不一致/);
});
test("trimmed RGB bounds yield opaque source pixels and transparent newly expanded canvas", () => {
  const crop = { left: 0, top: 0, right: 4, bottom: 2 }, actual = { left: 0, top: 0, right: 2, bottom: 2 };
  assert.deepEqual([...placeAlpha(new Uint8Array(12), 2, 2, 3, actual, crop)], [255, 255, 0, 0, 255, 255, 0, 0]);
  assert.deepEqual([...placeAlpha(new Uint8Array([1, 2, 3, 64, 4, 5, 6, 255]), 2, 1, 4, { left: 1, top: 0, right: 3, bottom: 1 }, crop)], [0, 64, 255, 0, 0, 0, 0, 0]);
});
test("outpaint protects opaque original pixels even when the selection overlaps them", () => {
  const selected = new Uint8Array([0, 255, 255, 128, 255]);
  const prepared = prepareOutpaint(selected, new Uint8Array([255, 255, 0, 0, 128]));
  assert.deepEqual([...prepared.mask], [0, 0, 255, 128, 127]);
  assert.equal(prepared.transparencyProtection, true);
  assert.equal(prepared.protectedPixels, 1);
  assert.deepEqual([...selected], [0, 255, 255, 128, 255]);
});
test("opaque expanded backgrounds use the explicit selection; missing context is rejected", () => {
  const prepared = prepareOutpaint(new Uint8Array([0, 255]), new Uint8Array([255, 255]));
  assert.deepEqual([...prepared.mask], [0, 255]);
  assert.equal(prepared.transparencyProtection, false);
  assert.throws(() => prepareOutpaint(new Uint8Array([255, 255]), new Uint8Array([0, 0])), /周边没有/);
  assert.throws(() => prepareOutpaint(new Uint8Array([0, 0]), new Uint8Array([255, 255])), /没有可补全/);
});
test("outpaint input encodes missing pixels as transparency and never paints magenta into RGB", () => {
  const rgb = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90]);
  const result = outpaintRGBA(rgb, new Uint8Array([0, 128, 255]));
  assert.deepEqual([...result], [10, 20, 30, 255, 40, 50, 60, 127, 255, 255, 255, 0]);
  assert.deepEqual([...rgb], [10, 20, 30, 40, 50, 60, 70, 80, 90]);
});
test("outpaint coverage rejects large remaining holes but tolerates sparse VAE alpha noise", () => {
  const mask = new Uint8Array(1000).fill(255), alpha = new Uint8Array(1000).fill(255);
  alpha[0] = 20; assert.doesNotThrow(() => assertOutpaintCoverage(alpha, mask));
  alpha.fill(0, 0, 100); assert.throws(() => assertOutpaintCoverage(alpha, mask), /透明缺口/);
  const excluded = new Uint8Array(mask); excluded.fill(0, 0, 100);
  assert.doesNotThrow(() => assertOutpaintCoverage(alpha, excluded));
});
test("cutout keeps soft alpha, removes sparse alpha noise, and cannot make original transparency more opaque", () => {
  const generated = new Uint8Array([0, 5, 15, 128, 246, 247, 255]);
  const original = new Uint8Array([255, 255, 255, 64, 200, 255, 100]);
  assert.deepEqual([...cutoutMask(generated, original)], [0, 0, 15, 64, 200, 255, 100]);
  assert.deepEqual([...generated], [0, 5, 15, 128, 246, 247, 255]);
  const rgb = placeBuffer(new Uint8Array([10, 20, 30, 64]), 1, 1, 4, { left: 0, top: 0, right: 1, bottom: 1 }, { left: 0, top: 0, right: 1, bottom: 1 }, false, false);
  assert.deepEqual([...rgb], [10, 20, 30]);
});
test("cutout rejects opaque fake backgrounds, empty subjects and mismatched buffers", () => {
  const opaque = new Uint8Array(1000).fill(255), empty = new Uint8Array(1000);
  assert.throws(() => cutoutMask(opaque, opaque), /有效的透明主体蒙版/);
  assert.throws(() => cutoutMask(empty, opaque), /有效的透明主体蒙版/);
  assert.throws(() => cutoutMask(opaque, new Uint8Array(1)), /尺寸不一致/);
});


test("model working sizes raise a small edit crop to 512 while honoring the selected maximum",()=>{
  const {modelSize}=require("../plugin/src/pixels");
  assert.deepEqual(modelSize(353,268,1024),{width:512,height:384});
  assert.deepEqual(modelSize(353,268,512),{width:512,height:384});
  assert.deepEqual(modelSize(800,608,1024),{width:800,height:608});
  assert.deepEqual(modelSize(2000,1500,768),{width:864,height:672});
  assert.deepEqual(modelSize(2,2,1024),{width:512,height:512});
});


test("the primary canvas and auxiliary reference budgets remain separate",()=>{
  const {modelSize,modelScale}=require("../plugin/src/pixels");
  for(const maximum of [512,768,1024])for(const [w,h] of [[2,2],[353,268],[800,608],[6000,900]]){
    const size=modelSize(w,h,maximum);
    assert.ok(Math.max(size.width,size.height)>=512);assert.ok(size.width*size.height<=maximum*maximum*129/128);
    assert.equal(size.width%32,0);assert.equal(size.height%32,0);
  }
  assert.deepEqual(modelSize(353,268,1024),{width:512,height:384});
  assert.deepEqual(workingSize(353,268,384),{width:352,height:256});
  assert.throws(()=>modelScale(0,10,512),/模型处理尺寸/);
  assert.throws(()=>modelSize(2,2,384),/模型处理尺寸/);
});
