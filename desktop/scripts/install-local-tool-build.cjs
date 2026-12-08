'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),port=Number(process.argv[3]),packagePath=path.resolve(process.argv[4]);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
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
 const bytes=fs.readFileSync(packagePath),meta=JSON.parse(bytes),sha=require('node:crypto').createHash('sha256').update(bytes).digest('hex'),expected=process.argv[5];
 assert(/^[a-f0-9]{64}$/.test(expected||''),'Expected installed SHA required');
 const catalog=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../src-tauri/official-tools.json'),'utf8'));
 assert(['ink','notes'].includes(meta.id)&&catalog.some(c=>c.id===meta.id&&c.version===meta.version&&c.sha256===sha),'Candidate must be pinned by this host');
 const board=await webview('board');let manager;
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#files')?.onchange==='function'"),'main ready');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();if(!targets.some(t=>{const u=new URL(t.url);return t.type==='page'&&u.hostname==='tauri.localhost'&&u.pathname==='/manager.html';}))await board.evaluate("document.querySelector('#settings').click()");manager=await webview('manager');await until(()=>manager.evaluate("typeof document.querySelector('#settings-updates')?.onclick==='function'"),'manager ready');
  const invoke=(command,args={})=>manager.evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
  const record=async()=>(await invoke('tools_read')).tools[meta.id];
  const before=await record(),beforeTools=(await invoke('tools_read')).tools;
  assert.equal(before.installedVersion,meta.version,'Local replacement must keep version');assert.equal(before.installedSha256,expected,'Current build changed');
  if(expected!==sha){
   if(before.enabled)await invoke('tools_set_enabled',{id:meta.id,enabled:false,expectedRevision:before.revision,clearRevision:null});
   try{const now=await record();await invoke('tools_replace_local_build',{bytes:Array.from(bytes),expectedRevision:now.revision,expectedSha256:expected});}
   catch(error){const now=await record();if(now.installedSha256!==sha||now.installedVersion!==meta.version){if(before.enabled&&!now.enabled&&now.installedSha256===expected)await invoke('tools_set_enabled',{id:meta.id,enabled:true,expectedRevision:now.revision,clearRevision:null});throw error;}}
  }
  let after=await record();assert.equal(after.installedSha256,sha);
  if(before.enabled&&!after.enabled){await invoke('tools_set_enabled',{id:meta.id,enabled:true,expectedRevision:after.revision,clearRevision:null});after=await record();}
  const afterTools=(await invoke('tools_read')).tools;for(const id of Object.keys(beforeTools))if(id!==meta.id)assert.deepEqual(afterTools[id],beforeTools[id]);
  assert.equal(after.installedVersion,before.installedVersion);for(const field of ['enabled','entryVisible','order'])assert.equal(after[field],before[field]);
  const report=path.join(root,`local-build-${meta.id}-${Date.now()}.json`);fs.writeFileSync(report,JSON.stringify({sha256:sha,before,after,otherToolsUntouched:true},null,2),{flag:'wx'});
 }finally{manager?.close();board.close();}
})().catch(error=>{console.error(String(error));process.exitCode=1});
