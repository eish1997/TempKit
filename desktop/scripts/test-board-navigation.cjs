'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {projection,centerCamera,fitCamera}=require('../ui/board-navigation.js');
test('minimap includes negative/offscreen images and viewport with uniform projection',()=>{
 const view={x:200,y:-400,width:1920,height:1080},items=[{x:-12000,y:500,width:2560,height:1440},{x:30000,y:40000,width:203,height:107}];
 const m=projection(items,view,180,120);
 for(const box of [...items,view]){assert(box.x*m.ratio+m.x>=5.99);assert(box.y*m.ratio+m.y>=5.99);assert((box.x+box.width)*m.ratio+m.x<=174.01);assert((box.y+box.height)*m.ratio+m.y<=114.01);}
 for(const scale of [.05,1,4]){const target={x:15000,y:-300},p={x:target.x*m.ratio+m.x,y:target.y*m.ratio+m.y};const c=centerCamera(p,m,scale,1920,1080);assert(Math.abs((960-c.tx)/scale-target.x)<1e-8);assert(Math.abs((540-c.ty)/scale-target.y)<1e-8);}
});
test('empty maps remain finite even for tiny viewports',()=>{const m=projection([],{x:0,y:0,width:1,height:1},180,120);assert(Number.isFinite(m.ratio)&&m.ratio>0);});

test('double-click fits the camera to displayed image bounds without moving or resizing material',()=>{
 for(const item of [{x:-3500,y:910,width:2560,height:1440},{x:800,y:-80,width:300,height:900},{x:12,y:14,width:10240,height:5760}]){
  const before=JSON.stringify(item),c=fitCamera(item,1920,1080);
  assert.equal(JSON.stringify(item),before);
  assert(Math.abs((item.x+item.width/2)*c.scale+c.tx-960)<1e-8);
  assert(Math.abs((item.y+item.height/2)*c.scale+c.ty-540)<1e-8);
  assert(item.width*c.scale<=1888.001&&item.height*c.scale<=1048.001);
  assert(Math.abs(Math.max(item.width*c.scale/1888,item.height*c.scale/1048)-1)<1e-8);
 }
});
test('fitting preserves the 5%-400% camera limits',()=>{
 assert.equal(fitCamera({x:0,y:0,width:1,height:1},1920,1080).scale,4);
 assert.equal(fitCamera({x:0,y:0,width:100000,height:100000},1920,1080).scale,.05);
});
