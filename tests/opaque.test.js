"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { opaqueResult } = require("../plugin/src/opaque");
const bounds = { left:0, top:0, right:2, bottom:2 };
function rgba(alpha) { return Uint8Array.from(alpha.flatMap(a => [110,60,170,a])); }
function run(alpha, mask=[255,255,255,255]) {
  return opaqueResult(rgba(alpha),2,2,4,bounds,2,2,{width:2,height:2,mask:new Uint8Array(mask)});
}
test("near-transparent generated RGB is rejected before it can become a white selection", () => {
  assert.throws(()=>run([0,1,4,2]),/异常透明.*白块/);
  assert.throws(()=>run([255,255,0,255]),/异常透明/);
});
test("opaque edits retain original RGB rather than matting minor alpha noise white", () => {
  assert.deepEqual([...run([253,255,247,251])],new Array(4).fill([110,60,170]).flat());
});
test("transparent output outside the actual soft selection does not invalidate a usable edit", () => {
  assert.doesNotThrow(()=>run([0,255,0,0],[0,128,0,0]));
  assert.throws(()=>run([255,0,255,255],[0,1,0,0]),/异常透明/);
});
test("trimmed output keeps its absolute coordinates instead of stretching it across missing pixels", () => {
  const snapshot={width:2,height:2,mask:new Uint8Array([0,255,0,255])};
  const rgb=opaqueResult(new Uint8Array([10,20,30,40,50,60]),1,2,3,{left:1,top:0,right:2,bottom:2},2,2,snapshot);
  assert.deepEqual([...rgb],[0,0,0,10,20,30,0,0,0,40,50,60]);
  snapshot.mask.fill(255);
  assert.throws(()=>opaqueResult(new Uint8Array(6),1,2,3,{left:1,top:0,right:2,bottom:2},2,2,snapshot),/异常透明/);
});
test("quality coverage checks content instead of padded borders and detects wrong output dimensions", () => {
  const snapshot={operation:"enhance",width:1,height:1,mask:new Uint8Array([255]),qualityInput:{width:2,height:2,contentWidth:1,contentHeight:1}};
  assert.doesNotThrow(()=>opaqueResult(rgba([255,0,0,0]),2,2,4,bounds,2,2,snapshot));
  assert.throws(()=>opaqueResult(rgba([0,255,255,255]),2,2,4,bounds,2,2,snapshot),/异常透明/);
  snapshot.qualityInput.width=4;
  assert.throws(()=>opaqueResult(rgba([255,255,255,255]),2,2,4,bounds,2,2,snapshot),/尺寸与输入不符/);
});
