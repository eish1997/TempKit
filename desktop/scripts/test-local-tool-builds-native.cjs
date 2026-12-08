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
      const index=++id, timer=setTimeout(()=>{requests.delete(index);reject(Error('No response: '+method));},110000);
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
 const board=await webview('board');let ink,manager;const result={physicalInputTest:false,checks:[]};
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#files')?.onchange==='function'"),'main ready');await pause(500);await board.evaluate("document.querySelector('#settings').click()");manager=await webview('manager');await until(()=>manager.evaluate("typeof document.querySelector('#settings-updates')?.onclick==='function'"),'manager ready');
  const invoke=(cmd,args={})=>manager.evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
  const dir=path.resolve(__dirname,'../dist/local-tool-builds/packages'),file=fs.readdirSync(dir).find(n=>n.startsWith('ink-')&&n.endsWith('.qgtool'));const bytes=fs.readFileSync(path.join(dir,file));
  let state=await invoke('tools_read');const oldPath=path.resolve(__dirname,'../dist/ink-regions/packages-1.0.7/ink-1.0.7-1479de8b90be.qgtool'),oldBytes=fs.readFileSync(oldPath),oldHash=require('node:crypto').createHash('sha256').update(oldBytes).digest('hex'),newHash=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  await invoke('tools_install_package',{bytes:Array.from(oldBytes),expectedRevision:state.tools.ink.revision});state=await invoke('tools_read');await invoke('tools_set_enabled',{id:'ink',enabled:true,expectedRevision:state.tools.ink.revision,clearRevision:null});state=await invoke('tools_read');
  await assert.rejects(()=>invoke('tools_install_package',{bytes:Array.from(bytes),expectedRevision:state.tools.ink.revision}),/同版本/);
  await assert.rejects(()=>board.evaluate(`window.__TAURI__.core.invoke('tools_replace_local_build',${JSON.stringify({bytes:Array.from(bytes),expectedRevision:state.tools.ink.revision,expectedSha256:oldHash})})`),/显式开发/);
  await assert.rejects(()=>invoke('tools_replace_local_build',{bytes:Array.from(bytes),expectedRevision:state.tools.ink.revision,expectedSha256:oldHash}),/停用/);
  const replace=(file,expected)=>require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'install-local-tool-build.cjs'),root,String(port),file,expected],{stdio:'pipe'});
  replace(path.join(dir,file),oldHash);let changed=(await invoke('tools_read')).tools.ink;assert.equal(changed.installedSha256,newHash);assert.equal(changed.installedVersion,'1.0.7');
  await assert.rejects(()=>invoke('tools_replace_local_build',{bytes:Array.from(bytes),expectedRevision:state.tools.ink.revision,expectedSha256:oldHash}),/已改变/);
  replace(oldPath,newHash);assert.equal((await invoke('tools_read')).tools.ink.installedSha256,oldHash);replace(path.join(dir,file),oldHash);state=await invoke('tools_read');
  assert(fs.existsSync(path.join(root,'tool-build-backups/ink')));result.checks.push('same-version local replace / rollback / replace through deployment adapter; normal install, active tool, wrong window and stale requests rejected');

  await board.evaluate(`window.__TAURI__.core.invoke('ink_set_active',{enabled:true,toolGeneration:${state.runtime.ink.generation}})`);ink=await webview('ink');await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function'&&!!document.querySelector('#ink').style.getPropertyValue('--ink-pencil-cursor')"),'ink ready');
  const snap=()=>ink.evaluate("window.__TAURI__.core.invoke('ink_snapshot')");
  const mouse=(type,x,y,button='left',modifiers=0)=>ink.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':button,buttons:type==='mouseReleased'?0:button==='right'?2:button==='middle'?4:1,clickCount:type==='mouseMoved'?0:1,modifiers});
  const drag=async(points,button='left',modifiers=0)=>{await mouse('mousePressed',...points[0],button,modifiers);for(const p of points.slice(1)){await mouse('mouseMoved',...p,button,modifiers);await pause(20);}await mouse('mouseReleased',...points.at(-1),button,modifiers);await pause(150);};
  const key=async(key,code,n,modifiers=0)=>{await ink.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:n,modifiers});await ink.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:n,modifiers});await pause(150);};
  for(const points of [[[200,100],[200,400]],[[350,100],[350,400]],[[100,200],[450,200]],[[100,300],[450,300]]])await drag(points);
  const before=await until(async()=>{const s=await snap();return s.session.objects.length===4&&s},'four strokes');await ink.screenshot('before-trim');
  await drag([[150,150],[400,150],[400,350],[150,350],[150,150]],'right',1);let s=await snap();assert.equal(s.session.objects.length,4);const ox=s.screen.offset_x,oy=s.screen.offset_y;
  for(const e of s.session.objects)for(const p of e.item.content.points)assert(p.x>=200+ox&&p.x<=350+ox&&p.y>=200+oy&&p.y<=300+oy);await ink.screenshot('trimmed-square');
  await key('z','KeyZ',90,2);assert.deepEqual((await snap()).session.objects,before.session.objects);await key('y','KeyY',89,2);result.checks.push('CDP pointer Alt-right trim leaves square; one undo/redo restores whole gesture');
  await key('2','Digit2',50);await mouse('mousePressed',275,250,'left',2);await mouse('mouseReleased',275,250,'left',2);s=await until(async()=>{const s=await snap();return s.session.objects.length===5&&s},'filled square');const fill=s.session.objects.find(e=>e.item.content.type==='fill');assert.equal(fill.item.content.style.color,'#f4c85b');assert(fill.item.content.runs.length>0);await ink.screenshot('filled-square');
  const pixel=await ink.evaluate("Array.from(document.querySelector('#ink').getContext('2d').getImageData(275*devicePixelRatio,250*devicePixelRatio,1,1).data)");assert.deepEqual(pixel,[244,200,91,255]);
  await mouse('mousePressed',500,450,'left',2);await mouse('mouseReleased',500,450,'left',2);await pause(150);assert.equal((await snap()).session.objects.length,5);assert(await ink.evaluate("document.querySelector('#ink-hint').textContent.includes('封闭')"));result.checks.push('actual Canvas raster fill matches selected color; open exterior rejected');
  await key('z','KeyZ',90,2);assert.equal((await snap()).session.objects.length,4);await key('y','KeyY',89,2);assert.equal((await snap()).session.objects.length,5);
  await drag([[600,400],[620,410]],'middle');const moved=(await snap()).session.objects.find(e=>e.item.id===fill.item.id);assert.equal(moved.item.content.x,fill.item.content.x+20);assert.equal(moved.item.content.y,fill.item.content.y+10);await key('z','KeyZ',90,2);assert.deepEqual((await snap()).session.objects.find(e=>e.item.id===fill.item.id),fill);
  const cursor=()=>ink.evaluate("(async()=>{const url=document.querySelector('#ink').style.getPropertyValue('--ink-pencil-cursor').match(/url\\(\"([^\"]+)/)[1];const image=new Image();image.src=url;await image.decode();return {width:image.width,cursor:getComputedStyle(document.querySelector('#ink')).cursor};})()");
  const small=await cursor();await ink.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:600,y:400,deltaX:0,deltaY:-120});await until(async()=>(await snap()).session.style.width===4,'wheel width');await pause(100);const large=await cursor();assert(large.width>small.width);result.checks.push('fill undo/redo and middle move; cursor PNG scales with wheel width');
  await ink.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});await drag([[600,400],[650,430]]);await ink.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:400,deltaX:0,deltaY:-120});await ink.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});await pause(200);s=await snap();assert(s.session.viewport.scale>1);assert.equal(s.session.objects.length,5);const retained=s.session;await ink.send('Page.reload',{});await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function'"),'reload');assert.deepEqual((await snap()).session.objects,retained.objects);await ink.screenshot('retained-fill-view');result.checks.push('space pan/zoom and surface reload retain host fill/strokes');
  result.status='passed';result.packageSHA256=require('node:crypto').createHash('sha256').update(bytes).digest('hex');result.cursor={small:small.width,large:large.width};
 }catch(error){result.status='failed';result.error=String(error.stack||error);throw error;}finally{fs.writeFileSync(path.join(root,'ink-regions-result.json'),JSON.stringify(result,null,2));ink?.close();manager?.close();board.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

