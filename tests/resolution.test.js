"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_BASES, validCanvas, modelSize } = require("../plugin/src/resolution");
const { qualityInput } = require("../plugin/src/quality");
const wf = require("../plugin/src/workflow");

test("budgets follow area in either orientation without forcing a small input up to its preset", () => {
  for (const [mode, width, height] of [["fast",1376,768], ["balanced",2048,1152], ["high",2752,1536]]) {
    const base = DEFAULT_BASES[mode];
    assert.deepEqual(modelSize(3840,2160,base), {width,height});
    assert.deepEqual(modelSize(2160,3840,base), {width:height,height:width});
    assert.deepEqual(modelSize(4096,4096,base), {width:base,height:base});
    assert.deepEqual(modelSize(800,600,base), {width:800,height:608});
    assert.deepEqual(modelSize(320,240,base), {width:512,height:384});
    assert.deepEqual(modelSize(320,240,base,{reference:true}), {width:320,height:256});
  }
  const input = qualityInput(new Uint8Array(800*600*3),800,600,2048);
  assert.deepEqual([input.width,input.height,input.contentWidth,input.contentHeight], [800,608,800,600]);
});

test("all custom bases respect grid, edge and pixel limits after rounding", () => {
  for (const options of [{}, {pad:true}, {reference:true}]) {
    for (let i=0; i<500; i++) {
      const w = 1 + (i*8971)%7000, h = 1 + (i*7993)%5000;
      let previous = 0;
      for (let base=512; base<=2048; base+=32) {
        const size = modelSize(w,h,base,options);
        const area = size.width * size.height;
        assert.ok(validCanvas(size));
        assert.ok(area >= previous && area <= base*base*129/128);
        if (!options.reference) assert.ok(Math.max(size.width,size.height) >= 512);
        previous = area;
      }
    }
  }
  for (const args of [[0,1,1024],[1,NaN,1024],[10,100,513],[1024,1024,2080]]) {
    assert.throws(() => modelSize(...args), /尺寸无效/);
  }
});

test("workflow canvas checks accept the high preset and reject over-budget or misaligned requests", () => {
  const high = {width:2752,height:1536};
  for (const build of [
    size => wf.buildGenerationWorkflow(wf.DEFAULTS,size,5,"cup"),
    size => wf.buildFreeWorkflow(wf.DEFAULTS,size,5,"cup"),
    size => wf.buildStyleWorkflow(wf.DEFAULTS,size,5,"cup",null,"ref.png","scene"),
    size => wf.buildBackgroundWorkflow(wf.DEFAULTS,"pic.png",size,5,"garden")
  ]) {
    const graph = build(high);
    if (graph[11]?.inputs.width) assert.equal(graph[11].inputs.width, high.width);
    for (const size of [{width:2784,height:32},{width:2080,height:2048},{width:513,height:512}]) {
      assert.throws(() => build(size), /尺寸无效/);
    }
  }
});
