'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),port=Number(process.argv[3]);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
assert.equal(path.dirname(root),path.resolve(__dirname,'../evidence/settings-reorganization/image-trails'));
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

async function webview(page) {
  const endpoint = 'http://127.0.0.1:' + port;
  const target = await until(async () => {
    const list = await (await fetch(endpoint + '/json/list')).json();
    return list.find(t => {
      const u = new URL(t.url);
      return t.type === 'page' && u.hostname === 'tauri.localhost' && u.pathname === '/' + page + '.html';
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
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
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
  async function chooseFile(filename) {
    const document=await send('DOM.getDocument',{}), field=await send('DOM.querySelector',{nodeId:document.root.nodeId,selector:'input[type=file]'});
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
 const board=await webview('board');
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#files')?.onchange==='function'"),'board ready');await pause(1500);
  await board.evaluate(`(async()=>{const c=document.createElement('canvas');c.width=${Number(process.env.PAINT_WIDTH||900)};c.height=${Number(process.env.PAINT_HEIGHT||550)};const x=c.getContext('2d');x.fillStyle='#ff7000';x.fillRect(0,0,c.width,c.height);x.fillStyle='#40ff30';x.fillRect(2,2,c.width-4,c.height-4);for(let i=100;i<700;i+=10){x.fillStyle=i%20?'#fff':'#101010';x.fillRect(i,120,5,300)}const b=await new Promise(r=>c.toBlob(r));const dt=new DataTransfer();dt.items.add(new File([b],'paint-fixture.png',{type:'image/png'}));if(${process.env.PAINT_FINAL==='1'})dt.items.add(new File([b],'paint-second.png',{type:'image/png'}));document.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));})()`);
  await until(()=>board.evaluate("!!document.querySelector('.board-image')"),'imported image');
  await board.evaluate("if(document.querySelector('#canvas').hidden)document.querySelector('#stack').click()");await pause(400);
  if(process.env.PAINT_FINAL==='1'){
   const p=await board.evaluate("(()=>{const r=document.querySelectorAll('.board-image')[1].getBoundingClientRect();return {x:r.left+25,y:r.top+25}})()");
   await board.mouse('mouseMoved',p,0);await board.mouse('mousePressed',p,1);await board.mouse('mouseMoved',{x:1350,y:650},1);await board.mouse('mouseReleased',{x:1350,y:650},0);
  }
  if(process.env.PAINT_ITEM_SCALE){
   await board.evaluate("document.querySelector('#canvas-mode').click()");
   const anchor=await board.evaluate("(()=>{const r=document.querySelector('.board-image').getBoundingClientRect();return {x:r.x+25,y:r.y+25}})()");
   await board.send('Input.dispatchMouseEvent',{type:'mouseWheel',...anchor,deltaX:0,deltaY:-Math.log(Number(process.env.PAINT_ITEM_SCALE))/.0015});await pause(200);
   await board.evaluate("document.querySelector('#canvas-mode').click()");
  }
  // Exercise actual pan/zoom and drag handlers with fractional camera transforms.
  const results=[];
  for(const variant of (process.env.PAINT_VARIANTS||'baseline,composited').split(',')){
   await board.evaluate(`(()=>{document.querySelector('#paint-probe-style')?.remove();const s=document.createElement('style');s.id='paint-probe-style';s.textContent=${JSON.stringify(variant==='composited'?'.board-image{will-change:transform}':variant==='drag-layer'?'.board-image.dragging{will-change:transform}':variant==='canvas-layer'?'#canvas{transform:translateZ(0)}':variant==='unclip'?'.board-image figure{overflow:visible}':variant==='contain'?'.board-image{contain:paint;overflow-clip-margin:4px}':'')};document.head.append(s)})()`);
   if(variant==='translate')await board.evaluate(`(()=>{const w=document.querySelector('#world');const apply=()=>{for(const el of w.querySelectorAll('.board-image')){const x=el.style.left,y=el.style.top;if(x!=='0px'||y!=='0px'){el.style.translate=x+' '+y;el.style.left='0px';el.style.top='0px'}}};new MutationObserver(apply).observe(w,{subtree:true,attributes:true,attributeFilter:['style']});apply()})()`);
   if(variant.startsWith('final-'))await board.evaluate(`(()=>{document.body.dataset.boardBackground=${JSON.stringify(variant.slice(6))};if(document.body.classList.contains('desktop-mode')!==${variant==='final-preview'})document.querySelector('#canvas-mode').click()})()`);
   for(const zooms of (process.env.PAINT_ZOOMS?process.env.PAINT_ZOOMS.split(',').map(Number):[0,4,7])){
    await board.evaluate("document.querySelector('#zoom-value').click()");
    const anchor=await board.evaluate("(()=>{const r=document.querySelector('.board-image').getBoundingClientRect();return {x:r.left+25,y:r.top+25}})()");
    if(zooms)await board.send('Input.dispatchMouseEvent',{type:'mouseWheel',...anchor,deltaX:0,deltaY:-zooms*Math.log(1.2)/.0015});await pause(100);
    for(let i=0;i<18;i++){
     const p=await board.evaluate("(()=>{const r=document.querySelector('.board-image').getBoundingClientRect();return {x:r.left+Math.min(25,r.width/3),y:r.top+Math.min(25,r.height/3)}})()");
     assert(p.x>0&&p.y>0&&p.x<800&&p.y<700,'drag starts inside canvas: '+JSON.stringify(p));
     const target=process.env.PAINT_DIAGONAL==='1'&&i>=16?(i===16?{x:650,y:600}:{x:120,y:100}):{x:120+(i*83)%600,y:100+(i*59)%350};
     await board.mouse('mouseMoved',p,0);await board.mouse('mousePressed',p,1);
     const steps=process.env.PAINT_HOLD==='1'&&i===17?60:4;
     for(let j=1;j<=steps;j++){await board.mouse('mouseMoved',{x:p.x+(target.x-p.x)*j/steps,y:p.y+(target.y-p.y)*j/steps},1);await pause(process.env.PAINT_HOLD==='1'?4:20)}
     if(process.env.PAINT_HOLD==='1'&&i===17){
      const name=variant+'-'+zooms+'-held';
      const bounds=await board.evaluate("(()=>{const el=document.querySelector('.board-image');return {image:el.getBoundingClientRect().toJSON(),images:[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON()),dpr:devicePixelRatio}})()");
      await board.screenshot(name+'-before');
      await board.evaluate("document.querySelector('#canvas').style.visibility='hidden'");await pause(50);
      await board.evaluate("document.querySelector('#canvas').style.visibility=''");await pause(100);
      await board.screenshot(name+'-repaint');results.push({name,...bounds});
     }
     await board.mouse('mouseReleased',target,0);
    }
    await board.mouse('mouseMoved',{x:20,y:20},0);await pause(250);
    const name=variant+'-'+zooms;
    const bounds=await board.evaluate("(()=>{const el=document.querySelector('.board-image');return {image:el.getBoundingClientRect().toJSON(),images:[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON()),dpr:devicePixelRatio,viewport:[innerWidth,innerHeight],canvas:getComputedStyle(document.querySelector('#canvas')).backgroundColor,count:document.querySelectorAll('.board-image').length,world:getComputedStyle(document.querySelector('#world')).transform}})()");
    await board.screenshot(name+'-before');
    // Whole-canvas repaint reference; no state or image movement.
    await board.evaluate("document.querySelector('#canvas').style.visibility='hidden'");await pause(50);
    await board.evaluate("document.querySelector('#canvas').style.visibility=''");await pause(250);
    await board.screenshot(name+'-repaint');results.push({name,...bounds});
   }
  }
  if(process.env.PAINT_FINAL==='1'){
   const snapshot=await board.evaluate("window.__TAURI__.core.invoke('scene_snapshot')");
   if(snapshot.passthrough){const r=await board.evaluate("document.querySelector('.board-image').getBoundingClientRect().toJSON()");await board.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:r.left+25,y:r.top+25,deltaX:0,deltaY:Math.log(snapshot.items[0].displayScale||1)/.0015});await pause(200)}
   await board.evaluate("if(document.body.classList.contains('desktop-mode'))document.querySelector('#canvas-mode').click();document.querySelector('#fit').click()");await pause(300);
   const before=await board.evaluate("[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON())");
   const p={x:Math.min(...before.map(r=>r.left))-8,y:Math.min(...before.map(r=>r.top))-8},q={x:Math.max(...before.map(r=>r.right))+8,y:Math.max(...before.map(r=>r.bottom))+8};
   await board.mouse('mouseMoved',p,0);await board.mouse('mousePressed',p,1);await board.mouse('mouseMoved',q,1);await board.mouse('mouseReleased',q,0);
   assert.equal(await board.evaluate("document.querySelectorAll('.board-image.selected').length"),2,'marquee selects both images');
   const start={x:before[0].left+20,y:before[0].top+20},end={x:start.x+63,y:start.y+37};
   await board.mouse('mouseMoved',start,0);await board.mouse('mousePressed',start,1);await board.mouse('mouseMoved',end,1);await board.mouse('mouseReleased',end,0);
   const moved=await board.evaluate("[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON())");
   for(let i=0;i<2;i++){assert(Math.abs(moved[i].x-before[i].x-63)<.1);assert(Math.abs(moved[i].y-before[i].y-37)<.1)}
   const c={x:moved[0].left+20,y:moved[0].top+20};await board.mouse('mouseMoved',c,0);await board.mouse('mousePressed',c,1);await board.mouse('mouseMoved',{x:c.x+80,y:c.y+80},1);
   await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await board.mouse('mouseReleased',{x:c.x+80,y:c.y+80},0);
   const cancelled=await board.evaluate("[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON())");
   for(let i=0;i<2;i++){assert(Math.abs(cancelled[i].x-moved[i].x)<.1);assert(Math.abs(cancelled[i].y-moved[i].y)<.1)}
   await board.evaluate("document.querySelector('.board-image').focus()");await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await board.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await pause(800);
   const saved=await board.evaluate("window.__TAURI__.core.invoke('scene_snapshot')");
   const positions=await board.evaluate("[...document.querySelectorAll('.board-image')].map(e=>({id:e.dataset.image,translate:e.style.translate,willChange:getComputedStyle(e).willChange}))");
   for(const pos of positions){const item=saved.items.find(i=>i.id===pos.id);const xy=pos.translate.split(' ').map(parseFloat);assert(Math.abs(xy[0]-item.x)<.001&&Math.abs(xy[1]-item.y)<.001);assert.equal(pos.willChange,'auto')}
   await board.send('Page.reload',{});await until(()=>board.evaluate("document.querySelectorAll('.board-image').length===2"),'reload restores both images');await pause(1000);
   const restored=await board.evaluate("window.__TAURI__.core.invoke('scene_snapshot')");assert.deepEqual(restored.items.map(i=>[i.id,i.x,i.y,i.displayScale]),saved.items.map(i=>[i.id,i.x,i.y,i.displayScale]));
   fs.writeFileSync(path.join(root,'interaction-result.json'),JSON.stringify({multiDrag:true,cancelRestores:true,keyboardAndHostPositionsMatch:true,reloadRetainsPositions:true,noPermanentWillChange:true,physicalInputTest:false},null,2));
  }
  fs.writeFileSync(path.join(root,'paint-result.json'),JSON.stringify(results,null,2));
 }finally{board.close()}
})().catch(e=>{fs.writeFileSync(path.join(root,'paint-failure.txt'),String(e.stack));console.error(e);process.exitCode=1});
