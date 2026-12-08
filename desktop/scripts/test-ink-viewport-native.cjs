'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),port=Number(process.argv[3]);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
assert.equal(path.dirname(root),path.resolve(__dirname,'../evidence/notes-rich-migration/ink-viewport'));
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
 const board=await webview('board');let ink,manager;
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#files')?.onchange==='function'"),'main ready');await pause(700);
  await board.evaluate("document.querySelector('#settings').click()");await pause(500);manager=await webview('manager');await until(()=>manager.evaluate("typeof document.querySelector('#settings-updates')?.onclick==='function'"),'manager ready');
  const invoke=async(command,args={})=>{if(command.startsWith('ink_')){const state=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");args={...args,toolGeneration:state.runtime.ink.generation};}return (command.startsWith('tools_')?manager:board).evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`)};
  const packageDir=path.resolve(__dirname,'../dist/ink-viewport/packages'),file=fs.readdirSync(packageDir).find(n=>n.startsWith('ink-1.0.5-'));
  const old=Array.from(fs.readFileSync(path.resolve(__dirname,'../dist/tool-plugins/f60acca653ac/ink-1.0.4-dded496a41c9.qgtool')));
  const install=async bytes=>{const state=await invoke('tools_read');return invoke('tools_install_package',{bytes,expectedRevision:state.tools.ink.revision})};
  const enable=async enabled=>{const state=await invoke('tools_read');return invoke('tools_set_enabled',{id:'ink',enabled,expectedRevision:state.tools.ink.revision,clearRevision:null})};
  await install(old);await enable(true);assert.equal((await invoke('tools_read')).tools.ink.installedVersion,'1.0.4');
  require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'install-ink-package.cjs'),root,String(port),path.join(packageDir,file)],{stdio:'pipe'});assert.equal((await invoke('tools_read')).tools.ink.installedVersion,'1.0.5');
  await invoke('ink_set_active',{enabled:true});ink=await webview('ink');await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function'"),'ink ready');await pause(500);
  if(process.env.QUICKGEN_WIDTH_SLIDER_TEST==='1'){
    await until(()=>board.evaluate("!!document.querySelector('.tool-width-slider input')"),'width slider');
    await board.evaluate("document.querySelector('#notch').click()");
    await until(()=>board.evaluate("getComputedStyle(document.querySelector('.tool-width-slider input')).visibility==='visible'"),'toolbar visible');
    await board.screenshot('width-slider-before');
    fs.writeFileSync(path.join(root,'width-slider-debug.json'),JSON.stringify(await board.evaluate("(()=>{const e=document.querySelector('.tool-width-slider input'),r=e.getBoundingClientRect();return {rect:r.toJSON(),hit:document.elementFromPoint(r.right-2,r.y+12)?.outerHTML,hidden:document.querySelector('#dock').hidden,visibility:getComputedStyle(e).visibility};})()")));
    const slider=await board.evaluate("(()=>{const e=document.querySelector('.tool-width-slider input'),r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,min:e.min,max:e.max};})()");
    assert.equal(slider.min,'1');assert.equal(slider.max,'32');assert(slider.width>=60);
    await board.mouse('mousePressed',{x:slider.x+2,y:slider.y+12},1);
    await board.mouse('mouseMoved',{x:slider.x+slider.width/2,y:slider.y+12},1);
    await board.mouse('mouseReleased',{x:slider.x+slider.width/2,y:slider.y+12},0);
    await until(async()=>{const width=(await invoke('load_config')).ink.width;return width>=15&&width<=18},'drag commits midpoint');
    await board.mouse('mousePressed',{x:slider.x+slider.width-2,y:slider.y+12},1);
    await board.mouse('mouseReleased',{x:slider.x+slider.width-2,y:slider.y+12},0);
    await until(async()=>(await invoke('load_config')).ink.width===32,'slider persisted 32');
    await board.evaluate("document.querySelector('.tool-width-slider input').focus()");
    await board.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
    await board.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
    await until(async()=>(await invoke('load_config')).ink.width===31,'keyboard width');
    for(const theme of ['dark','light']){
      await board.evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)};document.body.classList.toggle('light',${JSON.stringify(theme)}==='light')`);
      await board.screenshot('width-slider-'+theme);
    }
    await invoke('ink_style',{style:{color:'#ed6957',width:3}});
    await until(()=>board.evaluate("document.querySelector('.tool-width-slider input').value==='3'"),'host width reflected');
  }
  const snap=()=>ink.evaluate("window.__TAURI__.core.invoke('ink_snapshot')");
  const key=(type,key,code,vk)=>ink.send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk});
  const space=down=>key(down?'keyDown':'keyUp',' ','Space',32);
  const drag=async(a,b,button='left')=>{const buttons=button==='right'?2:button==='middle'?4:1;await ink.send('Input.dispatchMouseEvent',{type:'mouseMoved',...a,button:'none',buttons:0});await ink.send('Input.dispatchMouseEvent',{type:'mousePressed',...a,button,buttons,clickCount:1});await ink.send('Input.dispatchMouseEvent',{type:'mouseMoved',...b,button:'none',buttons});await ink.send('Input.dispatchMouseEvent',{type:'mouseReleased',...b,button,buttons:0,clickCount:1});await pause(200)};
  await drag({x:200,y:200},{x:300,y:220});let initial=await until(async()=>{const s=await snap();return s.session.objects.length===1&&s},'stroke saved');const original=initial.session.objects;
  await ink.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:300,y:300,deltaX:0,deltaY:-120});await until(async()=>(await snap()).session.style.width===4,'wheel width');assert.equal((await invoke('load_config')).ink.width,4);if(process.env.QUICKGEN_WIDTH_SLIDER_TEST==='1')await until(()=>board.evaluate("document.querySelector('.tool-width-slider input').value==='4'"),'wheel reflected in slider');
  await space(true);await drag({x:400,y:300},{x:480,y:340});await space(false);let state=await snap();assert.deepEqual(state.session.viewport,{x:80,y:40,scale:1});assert.deepEqual(state.session.objects,original);
  await space(true);await ink.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:400,y:300,deltaX:0,deltaY:-120});await space(false);await until(async()=>(await snap()).session.viewport.scale>1,'zoom');state=await snap();const view=state.session.viewport;const off={x:state.screen.offset_x,y:state.screen.offset_y};assert(Math.abs((400+off.x-view.x)/view.scale-(320+off.x))<.01);assert.deepEqual(state.session.objects,original);
  await ink.evaluate("document.querySelector('#ink').dispatchEvent(new MouseEvent('dblclick',{clientX:500,clientY:400,bubbles:true,cancelable:true}))");await until(()=>ink.evaluate("!!document.querySelector('#ink-text')"),'text editor');
  const textPosition=await ink.evaluate("(()=>{const r=document.querySelector('#ink-text').getBoundingClientRect();return {x:r.x,y:r.y}})()");assert(Math.abs(textPosition.x-500)<1&&Math.abs(textPosition.y-400)<1);
  await ink.evaluate("(()=>{const t=document.querySelector('#ink-text');t.value='平移与缩放 ABC';t.dispatchEvent(new InputEvent('input',{bubbles:true}))})()");await key('keyDown','Enter','Enter',13);await until(async()=>(await snap()).session.objects.length===2,'text saved');
  const beforeMove=(await snap()).session.objects[1].item;await drag({x:700,y:500},{x:760,y:530},'middle');state=await snap();const moved=state.session.objects.find(e=>e.item.id===beforeMove.id).item;assert(Math.abs(moved.content.x-beforeMove.content.x-60/view.scale)<.01);assert(Math.abs(moved.content.y-beforeMove.content.y-30/view.scale)<.01);
  await ink.screenshot('scaled-stroke-text');const p=original[0].item.content.points[0],q=original[0].item.content.points.at(-1),local=p=>({x:p.x*view.scale+view.x-off.x,y:p.y*view.scale+view.y-off.y});await drag(local(p),local(q),'right');await until(async()=>(await snap()).session.objects.length===1,'scaled erase');
  await ink.send('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});await until(async()=>(await snap()).session.objects.length===2,'erase undo');assert.deepEqual((await snap()).session.viewport,view);
  await space(true);await ink.mouse('mousePressed',{x:800,y:400},1);await ink.mouse('mouseMoved',{x:820,y:410},1);await invoke('ink_set_active',{enabled:false});state=await snap();assert.equal(state.session.active,false);assert(Math.abs(state.session.viewport.x-view.x-20)<.01);assert(Math.abs(state.session.viewport.y-view.y-10)<.01);const retained=state.session.viewport;
  await invoke('ink_set_active',{enabled:true});assert.deepEqual((await snap()).session.viewport,retained);await ink.send('Page.reload',{});await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function'"),'reloaded surface');assert.deepEqual((await snap()).session.viewport,retained);
  await ink.screenshot('retained-view');await invoke('ink_set_active',{enabled:false});
  fs.writeFileSync(path.join(root,'viewport-result.json'),JSON.stringify({package:file,oldPackageAccepted:true,upgrade:true,widthPersisted:true,panLeavesObjects:true,zoomAnchored:true,textProjected:true,middleMoveUnprojected:true,scaledEraseUndo:true,flushPendingPan:true,reactivateAndReloadRetainView:true,physicalInputTest:false},null,2));
 }finally{ink?.close();manager?.close();board.close()}
})().catch(e=>{fs.writeFileSync(path.join(root,'viewport-failure.txt'),String(e.stack));console.error(e);process.exitCode=1});
