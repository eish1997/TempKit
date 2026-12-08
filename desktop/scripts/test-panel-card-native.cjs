'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),port=Number(process.argv[3]),version=require('../package.json').version;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
assert.equal(path.dirname(root),path.resolve(__dirname,'../evidence/auto-update'));
assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'ascii'),'QuickGen isolated test data v1');
async function until(read, label) {
  const end = Date.now() + 10000;
  do {
    const value = await read();
    if (value) return value;
    await pause(100);
  } while (Date.now() < end);
  throw Error('Timed out: ' + label);
}

async function webview(page,owner) {
  const endpoint = 'http://127.0.0.1:' + port;
  const target = await until(async () => {
    let list;try{list=await (await fetch(endpoint + '/json/list')).json();}catch{return false;}
    return list.find(t => {
      const u = new URL(t.url);
      if(page==='library')return t.type==='page'&&u.hostname==='tauri.localhost'&&u.pathname==='/manager.html'&&u.searchParams.get('mode')==='library';
      return t.type === 'page' && (['ink','note'].includes(page)?u.hostname==='qgtool.localhost'&&u.pathname.endsWith('/'+page+'.html')&&(!owner||u.searchParams.get('id')===owner):u.hostname==='tauri.localhost'&&u.pathname==='/'+page+'.html');
    });
  }, page);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const requests = new Map();
  let id = 0;
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => {
    const message = JSON.parse(event.data), done = requests.get(message.id);
    if (!done) return;
    requests.delete(message.id);
    if (message.error) done.reject(Error(message.error.message)); else done.resolve(message.result);
  };
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const index=++id, timer=setTimeout(()=>{requests.delete(index);reject(Error('No response: '+method));},8000);
      requests.set(index,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});
      socket.send(JSON.stringify({id:index, method, params}));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.exception?.value || result.exceptionDetails.text);
    return result.result.value;
  }
  const mouse = (type, point, buttons) => send('Input.dispatchMouseEvent', {
    type, x:point.x, y:point.y, buttons, button:type==='mouseMoved'?'none':'left', clickCount:type==='mouseMoved'?0:1
  });
  // Locate a pixel that actually hits the button, including overlapping artwork at 120px.
  async function point(selector) {
    return until(()=>evaluate('('+String(hittable)+')('+JSON.stringify(selector)+')'),selector);
  }
  async function click(selector) {
    const p=await point(selector);
    await mouse('mouseMoved',p,0);await mouse('mousePressed',p,1);await mouse('mouseReleased',p,0);
  }
  async function screenshot(name) {
    const clip=false?await evaluate("(()=>{const r=document.querySelector('#dock').getBoundingClientRect();return {x:Math.max(0,r.x-12),y:Math.max(0,r.y-12),width:r.width+24,height:r.height+24,scale:1};})()"):undefined;
    const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,...(clip?{clip}:{})});
    fs.writeFileSync(path.join(root,name+'.png'),Buffer.from(shot.data,'base64'));
  }
  async function chooseFile(filename,selector='input[name=cover]') {
    const document=await send('DOM.getDocument',{}), field=await send('DOM.querySelector',{nodeId:document.root.nodeId,selector});
    assert(field.nodeId,'Tool package picker is missing');
    await send('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[filename]});
  }
  return {send, evaluate, point, mouse, click, screenshot, chooseFile, counters:()=>send("Memory.getDOMCounters",{}), collect:()=>send("HeapProfiler.collectGarbage",{}), close:()=>socket.close()};
}
function hittable(selector) {
  const el=document.querySelector(selector);
  if(!el || !el.getClientRects().length)return null;
  const r=el.getBoundingClientRect();
  for(const fy of [.5,.75,.25,.9,.1])for(const fx of [.5,.75,.25,.9,.1]){
    const x=r.left+r.width*fx,y=r.top+r.height*fy,hit=document.elementFromPoint(x,y);
    if(hit && el.contains(hit))return {x,y};
  }
  return null;
}


