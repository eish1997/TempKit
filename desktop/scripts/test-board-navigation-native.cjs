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

async function webview(page) {
  const endpoint = 'http://127.0.0.1:' + port;
  const target = await until(async () => {
    const list = await (await fetch(endpoint + '/json/list')).json();
    return list.find(t => {
      const u = new URL(t.url);
      return t.type === 'page' && (page==='ink'?u.hostname==='qgtool.localhost'&&u.pathname.endsWith('/ink.html'):u.hostname==='tauri.localhost'&&u.pathname==='/'+page+'.html');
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
 const board=await webview('board'),result={physicalInputTest:false,checks:[],paint:[]};
 const ev=expression=>board.evaluate(expression);
 const scene=()=>ev("window.__TAURI__.core.invoke('scene_snapshot')");
 const bounds=()=>ev("(()=>{const el=document.querySelector('.board-image');return {image:el.getBoundingClientRect().toJSON(),dpr:devicePixelRatio,viewport:[innerWidth,innerHeight]}})()");
 const wheel=delta=>ev(`document.querySelector('#canvas').dispatchEvent(new WheelEvent('wheel',{deltaY:${delta},clientX:150,clientY:150,bubbles:true,cancelable:true}))`);
 async function cameraZoom(value){await ev("if(document.body.classList.contains('desktop-mode'))document.querySelector('#canvas-mode').click();document.querySelector('#zoom-value').click()");await wheel(-Math.log(value)/.0015);await pause(150);}
 async function importImage(w,h,name){await ev(`(async()=>{const c=document.createElement('canvas');c.width=${w};c.height=${h};const x=c.getContext('2d');x.fillStyle='#ee7020';x.fillRect(0,0,c.width,c.height);x.fillStyle='#40cc80';x.fillRect(3,3,c.width-6,c.height-6);for(let i=0;i<c.width;i+=12){x.fillStyle=i%24?'#fff':'#101010';x.fillRect(i,80,6,c.height-160)}const b=await new Promise(r=>c.toBlob(r));const d=new DataTransfer();d.items.add(new File([b],${JSON.stringify(name)},{type:'image/png'}));document.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));})()`);}
 async function dragTo(target,hold=false){const b=await bounds(),p={x:b.image.left+Math.min(15,b.image.width/4),y:b.image.top+Math.min(15,b.image.height/4)};assert(p.x>=0&&p.y>=0&&p.x<b.viewport[0]&&p.y<b.viewport[1],'drag must start in viewport '+JSON.stringify(p));await board.mouse('mouseMoved',p,0);await board.mouse('mousePressed',p,1);for(let i=1;i<=60;i++){await board.mouse('mouseMoved',{x:p.x+(target.x-p.x)*i/60,y:p.y+(target.y-p.y)*i/60},1);await pause(4)}if(!hold)await board.mouse('mouseReleased',target,0);}
 async function paintCheck(name){const b=await bounds();await board.screenshot(name+'-before');await ev("document.querySelector('#canvas').style.visibility='hidden'");await pause(60);await ev("document.querySelector('#canvas').style.visibility=''");await pause(100);await board.screenshot(name+'-repaint');result.paint.push({name,...b});}
 try{
  await until(()=>ev("typeof document.querySelector('#files')?.onchange==='function'&&!document.body.inert"),'ready');await pause(1000);
  await board.send('Page.enable',{});const resources=await board.send('Page.getResourceTree',{}),frame=resources.frameTree.frame;for(const name of ['board.js','board-navigation.js','board-image-layout.js','board.css']){const entry=resources.frameTree.resources.find(r=>new URL(r.url).pathname==='/'+name);const content=await board.send('Page.getResourceContent',{frameId:frame.id,url:entry?.url||new URL(name,frame.url).href});const expected=fs.readFileSync(path.resolve(__dirname,'../ui',name)),actual=content.base64Encoded?Buffer.from(content.content,'base64').toString('utf8'):content.content;fs.writeFileSync(path.join(root,'embedded-'+name+'.txt'),actual);assert(actual===expected.toString('utf8')||(name.endsWith('.css')&&actual===expected.toString('latin1').replace(/[\x80-\x9f]/g,c=>'€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'[c.charCodeAt(0)-128])),'embedded source differs: '+name);}
  await importImage(2560,1440,'original-2k.png');await until(()=>ev("document.querySelectorAll('.board-image').length===1"),'original imported');await pause(500);
  let b=await bounds();assert(Math.abs(b.image.width*b.dpr-2560)<.1);assert(Math.abs(b.image.height*b.dpr-1440)<.1);assert.equal(await ev("document.querySelector('#zoom-value').textContent"),'100%');assert.equal(await ev("document.querySelectorAll('.board-image button').length"),0);
  result.original=b;result.checks.push('2K import at 100% matches source physical pixels; no remove button');await board.screenshot('original-100');
  for(const [value,label] of [[.001,'5%'],[100,'400%']]){await cameraZoom(value);assert.equal(await ev("document.querySelector('#zoom-value').textContent"),label);}
  result.checks.push('camera min/max clamp 5/400');
  for(const mode of (process.env.NAV_INTERACTIONS_ONLY?[]:['white','gray','black','preview']))for(const z of [.05,.373]){
   await cameraZoom(z);
   // Recenter using the existing arrange-and-fit action, then zoom at its first image anchor.
   await ev("document.querySelector('#fit').click()");await pause(100);

   // The next wheel event acts on the live camera, ahead of the debounced host snapshot.
   const liveZoom=()=>ev("new DOMMatrix(document.querySelector('#world').style.transform).a");
   const actual=await liveZoom();
   const anchor=await bounds();const p={x:anchor.image.left+10,y:anchor.image.top+10};
   await ev(`document.querySelector('#canvas').dispatchEvent(new WheelEvent('wheel',{deltaY:${-Math.log(z/actual)/.0015},clientX:${p.x},clientY:${p.y},bubbles:true,cancelable:true}))`);
   assert(Math.abs(await liveZoom()-z)<.0001,'requested camera zoom before drag');
   if(mode==='preview')await ev("document.querySelector('#canvas-mode').click()");else await ev(`document.body.dataset.boardBackground=${JSON.stringify(mode)}`);
   await dragTo({x:Math.min(600,b.viewport[0]-100),y:Math.min(550,b.viewport[1]-100)});
   await dragTo({x:120,y:100},true);await paintCheck(mode+'-'+z+'-held');await board.mouse('mouseReleased',{x:120,y:100},0);await pause(150);await paintCheck(mode+'-'+z+'-released');
   const style=await ev("(()=>{const e=document.querySelector('.board-image'),f=getComputedStyle(e.querySelector('figure'));return{selected:e.classList.contains('selected'),outline:f.outlineColor,width:parseFloat(f.outlineWidth),scale:parseFloat(e.style.getPropertyValue('--selection-width')),shadow:f.boxShadow,radius:f.borderRadius,overflow:f.overflow,willChange:getComputedStyle(e).willChange}})()");
   assert(style.selected);assert.equal(style.outline,'rgb(56, 189, 248)');assert(style.width>0);assert(Math.abs(style.scale*z-2)<.02);assert.equal(style.shadow,'none');assert.equal(style.radius,'0px');assert.equal(style.overflow,'visible');assert.equal(style.willChange,'auto');
  }
  if(result.paint.length)result.checks.push('selected edges across zoom/background; '+result.paint.length+' held/released repaint comparisons captured');else result.paintSkipped=true;
  await cameraZoom(1);await ev("document.querySelector('#fit').click()");await pause(400);await ev("document.querySelector('#canvas-mode').click()");
  for(const [delta,expected] of [[100000,.05],[-100000,4]]){await ev(`document.querySelector('.board-image').dispatchEvent(new WheelEvent('wheel',{deltaY:${delta},clientX:150,clientY:150,bubbles:true,cancelable:true}))`);await pause(400);assert.equal((await scene()).items[0].displayScale,expected);}
  await ev("document.querySelector('#canvas-mode').click()");await importImage(300,900,'portrait.png');await importImage(203,107,'odd-size.png');await until(()=>ev("document.querySelectorAll('.board-image').length===3"),'three images');await ev("document.querySelector('#fit').click()");await pause(500);
  await until(async()=>(await scene()).items.length===3,'three imports durably saved before reload baseline');
  const saved=await scene(),geometry=await ev("[...document.querySelectorAll('.board-image')].map(e=>({id:e.dataset.image,rect:e.getBoundingClientRect().toJSON(),title:e.title,selected:e.classList.contains('selected'),outline:getComputedStyle(e.querySelector('figure')).outlineStyle}))");
  for(let i=1;i<3;i++){const ratio=i===1?300/900:203/107;assert(Math.abs(geometry[i].rect.width/geometry[i].rect.height-ratio)<.001);assert.equal(geometry[i].outline,'none');}
  await board.screenshot('fit-selected-and-unselected');await board.send('Page.reload',{});await until(()=>ev("document.querySelectorAll('.board-image').length===3&&!document.body.inert"),'restore');await pause(800);const restored=await scene();assert.deepEqual(restored.items,saved.items);assert.equal(restored.scale,saved.scale);assert.deepEqual(restored.selection,saved.selection);
  result.checks.push('preview individual 5/400 saved; portrait/odd ratios; fit; persisted items/selection/camera survive reload');result.saved=saved;
  const press=async(key,code,v)=>{await board.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:v});await board.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:v});};
  const nativeDouble=async()=>{const r=(await bounds()).image;const p={x:r.left+Math.min(50,r.width/3),y:r.top+Math.min(60,r.height/3)};await board.mouse('mouseMoved',p,0);await board.send('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:2});await board.send('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:2});await pause(500);assert(await ev("!document.querySelector('#image-preview')&&!document.querySelector('#board-minimap').hidden&&!document.querySelector('#canvas').hidden"));};
  assert.equal(await ev("document.querySelector('#board-minimap').hidden"),false);const beforeNav=await scene();await ev("window.navTrace=[];for(const type of ['pointerdown','pointermove','pointerup','lostpointercapture','focusin','keydown'])document.addEventListener(type,e=>navTrace.push({type,target:e.target.id,key:e.key,active:document.activeElement?.id}),true);for(const type of ['blur','resize'])window.addEventListener(type,()=>navTrace.push({type}));");
  const mr=await ev("document.querySelector('#board-minimap').getBoundingClientRect().toJSON()");const mp={x:mr.left+mr.width*.7,y:mr.top+mr.height*.65};
  await board.mouse('mouseMoved',mp,0);await board.mouse('mousePressed',mp,1);await board.mouse('mouseReleased',mp,0);await pause(400);const navigated=await scene();assert.notDeepEqual([navigated.tx,navigated.ty],[beforeNav.tx,beforeNav.ty]);assert.deepEqual(navigated.items,beforeNav.items);assert.deepEqual(navigated.selection,beforeNav.selection);
  await board.mouse('mousePressed',mp,1);await board.mouse('mouseMoved',{x:mp.x-25,y:mp.y-20},1);await press('Escape','Escape',27);await board.mouse('mouseReleased',{x:mp.x-25,y:mp.y-20},0);await pause(400);const cancelled=await scene();assert(Math.abs(cancelled.tx-navigated.tx)<.001&&Math.abs(cancelled.ty-navigated.ty)<.001);
  result.nav={navigated,cancelled,focus:await ev("({active:document.activeElement?.id,mapHidden:document.querySelector('#board-minimap').hidden,canvasHidden:document.querySelector('#canvas')?.hidden})")};await press('ArrowRight','ArrowRight',39);await pause(400);result.nav.afterArrow=await scene();result.nav.trace=await ev("navTrace");assert(result.nav.afterArrow.tx<cancelled.tx);result.checks.push('minimap click, drag Escape cancellation, keyboard navigation preserve image coordinates');
  await ev("document.querySelector('#fit').click()");await pause(400);const beforePreview=await scene();await nativeDouble();
  const focused=await scene(),fb=await bounds();
  assert.notDeepEqual([focused.scale,focused.tx,focused.ty],[beforePreview.scale,beforePreview.tx,beforePreview.ty]);assert.deepEqual(focused.items,beforePreview.items);
  assert(Math.abs(fb.image.x+fb.image.width/2-fb.viewport[0]/2)<.1);assert(Math.abs(fb.image.y+fb.image.height/2-fb.viewport[1]/2)<.1);
  assert(fb.image.left>=15.9&&fb.image.top>=15.9&&fb.image.right<=fb.viewport[0]-15.9&&fb.image.bottom<=fb.viewport[1]-15.9);
  assert(Math.min(fb.image.left,fb.image.top)<16.1);assert.equal(await ev("document.querySelectorAll('.board-image').length"),3);
  await board.screenshot('camera-focused-image');
  const center={x:fb.viewport[0]/2,y:fb.viewport[1]/2},shifted={x:center.x+60,y:center.y+40};
  await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await board.mouse('mouseMoved',center,0);await board.mouse('mousePressed',center,1);await board.mouse('mouseMoved',shifted,1);await board.mouse('mouseReleased',shifted,0);
  await board.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});await pause(500);
  const panned=await scene();assert(Math.abs(panned.tx-focused.tx-60)<.1&&Math.abs(panned.ty-focused.ty-40)<.1);assert.deepEqual(panned.items,focused.items);
  await board.send('Input.dispatchMouseEvent',{type:'mouseWheel',...center,deltaX:0,deltaY:-180});await pause(500);
  const zoomed=await scene();assert(zoomed.scale>panned.scale);assert.deepEqual(zoomed.items,panned.items);
  await board.send('Page.reload',{});await until(()=>ev("document.querySelectorAll('.board-image').length===3&&!document.body.inert"),'focused camera reload');await pause(700);
  const focusRestored=await scene();assert.deepEqual([focusRestored.scale,focusRestored.tx,focusRestored.ty],[zoomed.scale,zoomed.tx,zoomed.ty]);assert.deepEqual(focusRestored.items,zoomed.items);
  await ev("document.querySelector('#fit').click()");await pause(400);await ev("document.querySelector('#canvas-mode').click()");
  const beforeTransparent=await scene();await nativeDouble();const transparentFocused=await scene();
  assert(await ev("document.body.classList.contains('desktop-mode')"));assert.deepEqual(transparentFocused.items,beforeTransparent.items);
  await board.screenshot('transparent-camera-focused');await ev("document.querySelector('#canvas-mode').click()");
  await nativeDouble();const beforeMove=await scene(),mb=await bounds();await dragTo({x:mb.image.left+55,y:mb.image.top+65});await pause(500);
  const afterMove=await scene();assert.notDeepEqual([afterMove.items[0].x,afterMove.items[0].y],[beforeMove.items[0].x,beforeMove.items[0].y]);assert.deepEqual(afterMove.items.slice(1),beforeMove.items.slice(1));
  result.focus={before:beforePreview,focused,panned,zoomed,restored:focusRestored,transparentFocused};
  result.checks.push('CDP doubleclick fits camera without modal or material changes; Space pan, wheel zoom, image drag, persistence and transparent mode remain available');
  await ev("(()=>{const i=document.createElement('input');i.id='delete-guard-test';i.value='abcd';document.body.append(i);i.focus();i.setSelectionRange(0,1)})()");await press('Delete','Delete',46);assert.equal((await scene()).items.length,3);await ev("document.querySelector('#delete-guard-test').remove()");
  await nativeDouble();await press('Delete','Delete',46);await pause(500);assert.equal((await scene()).items.length,2);assert(await ev("!document.querySelector('#canvas').hidden"));
  await ev("document.querySelector('#fit').click()");await pause(300);const rects=await ev("[...document.querySelectorAll('.board-image')].map(e=>e.getBoundingClientRect().toJSON())");const from={x:Math.min(...rects.map(r=>r.left))-8,y:Math.min(...rects.map(r=>r.top))-8},to={x:Math.max(...rects.map(r=>r.right))+8,y:Math.max(...rects.map(r=>r.bottom))+8};
  await board.mouse('mouseMoved',from,0);await board.mouse('mousePressed',from,1);await board.mouse('mouseMoved',to,1);await board.mouse('mouseReleased',to,0);assert.equal(await ev("document.querySelectorAll('.board-image.selected').length"),2);await ev('new Promise(requestAnimationFrame)');await press('Delete','Delete',46);await pause(500);assert.equal((await scene()).items.length,0);assert(await ev("document.querySelector('#board-minimap').hidden"));
  for(const item of saved.items){const original=await ev(`window.__TAURI__.core.invoke('resource_read',{id:${JSON.stringify(item.resourceId)}}).then(r=>({width:r.record.resource.media.width,bytes:r.data.length}))`);assert(original.width>0&&original.bytes>0);}
  await board.send('Page.reload',{});await until(()=>ev("document.body&&!document.body.inert&&typeof document.querySelector('#files')?.onchange==='function'"),'empty reload');await pause(800);assert.equal((await scene()).items.length,0);assert.equal(await ev("document.querySelectorAll('.board-image').length"),0);
  result.checks.push('Delete respects text input; deletes focused single and marquee multi; originals retained; deleted placements do not return after reload');result.status='passed';
 }catch(e){result.status='failed';result.error=String(e.stack);result.failureState=await ev("({active:document.activeElement?.outerHTML?.slice(0,400),canvasHidden:document.querySelector('#canvas')?.hidden,selection:[...document.querySelectorAll('.board-image.selected')].map(e=>e.dataset.image),trace:window.navTrace?.slice(-30)})");throw e}
 finally{fs.writeFileSync(path.join(root,'board-navigation-result.json'),JSON.stringify(result,null,2));fs.writeFileSync(path.join(root,'paint-result.json'),JSON.stringify(result.paint,null,2));board.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
