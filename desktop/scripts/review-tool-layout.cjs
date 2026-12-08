'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2]);
const port = Number(process.argv[3]);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
assert.equal(path.dirname(root), path.resolve(__dirname, '../evidence/tool-plugins/p6-recovery'));
assert.equal(fs.readFileSync(path.join(root, 'quickgen-isolated-v1'), 'ascii'), 'QuickGen isolated test data v1');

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
    const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    fs.writeFileSync(path.join(root,name+'.png'),Buffer.from(shot.data,'base64'));
  }
  async function chooseFile(filename) {
    const document=await send('DOM.getDocument',{}), field=await send('DOM.querySelector',{nodeId:document.root.nodeId,selector:'input[type=file]'});
    assert(field.nodeId,'Tool package picker is missing');
    await send('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[filename]});
  }
  return {evaluate, point, mouse, click, screenshot, chooseFile, counters:()=>send("Memory.getDOMCounters",{}), collect:()=>send("HeapProfiler.collectGarbage",{}), close:()=>socket.close()};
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
async function verifyCycles(board,manager){
  const phases=[];await board.collect();const retainedBefore=await board.counters();
  const processId=Number(JSON.parse(fs.readFileSync(root+'.identity.json','utf8').replace(/^\uFEFF/,'' )).pid);
  assert(Number.isSafeInteger(processId)&&processId>0);
  async function windows(){
    const list=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    const paths=list.filter(t=>t.type==='page').map(t=>new URL(t.url)).filter(u=>u.hostname==='qgtool.localhost').map(u=>u.pathname);
    return {notes:paths.filter(p=>p.endsWith('/note.html')).length,ink:paths.filter(p=>p.endsWith('/ink.html')).length};
  }
  async function toggle(id,enabled){
    await manager.evaluate("document.querySelector('#tool-"+id+"').click()");
    const text=enabled?'启用':'停用';
    await until(()=>manager.evaluate("document.querySelector('#tool-toggle-"+id+":not(:disabled)')?.textContent==="+JSON.stringify(text)),id+' action');
    await manager.evaluate("document.querySelector('#tool-toggle-"+id+"').click()");
    try{await until(()=>board.evaluate("window.__TAURI__.core.invoke('tools_read').then(s=>s.tools."+id+".enabled==="+enabled+")"),id+' host');}
    catch(error){
      const details={id,enabled,cycle:phases.length+1,state:await board.evaluate("window.__TAURI__.core.invoke('tools_read')"),message:await manager.evaluate("document.querySelector('#error')?.textContent"),controls:await manager.evaluate("document.querySelector('[data-tool="+id+"]')?.textContent")};
      fs.appendFileSync(path.join(root,'cycle-errors.jsonl'),JSON.stringify(details)+'\n');
      throw error;
    }
    await until(()=>board.evaluate("document.querySelector('#"+id+"-entry').hidden!=="+enabled),id+' entry');
  }
  const memoryCommand=[
    '$rows=Get-CimInstance Win32_Process;',
    '$ids=[Collections.Generic.HashSet[int]]::new();$null=$ids.Add('+processId+');',
    'do{$change=$false;foreach($row in $rows){if($ids.Contains([int]$row.ParentProcessId) -and $ids.Add([int]$row.ProcessId)){$change=$true}}}while($change);',
    '($rows|Where-Object {$ids.Contains([int]$_.ProcessId)}|Measure-Object -Property PrivatePageCount -Sum).Sum'
  ].join('');
  const memory=()=>Number(require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-Command',memoryCommand],{windowsHide:true,encoding:'utf8'}).trim());
  for(let i=1;i<=20;i++){
    await board.evaluate("document.querySelector('#ink-entry').click()");
    await until(async()=>{const w=await windows();return w.ink===1 && w.notes===1;},'two active tool windows');
    await until(()=>board.evaluate("document.querySelector('#ink-entry').getAttribute('aria-pressed')==='true'"),'drawing acknowledged');
    await toggle('ink',false);await toggle('notes',false);
    const owned=await until(async()=>{const w=await windows();return w.ink===0 && w.notes===0 && w;},'destroyed tool windows');
    const frames=await board.evaluate("document.querySelectorAll('#ink-tools iframe,#notes-overview iframe').length");
    assert.equal(frames,0);
    const row={cycle:i,owned,frames,dom:await board.counters(),privateBytes:memory()};
    assert(row.privateBytes>0);phases.push(row);
    fs.appendFileSync(path.join(root,'tool-disposal-cycles.jsonl'),JSON.stringify(row)+'\n');
    await toggle('notes',true);await toggle('ink',true);
    await until(async()=>{const w=await windows();return w.notes===1;},'resident restored');
  }
  const beforeCollection=await board.counters();await board.collect();const retainedAfter=await board.counters();
  fs.writeFileSync(path.join(root,'tool-disposal-retention.json'),JSON.stringify({retainedBefore,beforeCollection,retainedAfter}));
  if(!await board.evaluate("!!document.querySelector('#ink-tools iframe')"))return phases.length;
  // Diagnostic attribution only. Retain both native tool windows and remove the toolbar frame
  // in this disposable copy, then use the normal disable/enable path to restore its UI.
  await board.evaluate("document.querySelector('#ink-entry').click()");
  await until(async()=>{const w=await windows();return w.ink===1 && w.notes===1;},'attribution windows');
  const groups={};
  for(const phase of ['withFrame','withoutFrame']){
    if(phase==='withoutFrame'){
      await board.evaluate("document.querySelector('#ink-tools iframe').remove()");
    }
    groups[phase]=[];
    for(let i=0;i<5;i++){await pause(1800);groups[phase].push(memory());}
    const live=await windows();assert.equal(live.notes,1);assert.equal(live.ink,1);
  }
  fs.writeFileSync(path.join(root,'renderer-attribution.json'),JSON.stringify(groups,null,2));
  await toggle('ink',false);await toggle('ink',true);
  return phases.length;
}
(async()=>{
  const board=await webview('board');let manager;
  try{
    if(process.argv[4]){
      const filename=path.resolve(process.argv[4]);
      assert.equal(path.dirname(filename),path.resolve(__dirname,'../evidence/tool-plugins/p5-packages/declarative-controls-v3'));
      const read=()=>board.evaluate("window.__TAURI__.core.invoke('tools_read')");
      const previous=await until(async()=>{const s=await read();return s.runtime.ink.error && s;},'old package unavailable');
      assert.equal(previous.tools.ink.installedVersion,'1.0.3');assert.equal(previous.tools.ink.enabled,true);
      await board.evaluate("document.querySelector('#library').click()");manager=await webview('library');
      await until(()=>manager.evaluate("!!document.querySelector('#tool-ink')"),'settings home');
      await manager.evaluate("document.querySelector('#tool-ink').click()");
      await until(()=>manager.evaluate("!!document.querySelector('#tool-toggle-ink')"),'installed old version');
      await manager.evaluate("document.querySelector('#tool-toggle-ink').click()");
      await until(async()=>!(await read()).tools.ink.enabled,'old version disabled');
      await manager.chooseFile(filename);
      const installed=await until(async()=>{const s=await read();return s.tools.ink.installedVersion==='1.0.4'&&s;},'updated from file');
      assert.equal(installed.tools.ink.enabled,false);
      await until(()=>manager.evaluate("document.querySelector('#tool-toggle-ink')?.textContent==='启用'"),'new package ready');
      await manager.evaluate("document.querySelector('#tool-toggle-ink').click()");
      const active=await until(async()=>{const s=await read();return s.runtime.ink.generation && s;},'new version enabled');
      assert.equal(active.tools.ink.entryVisible,previous.tools.ink.entryVisible);assert.equal(active.tools.ink.order,previous.tools.ink.order);
      assert.deepEqual(active.tools.notes,previous.tools.notes);
      await until(()=>board.evaluate("document.querySelectorAll('#ink-tools button').length===13"),'new palette');
      fs.writeFileSync(path.join(root,'package-upgrade.json'),JSON.stringify({old:previous.tools.ink,next:active.tools.ink,notesRegistryPreserved:true,oldRuntimeError:previous.runtime.ink.error},null,2));
      return;
    }
    await until(()=>board.evaluate("!!document.querySelector('#dock[data-edge=left]') && !document.querySelector('#ink-entry').hidden && !document.querySelector('#notes-entry').hidden"),'restored tools');
    await board.evaluate("document.querySelector('#notch').click()");
    await until(()=>board.evaluate("!document.querySelector('#dock').hidden && !document.querySelector('#dock').classList.contains('morphing')"),'expanded panel');
    const panel=await board.evaluate("({width:document.querySelector('#dock').getBoundingClientRect().width,edge:document.querySelector('#dock').dataset.edge})");
    assert.equal(panel.width,120);assert.equal(panel.edge,'left');
    const state=()=>board.evaluate("window.__TAURI__.core.invoke('tools_read').then(s=>Object.keys(s.tools).sort((a,b)=>s.tools[a].order-s.tools[b].order).join(','))");
    await board.evaluate(`window.__toolUiTrace=[];for(const type of ['pointerdown','pointermove','pointerup','gotpointercapture','lostpointercapture','click'])document.addEventListener(type,e=>{if(window.__toolUiTrace.length<80)window.__toolUiTrace.push({type,x:e.clientX,y:e.clientY,id:e.target.closest?.('button')?.id||e.target.id,buttons:e.buttons,hit:document.elementFromPoint(e.clientX,e.clientY)?.closest('button')?.id});},true)`);
    const before=await state(),start=await board.point('#notes-entry'),finish=await board.point('#ink-entry');
    await board.mouse('mouseMoved',start,0);await board.mouse('mousePressed',start,1);
    for(let i=1;i<=8;i++){await board.mouse('mouseMoved',{x:start.x+(finish.x-start.x)*i/8,y:start.y+(finish.y-start.y)*i/8},1);await pause(15);}
    await board.mouse('mouseReleased',finish,0);
    let after=null;
    try{after=await until(async()=>{const current=await state();return current!==before && current;},'saved entry order');}
    catch(error){console.warn(String(error));}finally{
      const trace=await board.evaluate("({events:window.__toolUiTrace,theme:document.documentElement.dataset.theme,dpr:devicePixelRatio,message:document.querySelector('#notice').textContent,dock:document.querySelector('#dock').hidden})");
      fs.writeFileSync(path.join(root,'pointer-trace.json'),JSON.stringify({before,after,start,finish,...trace},null,2));
      await board.screenshot('after-pointer-drag');
    }
    const snapshots=[];
    for(const theme of ['light','dark']){
      await board.evaluate("window.__TAURI__.core.invoke('save_config',{section:'theme',value:"+JSON.stringify(theme)+"})");
      await until(()=>board.evaluate("document.documentElement.dataset.theme==="+JSON.stringify(theme)),theme);
      await board.evaluate("document.querySelector('#notch').click()");
      await board.point('#settings');await board.point('#ink-entry');await board.point('#notes-entry');
      await board.screenshot('narrow-left-'+theme);
      if(!manager){
        await board.evaluate("document.querySelector('#library').click()");manager=await webview('library');await until(()=>manager.evaluate("!!document.querySelector('#tool-ink')"),'settings home');await manager.evaluate("document.querySelector('#tool-ink').click()");
      }
      await until(()=>manager.evaluate("document.documentElement.dataset.theme==="+JSON.stringify(theme)),theme+' settings');
      const layout={rows:[]};
      for(const id of ['ink','notes']){
        await manager.evaluate("document.querySelector('#tool-"+id+"').click()");
        await until(()=>manager.evaluate("!!document.querySelector('[data-tool="+id+"]')"),'selected tool detail');
        const item=await manager.evaluate("(()=>{const r=document.querySelector('.library-editor [data-tool]');return {tool:r.dataset.tool,valid:[...r.querySelectorAll('button')].every(b=>{const q=b.getBoundingClientRect();return q.width>0&&q.left>=0&&q.right<=innerWidth+1;})}})()");
        assert(item.valid);layout.rows.push(item);
      }
      await manager.screenshot('settings-'+theme);snapshots.push({theme,layout});
    }
    const otherEdges=[];
    const viewport=await board.evaluate('({width:innerWidth,height:innerHeight})');
    let edgeFailure=null;try{if(after)for(const [edge,dest] of [['top',{x:viewport.width/2,y:2}],['right',{x:viewport.width-2,y:viewport.height/2}]]){
      await board.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
      const grip=await board.point('#notch');
      await board.mouse('mouseMoved',grip,0);await board.mouse('mousePressed',grip,1);
      for(let i=1;i<=5;i++){await board.mouse('mouseMoved',{x:grip.x+(dest.x-grip.x)*i/5,y:grip.y+(dest.y-grip.y)*i/5},1);await pause(20);}
      await board.mouse('mouseReleased',dest,0);
      await until(()=>board.evaluate("document.querySelector('#dock').dataset.edge==="+JSON.stringify(edge)),edge+' docking');
      await board.evaluate("document.querySelector('#notch').click()");
      await board.point('#settings');await board.point('#notes-entry');await board.point('#ink-entry');
      await board.screenshot('narrow-'+edge);
      otherEdges.push({edge,at:dest});
    }}catch(error){edgeFailure=String(error);console.warn(edgeFailure);}
    fs.writeFileSync(path.join(root,'tool-layout-review.json'),JSON.stringify({physicalInput:false,panel,before,after,start,finish,snapshots,otherEdges,edgeFailure},null,2));
    await verifyCycles(board,manager);
    assert.equal(edgeFailure,null);
    assert(after,'Pointer input did not persist order; see pointer-trace.json');
  }finally{manager?.close();board.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
