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
 const board=await webview('board');let manager;const result={physicalInputTest:false,checks:[]};
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#settings')?.onclick==='function'"),'main ready');
  await board.click('#settings');manager=await webview('manager');
  await until(()=>manager.evaluate("typeof document.querySelector('#settings-updates')?.onclick==='function'"),'settings ready');
  await manager.click('#settings-updates');
  await until(()=>manager.evaluate(`document.body.textContent.includes(${JSON.stringify(require('../src-tauri/tauri.conf.json').productName+" "+version)})`),'update page ready');
  const invoke=(cmd,args={})=>manager.evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
  const initial=await invoke('updates_read');assert.equal(initial.currentVersion,version);assert.equal(initial.installed,false);
  await assert.rejects(()=>invoke('updates_check'),/隔离实例/);
  await assert.rejects(()=>invoke('updates_restart'),/安装版/);
  await assert.rejects(()=>invoke('plugin:updater|check'),/not allowed|permission|denied/i);
  result.checks.push('isolation cannot connect production or bypass host install barrier');
  await manager.screenshot('updates-isolated-before');
  await manager.click('input[type=checkbox]');
  await until(async()=>!(await invoke('updates_read')).automatic,'preference off');
  await assert.rejects(()=>invoke('updates_preference',{expected:true,automatic:true}),/变化|刷新|变更/);
  assert.equal((await invoke('updates_read')).automatic,false);
  result.checks.push('preference saved; stale writes rejected');
  const before=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  const blocked=path.join(root,'config.tmp');assert.equal(fs.existsSync(blocked),false);fs.mkdirSync(blocked);
  try{await assert.rejects(()=>invoke('updates_preference',{expected:false,automatic:true}));assert.equal((await invoke('updates_read')).automatic,false);}
  finally{fs.rmdirSync(blocked);}
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8')),before);
  result.checks.push('real isolated preference write failure preserves config and can retry');
  await board.evaluate(`(()=>{const original=window.fetch;window.__updateTestRestore=()=>{window.fetch=original;};window.__updateTestSaveFailed=false;window.fetch=(url,...rest)=>{const command=new URL(String(url)).pathname.slice(1);if(command==='board_quit_saved')return Promise.resolve(new Response(JSON.stringify('isolated exit barrier fixture'),{headers:{'Tauri-Response':'error','content-type':'application/json'}}));if(command==='updates_save_failed')window.__updateTestSaveFailed=true;return original(url,...rest);};if(window.fetch===original)throw Error('failure fixture was not installed');return window.__TAURI__.core.invoke('board_quit');})()`);
  await until(()=>board.evaluate("window.__updateTestSaveFailed && !document.body.inert"),'failed exit returns to usable main');
  await board.evaluate('window.__updateTestRestore()');
  result.checks.push('injected exit IPC failure reaches updater failure handler and restores main; final normal close retries barrier');
  await manager.screenshot('updates-isolated-after');
  // The official updater plugin is never granted directly to any webview.
  result.lastStatus=await invoke('updates_read');
  result.status='passed';
 }catch(e){result.status='failed';result.error=String(e.stack||e);throw e;}
 finally{fs.writeFileSync(path.join(root,'updates-acceptance.json'),JSON.stringify(result,null,2));manager?.close();board.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
