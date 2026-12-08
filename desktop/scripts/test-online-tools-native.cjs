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
      if(page==='library')return t.type==='page'&&u.hostname==='tauri.localhost'&&u.pathname==='/manager.html'&&u.searchParams.get('mode')==='library';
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
 const board=await webview('board');let manager;
 const result={physicalInputTest:false,online:process.argv[4]==='True',checks:[]};
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#settings')?.onclick==='function'"),'main ready');
  await board.click('#library');manager=await webview('library');
  await until(()=>manager.evaluate("typeof document.querySelector('#tool-ink')?.onclick==='function'"),'settings ready');
  await manager.evaluate("document.querySelector('#tool-ink').click()");
  await until(()=>manager.evaluate("!!document.querySelector('[data-online-install=ink]')"),'catalog ready');
  const invoke=(cmd,args={})=>manager.evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
  const initial=await invoke('tools_read');assert.equal(initial.online.available,true);assert.equal(initial.tools.ink.installedVersion,null);
  assert.equal(initial.online.entries.find(p=>p.id==='ink').version,'1.0.6');
  await assert.rejects(()=>board.evaluate("window.__TAURI__.core.invoke('tools_refresh_catalog')"),/仅资产库工具详情/);
  await manager.screenshot('online-tools-light');
  await invoke('save_config',{section:'theme',value:'dark'});await pause(250);await manager.screenshot('online-tools-dark');
  result.checks.push('actual default Windows WebView reads signed catalog and rejects main-window administration');
  if(result.online){
   await invoke('tools_refresh_catalog');
   fs.writeFileSync(path.join(root,'tool-catalog.json'),'isolated damaged cache');
   assert.equal((await invoke('tools_read')).online.available,false);
   await invoke('tools_refresh_catalog');assert.equal((await invoke('tools_read')).online.available,true);
   assert(fs.readdirSync(root).some(n=>n.startsWith('tool-catalog-corrupt-')));
   result.checks.push('real public refresh repairs isolated corrupt cache and preserves failed bytes');
   const baseline=path.resolve(__dirname,'../evidence/auto-update/online-native-baseline');
   const oldFile=fs.readdirSync(baseline).find(n=>n.startsWith('ink-1.0.5-')&&n.endsWith('.qgtool'));
   const old=await invoke('tools_install_package',{bytes:Array.from(fs.readFileSync(path.join(baseline,oldFile))),expectedRevision:0});
   await invoke('tools_set_enabled',{id:'ink',enabled:true,expectedRevision:old.revision,clearRevision:null});
   await manager.evaluate("document.querySelector('.editor-close').click()");await manager.evaluate("document.querySelector('#tool-ink').click()");
   await until(()=>manager.evaluate("document.querySelector('[data-online-install=ink]')?.disabled===true"),'enabled update blocked');
   await manager.click('#tool-toggle-ink');
   await until(async()=>!(await invoke('tools_read')).tools.ink.enabled,'old ink saved and disabled');
   for(const id of ['ink','notes']){
    await manager.evaluate("document.querySelector('#tool-"+id+"').click()");
    await manager.click(`[data-online-install=${id}]`);
    const deadline=Date.now()+100000;
    let state;
    do{await pause(250);state=await invoke('tools_read');if(state.tools[id].installedVersion===initial.online.entries.find(p=>p.id===id).version&&state.online.progress.phase==='ready')break;if(state.online.progress.phase==='error')throw Error(state.online.progress.error);}while(Date.now()<deadline);
    if(id==='ink'){
     await until(()=>manager.evaluate("!document.querySelector('[data-online-install=ink]')"),'updated ink UI');
     assert.equal(state.tools.ink.enabled,false,'update preserves disabled state');await manager.click('#tool-toggle-ink');
    }
    await until(async()=>(await invoke('tools_read')).tools[id].enabled,id+' enabled');state=await invoke('tools_read');
    assert.equal(state.tools[id].enabled,true,id+' downloaded and enabled');
    assert.equal(state.tools[id].installedVersion,initial.online.entries.find(p=>p.id===id).version);
    await assert.rejects(()=>invoke('tools_download_install',{id,sha256:initial.online.entries.find(p=>p.id===id).sha256,expectedRevision:0}),/改变/);
   }
   result.checks.push('real public catalog; ink 1.0.5 stop/update to 1.0.6/re-enable and fresh notes install; stale submissions rejected');
   await manager.evaluate("document.querySelector('.editor-close').click()");await manager.evaluate("document.querySelector('#tool-ink').click()");
   await until(()=>manager.evaluate("document.body.textContent.includes('1.0.6 · 已启用')"),'return reconciles installed version');
   await manager.screenshot('online-tools-installed');
   const cfg=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
   assert.equal(cfg.toolRegistry.tools.ink.enabled,true);
   assert(fs.existsSync(path.join(root,'tool-packages','ink',cfg.toolRegistry.tools.ink.installedSha256,'authorization.json')));
  }
  result.status='passed';
 }catch(error){result.status='failed';result.error=String(error.stack||error);if(manager)await manager.screenshot('online-tools-failed').catch(()=>{});throw error;}
 finally{fs.writeFileSync(path.join(root,'online-tools-acceptance.json'),JSON.stringify(result,null,2));manager?.close();board.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