(async()=>{
 const board=await webview('board'),ev=board.evaluate;
 async function rightClick(selector){
  const point=await board.point(selector);
  for(const type of ['mousePressed','mouseReleased'])await board.send('Input.dispatchMouseEvent',{type,...point,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
 }

 try{
 await until(()=>ev("Boolean(document.querySelector('.ability'))"),"board ready");await ev("document.querySelector('#notch').click()");
 await board.send('Page.enable',{});const tree=(await board.send('Page.getResourceTree',{})).frameTree;
 const script=tree.resources.find(r=>new URL(r.url).pathname==='/board.js');
 const embedded=await board.send('Page.getResourceContent',{frameId:tree.frame.id,url:script.url});
 const actual=embedded.base64Encoded?Buffer.from(embedded.content,'base64').toString('utf8'):embedded.content;
 assert.equal(actual.includes('let cardPress=null'),true,'current pointer handler embedded');
 if(['asset-protocol','asset-protocol-restart'].includes(process.argv[6])){await require('./test-asset-protocol.cjs')({board,webview,until,root,candidate:process.argv[7],restart:process.argv[6].endsWith('restart')});return;}
 if(['trial-startup','trial-restart'].includes(process.argv[6])){
  await until(()=>ev("!document.querySelector('#notes-entry').hidden && !document.querySelector('#ink-entry').hidden"),'trial tools ready');
  const notes=()=>ev("window.__TAURI__.core.invoke('tools_read').then(s=>window.__TAURI__.core.invoke('notes_list',{toolGeneration:s.runtime.notes.generation}))");
  if(process.argv[6]==='trial-startup'){
   assert.equal((await notes()).length,0);
   await ev("document.querySelector('#notes-entry').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
  }
  await until(async()=>(await notes()).length===1,'retained isolated trial note');
  await ev("document.querySelector('#ink-entry').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
  await until(()=>ev("document.querySelector('#hint-text').textContent.includes('清空本次全部画笔标注')"),'new ink recipe loaded');
  return;
 }
 if(process.argv[6]==='panel-actions'){await require('./test-plugin-context-actions.cjs')({board,webview,until,root,candidate:process.argv[7]});return;}
 if(process.argv[6]==='tool-baseline'){
  await ev("document.querySelector('#library').click()");
  const settings=await webview('library');
  try{
   await settings.evaluate("document.querySelector('#tool-notes').click()");await until(()=>settings.evaluate("!!document.querySelector('#tool-install')"),'tool settings');
   await settings.chooseFile(path.join(__dirname,'../evidence/tool-plugins/p5-packages/isolated-panel-packages/notes-1.0.4-8a31cd9a6b39.qgtool'),'input[type=file]');
   await until(()=>settings.evaluate("!!document.querySelector('#tool-toggle-notes')&&!document.querySelector('#tool-check-updates').disabled"),'local install complete');
   await settings.evaluate("document.querySelector('#tool-toggle-notes').click()");
   await until(()=>ev("!document.querySelector('#notes-entry').hidden"),'baseline shows entry');
   await settings.evaluate("[...document.querySelectorAll('[data-tool=notes] button')].find(b=>b.textContent==='隐藏入口').click()");
   await until(()=>ev("document.querySelector('#notes-entry').hidden"),'baseline hides entry');
   assert(await settings.evaluate("window.__TAURI__.core.invoke('tools_read').then(s=>s.tools.notes.enabled&&!s.tools.notes.entryVisible)"));
   await settings.screenshot('baseline-hidden-tool');
  }finally{settings.close();}return;
 }
 if(process.argv[6]==='asset-layout'){await require('./test-asset-layout.cjs')({board,webview,until,root});return;}
 if(['assets','assets-restart'].includes(process.argv[6])){await require('./test-asset-library-native.cjs')({board,webview,until,root,restart:process.argv[6]==='assets-restart'});return;}
 if(['flow','flow-restart'].includes(process.argv[6])){
  const scene=()=>ev("window.__TAURI__.core.invoke('scene_snapshot')");
  const evidence=path.join(root,'flow-placement.json');
  if(process.argv[6]==='flow'){
   await until(()=>ev("typeof document.querySelector('#files').onchange==='function'&&!document.body.inert"),'storage ready');
   const jpeg=fs.readFileSync(path.resolve(__dirname,'../../design/preset-flow/ridge.jpg')).toString('base64');
   await ev(`(()=>{const data=new DataTransfer();data.items.add(new File([Uint8Array.from(atob('${jpeg}'),c=>c.charCodeAt(0))],'ridge.jpg',{type:'image/jpeg'}));document.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));})()`);
   await until(()=>ev("document.querySelectorAll('.board-image').length===1"),'board image imported');
   for(const offset of [0,185]){
    const from=await board.point('#abilities .ability[data-preset=clay]');
    const to=await ev("(()=>{for(let x=24;x<innerWidth-180;x+=30)for(let y=90;y<innerHeight-160;y+=80){if(document.elementFromPoint(x,y)?.id==='canvas'&&document.elementFromPoint(x+185,y)?.id==='canvas')return {x,y}}throw Error('no canvas landing point')})()");
    to.x+=offset;
    await board.mouse('mousePressed',from,1);await board.mouse('mouseMoved',to,1);
    assert(await ev("!!document.querySelector('.preset-drag-preview')&&document.querySelector('#abilities .lifted')?.dataset.preset==='clay'&&getSelection().isCollapsed"));
    if(!offset)await board.screenshot('held-preset-card');
    await board.mouse('mouseReleased',to,0);
    assert(await ev("!document.querySelector('.preset-drag-preview,.lifted')"));
    await until(()=>ev("document.querySelectorAll('.flow-node').length==="+(offset?2:1)),'placed node');
   }
   const saved=await scene();
   assert.equal(saved.presetNodes.length,2);assert.notEqual(saved.presetNodes[0].id,saved.presetNodes[1].id);
   assert.deepEqual(saved.presetNodes[0].snapshot,saved.presetNodes[1].snapshot);
   const [a,b]=saved.presetNodes.map(node=>node.id);
   const port=(id,dir)=>'.flow-port[data-owner="'+id+'"][data-direction="'+dir+'"]';
   async function wire(from,to){
    const start=await board.point(port(from,'out')),end=await board.point(port(to,'in'));
    await ev("if(!window.wireEvents){window.wireEvents=[];for(const type of ['pointerdown','pointermove','pointerup','gotpointercapture','lostpointercapture'])document.addEventListener(type,e=>window.wireEvents.push([type,e.target.className,document.elementFromPoint(e.clientX,e.clientY)?.outerHTML.slice(0,240)]),true);}");
    await board.mouse('mousePressed',start,1);await board.mouse('mouseMoved',end,1);await board.mouse('mouseReleased',end,0);
    await pause(240);
    fs.writeFileSync(path.join(root,'wire-events.json'),JSON.stringify(await ev("({events:window.wireEvents,hint:document.body.innerText.slice(-1000)})"),null,2));
   }
   const image=saved.items[0].id;
   await wire(image,a);await until(async()=>(await scene()).flowEdges.length===1,'image to A');
   await wire(a,b);await until(async()=>(await scene()).flowEdges.length===2,'A to B');
   const chain=(await scene()).flowEdges;
   assert.deepEqual(chain.map(edge=>[edge.from.owner,edge.from.role,edge.to.owner,edge.to.role]),[[image,'image',a,'source'],[a,'result',b,'source']]);
   await wire(b,a);await until(()=>ev("document.body.textContent.includes('形成回路')"),'cycle refusal');
   assert.deepEqual((await scene()).flowEdges,chain);
   await wire(image,b);await until(async()=>(await scene()).flowEdges.some(edge=>edge.from.owner===image&&edge.to.owner===b),'reconnect');
   await wire(a,b);await until(async()=>(await scene()).flowEdges.some(edge=>edge.from.owner===a&&edge.to.owner===b),'restore chain');
   await until(()=>ev("document.querySelectorAll('.flow-wires path[data-edge]').length===2"),'two visible connectors');
   const beforePath=await ev("document.querySelector('.flow-wires path').getAttribute('d')");
   const at=await board.point('.flow-node[data-node="'+a+'"]'),moved={x:at.x+26,y:at.y+16};
   await board.mouse('mousePressed',at,1);await board.mouse('mouseMoved',moved,1);await board.mouse('mouseReleased',moved,0);
   await until(async()=>(await scene()).presetNodes[0].x!==saved.presetNodes[0].x,'move node A');
   assert.notEqual(await ev("document.querySelector('.flow-wires path').getAttribute('d')"),beforePath);
   await board.click('#zoom-out');
   await until(async()=>(await scene()).scale<saved.scale,'zoom persisted');
   const movedScene=await scene();
   assert.deepEqual(movedScene.flowEdges,chain);
   assert.deepEqual(movedScene.presetNodes[1],saved.presetNodes[1]);
   await rightClick(port(b,'in'));
   await until(async()=>(await scene()).flowEdges.length===1,'disconnect');
   await wire(a,b);await until(async()=>(await scene()).flowEdges.length===2,'reconnect after disconnect');
   await require('./test-preset-node-details.cjs')({board,webview,until,root,restart:false});
   fs.writeFileSync(evidence,JSON.stringify({nodes:(await scene()).presetNodes,edges:(await scene()).flowEdges},null,2));
  }else{
   const expected=JSON.parse(fs.readFileSync(evidence)),restored=await scene();
   assert.deepEqual(restored.presetNodes,expected.nodes);assert.deepEqual(restored.flowEdges,expected.edges);
   await until(()=>ev("document.querySelectorAll('.flow-node').length==="+expected.nodes.length),'restored nodes');
   await until(()=>ev("document.querySelectorAll('.flow-wires path[data-edge]').length===2"),'restored connectors');
   await require('./test-preset-node-details.cjs')({board,webview,until,root,restart:true});
   await board.screenshot('restored-chain');
   await board.click('.flow-node[data-node="'+expected.nodes[0].id+'"]');
   for(const type of ['keyDown','keyUp'])await board.send('Input.dispatchKeyEvent',{type,key:'Delete',code:'Delete',windowsVirtualKeyCode:46});
   await until(async()=>{const state=await scene();return state.presetNodes.length===expected.nodes.length-1&&state.flowEdges.length===0;},'delete node and both wires');
   assert.deepEqual((await scene()).presetNodes[0],expected.nodes[1]);
  }
  assert.equal((await ev("window.__TAURI__.core.invoke('task_snapshot')")).length,0);
  await board.screenshot(process.argv[6]);return;
 }
 if(process.argv.includes('versions-restart')){
  const persisted=await ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='trial-fixture'))");
  const cfg=await ev("window.__TAURI__.core.invoke('load_config')");
  assert.equal(cfg.deletedPresets.clay,true);assert(!cfg.abilities.some(a=>a.id==='clay'));
  const copy=cfg.abilities.find(a=>a.prompt==='副本第三版');assert.equal(copy.activeVersion,3);assert.equal(copy.versions[1],null);
  assert.equal(persisted.versions.length,2);assert.equal(persisted.activeVersion,2);assert.equal(persisted.outputCount,8);
  assert.equal(persisted.versions[1].outputCount,3);assert(persisted.cover.startsWith('data:image/png'));assert.equal(persisted.referenceResourceIds.length,1);return;
 }
 const card='.ability[data-preset=clay]';if(process.argv[4]==='restart'){await board.click(card);await until(()=>ev("document.querySelector('.card-options div:last-of-type button[aria-pressed=true]')?.textContent==='2×'"),'restarted count');return;}
 if(process.argv[6]==='picker'){
 await ev("document.querySelector('#add-ability').click()");
 const pickerEditor=await webview('manager');
 try{
  await pickerEditor.click('textarea[name=prompt]');await pickerEditor.send('Input.insertText',{text:'保留草稿'});
  const execFile=require('node:util').promisify(require('node:child_process').execFile);
  const file=path.join(root,'picker.png');
  await pickerEditor.screenshot('picker');
  await pickerEditor.evaluate("window.pickerEvents=0;for(const event of ['change','cancel'])document.querySelector('input[name=cover]').addEventListener(event,()=>window.pickerEvents++)");
  for(const input of ['-',file]){
   await Promise.all([execFile('python',[path.join(__dirname,'test-cover-picker-dialog.py'),process.argv[4],process.argv[5],input],{windowsHide:true}),pickerEditor.click('input[name=cover]')]);
   await until(()=>pickerEditor.evaluate("window.pickerEvents==="+(input==='-'?1:2)+"&&document.querySelector('textarea').value==='保留草稿'"),'picker returns to draft');
  }
  await until(()=>pickerEditor.evaluate("document.querySelector('.preset-preview img').src.startsWith('data:image/png')"),'native selected image');
  await Promise.all([execFile('python',[path.join(__dirname,'test-cover-picker-dialog.py'),process.argv[4],process.argv[5],file],{windowsHide:true}),pickerEditor.click('input[name=reference]')]);
  await until(()=>pickerEditor.evaluate("!document.querySelector('.reference-tile img').hidden"),'native reference preview');
  await pickerEditor.evaluate("document.querySelector('textarea').value=''");
  await pickerEditor.click('input[name=name]');await pickerEditor.send('Input.insertText',{text:'选图后保存'});
  await pickerEditor.click('.add-preset');
  await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.some(a=>a.name==='选图后保存'&&a.referenceResourceIds?.length>=1&&a.prompt==='请结合参考图处理输入原图。'&&a.cover.startsWith('data:image/png')))"),'native picker draft saved');

 }finally{pickerEditor.close();}
 console.log('Windows file dialog cancel, select, preview, edit and save passed');return;
 }
 await ev("if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click()");
 await board.click(card);assert.equal(await ev("!!document.querySelector('.remove-panel-card')"),false);
 await until(()=>ev("document.querySelectorAll('.card-options button:disabled').length===11"),'parameters');
 const disabledLabels=await ev("Array.from(document.querySelectorAll('.card-options button:disabled'),b=>b.textContent)");
 assert.deepEqual(disabledLabels,['1:1','16:9','9:16','4:3','3:4','3:2','2:3','21:9','1K','2K','4K']);
 await board.click('.card-options button:disabled');
 assert.deepEqual(await ev("Array.from(document.querySelectorAll('.card-options [aria-pressed=true]'),b=>b.getAttribute('aria-label')||b.textContent)"),['自动比例（由模型决定）','自动尺寸（模型默认）','1×']);
 assert(await ev("(()=>{const p=document.querySelector('.card-options'),r=p.getBoundingClientRect();return Math.abs(r.width/p.offsetWidth-.8)<.001&&Math.abs(r.height/p.offsetHeight-.8)<.001&&p.querySelectorAll('[role=group] button svg').length===2})()"));
 // Move native focus without a pointer press outside the card.
 await ev("window.__TAURI__.core.invoke('open_manager',{mode:'library'}).then(()=>window.__TAURI__.core.invoke('show_manager'))");
 await until(()=>ev("!document.querySelector('.card-options')"),'main window focus loss');
 const focusManager=await webview('manager');
 try{await until(()=>focusManager.evaluate("Boolean(document.querySelector('#card-clay'))"),'library ready');await focusManager.evaluate("document.getElementById('dismiss').onclick()");}finally{focusManager.close();}
 await board.click(card);
 const counts='.card-options div:last-of-type button';
 assert.deepEqual(await ev("Array.from(document.querySelectorAll('.card-options div:last-of-type button'),b=>b.textContent)"),['1×','2×','4×','8×','16×']);
 assert(await ev("Array.from(document.querySelectorAll('.card-options [role=group]')).every(g=>g.scrollWidth<=g.clientWidth&&new Set(Array.from(g.children,b=>b.offsetTop)).size===1)"));
 assert.equal(await ev("new Set(Array.from(document.querySelectorAll('.card-options [aria-pressed=true]'),b=>getComputedStyle(b).backgroundColor)).size"),1);
 for(const [index,count] of [[4,8],[5,16]]){
  await board.click(counts+':nth-of-type('+index+')');
  await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='clay').outputCount==="+count+")"),'persist '+count).catch(async err=>{console.log(await ev("[document.querySelector('#receipt')?.textContent,document.querySelector('.card-options')?.textContent]"));await board.screenshot('count-failure');throw err});
 }
 await board.click(counts+':nth-of-type(3)');await board.click(counts+':nth-of-type(2)');
 await until(()=>ev("document.querySelector('.card-options div:last-of-type button:nth-of-type(2)').getAttribute('aria-pressed')==='true'"),'saved selection');
 const clip=await ev("(()=>{const r=document.querySelector('.card-options').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1}})()");
 const shot=await board.send('Page.captureScreenshot',{format:'png',clip});
 fs.writeFileSync(path.join(root,'preset-options.png'),Buffer.from(shot.data,'base64'));
 const read=()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='clay'))");
 assert.equal((await read()).outputCount,2);
 const fault=path.join(root,'config.tmp');fs.mkdirSync(fault);
 try{await board.click(counts+':nth-of-type(4)');await until(()=>ev("document.querySelector('#notice').textContent.includes('保存失败')"),'write error');assert.equal((await read()).outputCount,2);
 assert.equal(await ev("document.querySelector('.card-options div:last-of-type button[aria-pressed=true]').textContent"),'2×');}
 finally{fs.rmdirSync(fault);}
 assert(await ev("Array.from(document.querySelectorAll('.card-options button')).every(b=>{const r=b.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})"));
 await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',windowsVirtualKeyCode:27});
 const pt=await board.point(card);
 for(const type of ['mousePressed','mouseReleased'])await board.send('Input.dispatchMouseEvent',{type,...pt,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
 await board.click('.remove-panel-card');
 await until(()=>ev("!document.querySelector('.ability[data-preset=clay]')"),'hidden');
 const hidden=await read();assert(hidden.panelHidden);assert.equal(hidden.outputCount,2);
 await ev("window.__TAURI__.core.invoke('add_ability',{ability:{id:'clay',name:'fixture',prompt:'fixture',cover:''}})");
 await board.click(card);assert.equal((await read()).name,hidden.name);
 await until(()=>ev("document.querySelector('.card-options div:last-of-type button[aria-pressed=true]')?.textContent==='2×'"),'restored');
 await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',windowsVirtualKeyCode:27});
 const a=await board.point(card),b=await board.point('.ability[data-preset=material]');
 await ev("window.trace=[];for(const t of ['pointerdown','pointerup','pointercancel','dragstart'])document.addEventListener(t,e=>trace.push([t,e.button,e.pointerId,typeof e.target.closest('.ability')?.onpointerdown,e.target.className,e.target.closest('.ability')?.dataset.preset,document.elementFromPoint(e.clientX,e.clientY)?.closest('.ability')?.dataset.preset]),true)");await board.mouse('mouseMoved',a,0);await board.mouse('mousePressed',a,1);
 for(let i=1;i<=12;i++)await board.mouse('mouseMoved',{x:a.x+(b.x-a.x)*i/12,y:a.y+(b.y-a.y)*i/12},1);
 await board.mouse('mouseReleased',b,0);
 await pause(200);console.log(a,b,await ev("[trace,document.querySelector('#notice').textContent]"));await until(()=>ev("document.querySelector('.ability').dataset.preset==='material'"),'reordered');
 assert.equal(await ev("document.querySelector('.card-options')===null"),true);
 const bounds=()=>ev("(()=>{const el=document.querySelector('.board-image');return {image:el.getBoundingClientRect().toJSON(),dpr:devicePixelRatio,viewport:[innerWidth,innerHeight]}})()");
 async function importImage(w,h,name){await ev(`(async()=>{const c=document.createElement('canvas');c.width=${w};c.height=${h};const x=c.getContext('2d');x.fillStyle='#ee7020';x.fillRect(0,0,c.width,c.height);x.fillStyle='#40cc80';x.fillRect(3,3,c.width-6,c.height-6);for(let i=0;i<c.width;i+=12){x.fillStyle=i%24?'#fff':'#101010';x.fillRect(i,80,6,c.height-160)}const b=await new Promise(r=>c.toBlob(r));const d=new DataTransfer();d.items.add(new File([b],${JSON.stringify(name)},{type:'image/png'}));document.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));})()`);}
 async function dragTo(target,hold=false){const b=await bounds(),p={x:b.image.left+Math.min(15,b.image.width/4),y:b.image.top+Math.min(15,b.image.height/4)};assert(p.x>=0&&p.y>=0&&p.x<b.viewport[0]&&p.y<b.viewport[1],'drag must start in viewport '+JSON.stringify(p));await board.mouse('mouseMoved',p,0);await board.mouse('mousePressed',p,1);for(let i=1;i<=60;i++){await board.mouse('mouseMoved',{x:p.x+(target.x-p.x)*i/60,y:p.y+(target.y-p.y)*i/60},1);await pause(4)}if(!hold)await board.mouse('mouseReleased',target,0);}
 await importImage(300,240,'A.png');await importImage(240,300,'B.png');
 await until(()=>ev("document.querySelectorAll('.board-image').length===2"),'two inputs');
 await ev("if(document.body.classList.contains('desktop-mode'))document.querySelector('#canvas-mode').click();document.querySelector('#fit').click()");
 await pause(400);await board.mouse('mousePressed',{x:15,y:30},1);const viewport=await ev('({x:innerWidth-10,y:innerHeight-10})');await board.mouse('mouseMoved',viewport,1);await board.mouse('mouseReleased',viewport,0);
 assert.equal(await ev("document.querySelectorAll('.board-image.selected').length"),2);
 await dragTo(await board.point(card));
 await until(()=>ev("window.__TAURI__.core.invoke('task_snapshot').then(rows=>rows.length===4)"),'four durable tasks');
 const groups=await ev("window.__TAURI__.core.invoke('task_snapshot').then(rows=>rows.map(t=>({parent:t.request.inputs[0].resource_id,id:t.id})))");
 assert.equal(new Set(groups.map(j=>j.id)).size,4);
 assert.deepEqual(Object.values(Object.groupBy(groups,j=>j.parent)).map(v=>v.length),[2,2]);
 // Exercise a card whose only library record lives in the host configuration.
 const custom={id:'trial-fixture',name:'试跑预设',prompt:'隔离配置',cover:'',outputCount:3};
 await ev("window.__TAURI__.core.invoke('add_ability',{ability:"+JSON.stringify(custom)+"})");
 const selector='.ability[data-preset=trial-fixture]';
 await until(()=>ev("Boolean(document.querySelector("+JSON.stringify(selector)+"))"),'custom visible');
 for(const [x,y] of [[2,2],[-1,2],[2,-1],[-1,-1]]){
 await ev("(()=>{const el=document.querySelector("+JSON.stringify(selector)+");document.body.append(el);Object.assign(el.style,{position:'fixed',left:"+JSON.stringify(x<0?'calc(100vw - 88px)':'2px')+",top:"+JSON.stringify(y<0?'calc(100vh - 50px)':'2px')+",width:'84px',height:'46px',zIndex:'999'});})()");
 await board.click(selector);
 await until(()=>ev("document.querySelectorAll('.card-options button:disabled').length===11"),'edge panel');
 assert(await ev("Array.from(document.querySelectorAll('.card-options button')).every(b=>{const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})"));
 await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',windowsVirtualKeyCode:27});
 }
 const cp=await board.point(selector);
 for(const type of ['mousePressed','mouseReleased'])await board.send('Input.dispatchMouseEvent',{type,...cp,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
 await board.click('.remove-panel-card');
 await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='trial-fixture')?.panelHidden===true)"),'custom retained');
 await ev("document.querySelector('body > .ability[data-preset=trial-fixture]')?.remove()");
 await ev("document.querySelector('#library').click()");
 const manager=await webview('manager');
 try{await until(()=>manager.evaluate("Boolean(document.querySelector('#preset-trial-fixture'))"),'library row');await manager.evaluate("document.querySelector('#preset-trial-fixture').scrollIntoView({block:'center'})");await manager.click('#preset-trial-fixture');await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>{const a=c.abilities.find(a=>a.id==='trial-fixture');return a&&!a.panelHidden&&a.outputCount===3&&a.prompt==='隔离配置'})"),'restored from library');await until(()=>manager.evaluate("document.querySelector('#preset-trial-fixture')?.getAttribute('aria-pressed')==='true'"),'pinned');
  assert(await manager.evaluate("getComputedStyle(document.querySelector('.library-card')).position==='relative' && getComputedStyle(document.querySelector('.library-card img')).position==='absolute'"));
  await manager.screenshot('preset-library');
  const cardPoint=await manager.point('#card-trial-fixture');
  for(const type of ['mousePressed','mouseReleased'])await manager.send('Input.dispatchMouseEvent',{type,...cardPoint,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
  const selected=()=>manager.evaluate("document.querySelector('.version-tabs [aria-selected=true]')?.textContent.trim()");
  await until(async()=>await selected()==='v1','legacy version').catch(async error=>{console.log(await manager.evaluate("document.body.innerText"));await manager.screenshot('editor-failure');throw error});
  const prompt="document.querySelector('.library-editor textarea[name=prompt]')";
  await manager.evaluate(prompt+".value='隔离编辑 v2';"+prompt+".dispatchEvent(new Event('input',{bubbles:true}))");
  await manager.chooseFile(path.join(root,'preset-options.png'),'.library-editor input[name=cover]');
  await manager.chooseFile(path.join(root,'preset-options.png'),'.library-editor input[name=reference]');
  await until(()=>manager.evaluate("document.querySelector('.library-editor .reference-tile img')?.src.startsWith('data:image/png')"),'reference selected');
  const block=path.join(root,'config.tmp');fs.mkdirSync(block);
  try{
   await manager.click('.version-actions [aria-label="保存新版本"]');
   await until(()=>manager.evaluate("Boolean(document.querySelector('.editor-error')?.textContent)"),'failed save reported');
   assert.equal(await selected(),'v1');assert.equal(await manager.evaluate(prompt+'.value'),'隔离编辑 v2');
  }finally{fs.rmdirSync(block);}
  await manager.click('.version-actions [aria-label="保存新版本"]');
  await until(async()=>await selected()==='v2','saved v2');
  await manager.screenshot('preset-versions');
  await manager.evaluate(prompt+".value='暂存';"+prompt+".dispatchEvent(new Event('input',{bubbles:true}))");
  await manager.click('.version-tabs button:first-child');
  await manager.click('.draft-question button:last-child');
  await until(async()=>await selected()==='v1','switch v1');
  assert.equal(await manager.evaluate(prompt+'.value'),'隔离配置');
  assert(await manager.evaluate("document.querySelector('.library-editor .reference-tile img').hidden"));
  await manager.click('.version-tabs button:nth-child(2)');
  await until(async()=>await selected()==='v2','restore v2');
  assert.equal(await manager.evaluate(prompt+'.value'),'隔离编辑 v2');
  await until(()=>manager.evaluate("document.querySelector('.library-editor .reference-tile img')?.src.startsWith('data:image/png') && document.querySelector('.library-editor .preset-preview img').src.startsWith('data:image/png')"),'restored version artwork');
  await manager.click('.version-actions [aria-label="复制为新卡"]');
  await until(async()=>await selected()==='v1','copy starts at v1');
  assert(await ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.some(a=>a.id!=='trial-fixture'&&a.prompt==='隔离编辑 v2'&&a.panelHidden))"));
  const removeVersion='.version-actions [aria-label="删除当前版本"]',removePreset='.version-actions [aria-label="删除整张预设"]';
  assert(await manager.evaluate("document.querySelector("+JSON.stringify(removeVersion)+").disabled"));
  async function changePrompt(value){
   await manager.evaluate(prompt+".value="+JSON.stringify(value)+";"+prompt+".dispatchEvent(new Event('input',{bubbles:true}))");
   await manager.click('.version-actions [aria-label="保存新版本"]');
  }
  await changePrompt('副本第二版');await until(async()=>await selected()==='v2','copy v2');
  await manager.click(removeVersion);await manager.click('.draft-question button:first-of-type');assert.equal(await selected(),'v2');
  await manager.click(removeVersion);assert(await manager.evaluate("document.querySelector('.draft-question span').textContent.includes('v2')"));
  fs.mkdirSync(block);
  try{
   await manager.click('.draft-question button:last-child');await until(()=>manager.evaluate("Boolean(document.querySelector('.editor-error').textContent)"),'failed delete reported');assert.equal(await selected(),'v2');
  }finally{fs.rmdirSync(block);}
  await manager.click(removeVersion);await manager.click('.draft-question button:last-child');await until(async()=>await selected()==='v1','remaining version');
  await changePrompt('副本第三版');await until(async()=>await selected()==='v3','deleted numbers stay retired');
  assert.equal(await manager.evaluate("document.querySelectorAll('.version-tabs button').length"),2);
  await manager.click('.editor-close');
  await manager.evaluate("document.querySelector('#card-clay').scrollIntoView({block:'center'})");
  const clayPoint=await manager.point('#card-clay');
  for(const type of ['mousePressed','mouseReleased'])await manager.send('Input.dispatchMouseEvent',{type,...clayPoint,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
  await manager.click(removePreset);assert(await manager.evaluate("document.querySelector('.draft-question button:last-child').getBoundingClientRect().right<=document.querySelector('.editor-close').getBoundingClientRect().left"));await manager.screenshot('preset-delete-confirm');
  await manager.click('.draft-question button:first-of-type');assert(await manager.evaluate("!!document.querySelector('.library-editor')"));
  await manager.click(removePreset);await manager.click('.draft-question button:last-child');
  await until(()=>manager.evaluate("!document.querySelector('.library-editor')&&!document.querySelector('#card-clay')"),'builtin removed from library');
  await until(()=>ev("!document.querySelector('.ability[data-preset=clay]')"),'removed from main');
  const afterDelete=await ev("window.__TAURI__.core.invoke('task_snapshot').then(rows=>rows.map(t=>t.id))");
  assert.deepEqual(afterDelete.sort(),groups.map(g=>g.id).sort());
  await manager.click('#dismiss');

  await ev("document.querySelector('#notch').click();document.querySelector('.ability[data-preset=trial-fixture]').scrollIntoView({block:'center'})");await board.click(selector);await board.click('.card-options [role=group]:last-of-type button:nth-child(4)');
  await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>{const a=c.abilities.find(a=>a.id==='trial-fixture');return a.outputCount===8&&a.versions.length===2&&a.versions[1].outputCount===3})"),'quick parameters preserve version');
  await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");}finally{manager.close();}
 await ev("document.querySelector('#add-ability').click()");
 const editor=await webview('manager');
 try{
  await until(()=>editor.evaluate("!!document.querySelector('.preset-editor')"),'preset editor ready');
  await editor.click('textarea[name=prompt]');await editor.send('Input.insertText',{text:'用柔和的光线表现建筑体块'});
  await editor.click('input[name=name]');await editor.send('Input.insertText',{text:'柔光白模'});
  await editor.click('[aria-label="8×"]');
  assert(await editor.evaluate("document.querySelector('.add-preset').getBoundingClientRect().bottom<=document.querySelector('#content').getBoundingClientRect().bottom"),'add icon fully visible');
  await editor.chooseFile(path.join(root,'preset-options.png'),'input[name=reference]');
  await until(()=>editor.evaluate("!document.querySelector('.reference-tile img').hidden"),'reference preview');
  await editor.click('.clear-reference');
  assert(await editor.evaluate("document.querySelector('.reference-tile img').hidden"));
  await editor.chooseFile(path.join(root,'preset-options.png'),'input[name=reference]');
  await until(()=>editor.evaluate("!document.querySelector('.reference-tile img').hidden"),'reattached reference');
  assert.equal(await editor.evaluate("document.querySelectorAll('.reference-tile').length"),5);
  await editor.click('.more-references');
  await editor.chooseFile(path.join(root,'preset-options.png'),'.reference-tile:nth-child(6) input');
  await until(()=>editor.evaluate("document.querySelector('.reference-tile:nth-child(6) small').textContent==='图 3'"),'ordered extra slot');
  for(let i=0;i<6;i++)await editor.click('.more-references');
  const back='.reference-nav button:first-child',forward='.reference-nav button:last-child';
  await editor.click(back);await editor.click(back);
  assert(await editor.evaluate("document.querySelector('.reference-nav button:first-child').disabled"));
  assert(await editor.point('.reference-tile:first-child input'));
  await editor.click(forward);await editor.click(forward);
  assert(await editor.point('.reference-tile:last-child input'));
  assert(await editor.evaluate("document.querySelector('.reference-nav button:last-child').disabled"));
  await editor.click(back);await editor.click(back);
  const firstSlot=await editor.point('.reference-tile:first-child input');
  await editor.send('Input.dispatchMouseEvent',{type:'mouseWheel',...firstSlot,deltaX:0,deltaY:100});
  await until(()=>editor.evaluate("document.querySelector('.reference-slots').scrollLeft>0"),'wheel advances reference strip');
  await editor.click(back);
  assert.deepEqual(await editor.evaluate("Array.from(document.querySelectorAll('.reference-tile small'),s=>s.textContent).filter(Boolean)"),['图 2','图 3']);
  await editor.screenshot('create-preset');
  await editor.chooseFile(path.join(root,'preset-options.png'));
  await until(()=>editor.evaluate("document.querySelector('.preset-preview img').src.startsWith('data:image/png')"),'decoded preview');
  await editor.click('.add-preset');
  await until(()=>ev("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.some(a=>a.name==='柔光白模'&&a.prompt==='用柔和的光线表现建筑体块'&&a.outputCount===8&&a.referenceResourceIds?.length>=1&&a.cover.startsWith('data:image/png')))"),'saved preview and parameters');
  await until(()=>ev("Array.from(document.querySelectorAll('.ability')).some(c=>c.textContent==='柔光白模'&&c.querySelector('img').src.startsWith('data:image/png'))"),'visible preset card');
 }finally{editor.close();}
 await ev("document.querySelector('#settings').click()");
 const settings=await webview('manager');
 try{
  await until(()=>settings.evaluate("document.querySelector('#settings-updates')?.hasAttribute('aria-current')"),'initial settings selection');
  await settings.click('#settings-shortcuts');
  await settings.click('#settings-storage');
  assert(await settings.evaluate("document.querySelector('#back').hidden && document.querySelector('#settings-storage').hasAttribute('aria-current') && document.querySelector('.settings-sidebar').getBoundingClientRect().right <= document.querySelector('.settings-details').getBoundingClientRect().left"));
  await until(()=>settings.evaluate("document.querySelector('#storage-usage')?.textContent.includes('MiB')"),'storage usage');
  assert(await settings.evaluate("!document.querySelector('#storage-drag-section').hidden&&document.querySelector('.storage-overview').textContent.includes('保存完整恢复副本')"));
  assert(await settings.evaluate("!document.querySelector('#storage-recovery')&&!document.querySelector('#storage-results')"));
  await settings.screenshot('storage-overview');await settings.click('#dismiss');
 }finally{settings.close();}
 console.log('WebView input, bounds, persistence and re-add passed');
 }finally{board.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
