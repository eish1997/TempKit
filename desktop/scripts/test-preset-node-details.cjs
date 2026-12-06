'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const names=['ridge','mist','dusk'];
const images=names.map(name=>['data:image/jpeg;base64,'+fs.readFileSync(path.resolve(__dirname,'../../design/preset-flow',name+'.jpg')).toString('base64'),name+'.jpg']);
const fixture='details-fixture',prompt='保留山脊轮廓与层次。',negativePrompt='避免重影。';
module.exports=async function check({board,webview,until,root,restart}){
 const ev=board.evaluate,scene=()=>ev("window.__TAURI__.core.invoke('scene_snapshot')");
 async function managerWork(work){
  await ev("window.__TAURI__.core.invoke('open_manager',{mode:'library'}).then(()=>window.__TAURI__.core.invoke('show_manager'))");
  const manager=await webview('manager');
  try{return await work(manager.evaluate);}finally{await manager.evaluate("window.__TAURI__.core.invoke('close_manager')");manager.close();}
 }
 if(!restart){
  const ability={id:fixture,name:'隔离多图卡',prompt,negativePrompt,cover:images[1][0],outputCount:2};
  await managerWork(run=>run("window.__TAURI__.core.invoke('add_reference_preset',"+JSON.stringify({ability,images})+")"));
  await ev("document.querySelector('#notch').click()");
  const selector='#abilities .ability[data-preset="'+fixture+'"]';
  await until(()=>ev("!!document.querySelector("+JSON.stringify(selector)+")"),'fixture visible in panel');
  await ev("document.querySelector("+JSON.stringify(selector)+").scrollIntoView({block:'center'})");
  const start=await board.point(selector),end=await ev("(()=>{for(let x=innerWidth*.66;x<innerWidth-170;x+=24)for(let y=innerHeight*.50;y<innerHeight-160;y+=40)if(document.elementFromPoint(x,y)?.id==='canvas')return {x,y};throw Error('no empty landing position')})()");
  await board.mouse('mousePressed',start,1);await board.mouse('mouseMoved',end,1);await board.mouse('mouseReleased',end,0);
 }
 const node=await until(async()=>(await scene()).presetNodes.find(n=>n.snapshot.presetId===fixture),'gallery node');
 const face='.flow-node[data-node="'+node.id+'"]';
 assert.equal(node.snapshot.negativePrompt,negativePrompt);assert.equal(node.snapshot.referenceResourceIds.length,3);
 assert(node.snapshot.coverResourceId);
 // Let the preceding placement/camera save finish before measuring read-only interactions.
 const baseline=await until(async()=>{const before=await scene();await new Promise(r=>setTimeout(r,350));return (await scene()).revision===before.revision&&before;},'settled placement');
 await board.click(face);
 await until(()=>ev("document.querySelectorAll('.node-detail').length===4&&Array.from(document.querySelectorAll('.node-thumb img')).filter(i=>i.naturalWidth).length===3"),'four categories and decoded references');
 const revision=baseline.revision;
 const lines=await ev("Array.from(document.querySelectorAll('.detail-links path'),p=>p.getAttribute('d'))");
 assert.equal(lines.length,4);
 for(const line of lines)assert.equal(line.match(/[A-Z]/g).join(''),'MVQHQV');
 assert(lines.some(line=>{const n=line.match(/-?[0-9.]+/g).map(Number);return Math.abs(n[7]-n[5])>1;}),'offset card has a horizontal run');
 assert.equal(await ev("document.querySelector('[data-category=prompt] p').textContent"),prompt);
 assert.deepEqual(await ev("Array.from(document.querySelectorAll('.node-thumb img'),i=>i.src)"),images.map(([data])=>data));
 for(let i=0;i<images.length;i++){
  await board.click('.node-thumb:nth-child('+(i+1)+')');
  await until(()=>ev("document.querySelector('.flow-preview').open&&document.querySelector('.flow-preview img').naturalWidth>0"),'original preview');
  assert.equal(await ev("document.querySelector('.flow-preview img').src"),images[i][0]);
  if(i===0)await board.click('.flow-preview button');
  else {
   await board.click('.flow-preview img');
   assert(await ev("document.querySelector('.flow-preview').open"));
   const blank=await ev("(()=>{const r=document.querySelector('.flow-preview').getBoundingClientRect();return {x:Math.max(1,r.left/2),y:r.top+r.height/2}})()");
   await board.mouse('mousePressed',blank,1);await board.mouse('mouseReleased',blank,0);
   await until(()=>ev("!document.querySelector('.flow-preview').open&&document.activeElement.classList.contains('node-thumb')"),'blank closes preview and returns to gallery');
  }
 }
 await board.screenshot(restart?'gallery-after-delete-restart':'gallery-before-delete');
 await new Promise(r=>setTimeout(r,220));
 const afterViewing=await scene();
 if(afterViewing.revision!==revision){
  const differing=Object.keys(afterViewing).filter(k=>JSON.stringify(afterViewing[k])!==JSON.stringify(baseline[k]));
  fs.writeFileSync(path.join(root,'view-difference.json'),JSON.stringify(Object.fromEntries(differing.map(k=>[k,{before:baseline[k],after:afterViewing[k]}])),null,2));
 }
 assert.equal(afterViewing.revision,revision);
 const other=(await scene()).presetNodes.find(n=>n.id!==node.id);
 await assert.rejects(ev("window.__TAURI__.core.invoke('node_reference_preview',"+JSON.stringify({node:other.id,id:node.snapshot.referenceResourceIds[1]})+")"),/不属于/);
 // The fixture changes screen positions only. Focus and pointer events use the real WebView.
 const overlap=await ev(`(()=>{
  const face=document.querySelector(${JSON.stringify(face)}),img=document.querySelector('.board-image');
  const obstacle=document.querySelector('.flow-node[data-node="'+${JSON.stringify(other.id)}+'"]');
  const leaf=document.querySelector('[data-category=prompt]');
  const prior={image:img.style.translate,obstacle:obstacle.style.translate};
  obstacle.style.translate=leaf.style.left+' '+leaf.style.top;
  const [x,y]=face.style.translate.split(' ').map(parseFloat);
  img.style.translate=(x+32)+'px '+(y+15)+'px';
  const r=face.getBoundingClientRect(),q=img.getBoundingClientRect();
  return {prior,leaf:[leaf.style.left,leaf.style.top],shared:{x:q.left+5,y:q.top+5},exposed:{x:r.left+8,y:r.top+8}};
 })()`);
 try{
  await ev("document.querySelector('.board-image').focus()");
  const hit=p=>ev("document.elementFromPoint("+p.x+","+p.y+").closest('.board-image,.flow-node,.node-detail')?.className");
  assert.match(await hit(overlap.shared),/board-image/);
  await board.mouse('mousePressed',overlap.exposed,1);await board.mouse('mouseReleased',overlap.exposed,0);
  assert.match(await hit(overlap.shared),/flow-node/);
  assert.deepEqual(await ev("(()=>{const l=document.querySelector('[data-category=prompt]');return [l.style.left,l.style.top]})()"),overlap.leaf);
  assert.match(await hit(await board.point('[data-category=prompt]')),/node-detail/);
  await board.screenshot(restart?'overlap-restart':'overlap');
 }finally{
  await ev("document.querySelector('.board-image').style.translate="+JSON.stringify(overlap.prior.image));
  await ev("document.querySelector("+JSON.stringify('.flow-node[data-node="'+other.id+'"]')+").style.translate="+JSON.stringify(overlap.prior.obstacle));
 }
 await ev("document.querySelector('#zoom-in').focus()");
 await until(()=>ev("document.querySelectorAll('.node-detail').length===0"),'focus outside collapses details');
 await ev('document.querySelector('+JSON.stringify(face)+').focus()');
 for(const type of ['keyDown','keyUp'])await board.send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await until(()=>ev("document.querySelectorAll('.node-detail').length===4"),'keyboard opens focused node');
 // Cross-window focus is exercised by the system mouse on the active isolated
 // desktop in test-preset-external-windows.py. This desktop receives CDP keys.
 await ev("document.querySelector('#zoom-in').focus()");
 if(!restart){
  await require('./test-preset-flow-boundaries.cjs')({board,managerWork,until,root,node,images});
  await managerWork(run=>run("(async()=>{const invoke=window.__TAURI__.core.invoke;const expected=(await invoke('load_config')).abilities.find(c=>c.id==='details-fixture');return invoke('preset_edit',{edit:{action:'deletePreset',expected,target:1}})})()"));
 }
 assert.equal(await ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.some(row=>row.id==='details-fixture'))"),false);
 await board.click('.flow-node[data-node="'+other.id+'"]');
 assert.equal(await ev("document.querySelectorAll('.node-thumb').length"),0);
 // A has an incoming image and an outgoing connection to B.
 const outgoing=(await scene()).flowEdges.find(edge=>edge.from.owner===other.id);
 assert(outgoing);
 const highlighted=()=>ev("Array.from(document.querySelectorAll('.flow-wires-front path'),p=>p.getAttribute('d'))");
 await until(async()=>(await highlighted()).length===2,'both incident wires raised');
 const geometry=await ev(`(()=>{
  let point,edge;
  for(const wire of document.querySelectorAll('.flow-wires path[data-edge]')){
   for(let i=1;i<20;i++){
    const sample=wire.getPointAtLength(wire.getTotalLength()*i/20);
    const screen=sample.matrixTransform(wire.getScreenCTM());
    if(document.elementFromPoint(screen.x,screen.y)===wire){point=sample;edge=wire;break;}
   }
   if(point)break;
  }
  if(!point)throw Error('No exposed wire segment for overlap fixture');
  const face=document.querySelector(${JSON.stringify(face)}),prior=face.style.translate;
  face.style.translate=(point.x-face.offsetWidth/2)+'px '+(point.y-face.offsetHeight/2)+'px';
  const screen=point.matrixTransform(edge.getScreenCTM());
  return {prior,x:screen.x,y:screen.y,d:edge.getAttribute('d')};
 })()`);
 try{
  assert((await highlighted()).includes(geometry.d));
  const stack=await ev(`(()=>{
   const {x,y,d}=${JSON.stringify(geometry)},cover=document.querySelector(${JSON.stringify(face)});
   const path=Array.from(document.querySelectorAll('.flow-wires-front path')).find(p=>p.getAttribute('d')===d);
   const target=document.elementFromPoint(x,y);
   path.style.pointerEvents='stroke';
   try{
    const stack=document.elementsFromPoint(x,y);
    return {clickable:cover.contains(target),wire:stack.indexOf(path),node:stack.indexOf(cover)};
   }finally{path.style.removeProperty('pointer-events');}
  })()`);
  assert(stack.clickable&&stack.wire>=0&&stack.wire<stack.node,JSON.stringify(stack));
  await board.screenshot(restart?'wire-over-node-restart':'wire-over-node');
 }finally{
  await ev("document.querySelector("+JSON.stringify(face)+").style.translate="+JSON.stringify(geometry.prior));
 }
 await board.click('.flow-node[data-node="'+outgoing.to.owner+'"]');
 await until(async()=>(await highlighted()).length===1,'changing selection lowers unrelated wire');
 fs.writeFileSync(path.join(root,restart?'gallery-restart.json':'gallery.json'),JSON.stringify({node:node.id,resources:node.snapshot.referenceResourceIds,originalsOpened:names,revision,foreignReadDenied:true},null,2));
};
