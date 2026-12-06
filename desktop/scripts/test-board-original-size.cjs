'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const layout=require('../ui/board-image-layout.js');
test('100% maps each source pixel to one physical pixel at Windows display scales',()=>{
 for(const dpr of [1,1.25,1.5,2])for(const [width,height] of [[2560,1440],[1440,2560],[203,107]]){
  const size=layout.size({width,height},1,dpr);
  assert.ok(Math.abs(size.width*dpr-width)<1e-9);assert.ok(Math.abs(size.height*dpr-height)<1e-9);
  assert.ok(Math.abs(size.width/size.height-width/height)<1e-10);
 }
});
test('individual scaling uses source dimensions and safe metadata fallback',()=>{
 assert.deepEqual(layout.size({width:2560,height:1440},.1,2),{width:128,height:72});
 assert.deepEqual(layout.size({width:2560,height:1440},4,2),{width:5120,height:2880});
 assert.deepEqual(layout.size(null),{width:180,height:120});
});
test('zoom clamps to 5–400%, including extreme wheel input',()=>{
 for(const [input,expected] of [[0,.05],[.05,.05],[.1,.1],[1,1],[4,4],[99,4],[Infinity,4]])assert.equal(layout.clampZoom(input),expected);
});
