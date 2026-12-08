'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),port=Number(process.argv[3]);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
assert.equal(path.dirname(root),path.resolve(__dirname,'../evidence/tool-plugins/arke'));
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
    const clip=page==='board'?await evaluate("(()=>{const r=document.querySelector('#dock').getBoundingClientRect();return {x:Math.max(0,r.x-12),y:Math.max(0,r.y-12),width:r.width+24,height:r.height+24,scale:1};})()"):undefined;
    const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false,...(clip?{clip}:{})});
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

(async()=>{
 const board=await webview('board');let manager;
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#settings')?.onclick==='function'"),'board ready');
  await board.evaluate("document.querySelector('#library').click()");manager=await webview('library');
  await until(()=>manager.evaluate("typeof document.querySelector('#tool-arke')?.onclick==='function'"),'settings ready');
  await manager.evaluate("document.querySelector('#tool-arke').click()");
  await until(()=>manager.evaluate("!!document.querySelector('#tool-add-arke')"),'tool page ready');
  await manager.screenshot('tools-before');
  // Exercise the actual settings action and Rust downloader, not a fake service.
  const initial=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
  if(!initial.tools.arke.enabled)await manager.click('#tool-add-arke');
  let ready=false,observedProgress=false;
  for(let i=0;i<1200;i++){
   const state=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
   if(state.tools.arke.enabled){ready=true;break;}
   const p=state.externalProgress.arke;
   if(p.phase==='error')throw Error(p.error);
   if(p.phase==='downloading'&&!observedProgress){await manager.screenshot('tools-downloading');observedProgress=true;}
   await pause(500);
  }
  assert(ready,'Arke download did not finish');
  await until(()=>manager.evaluate("document.querySelector('#tool-add-arke')?.textContent==='打开'"),'ready UI');
  await manager.screenshot('tools-ready');
  const exe=path.join(root,'external-tools/arke/arke.exe');
  const hash=require('node:crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  assert.equal(hash,'45c3c691097b19d10ca8ad8a061ae51372ec66e45b00d6d0a9d6257923115497');
  for(const [id,file] of [['ink','ink-1.0.4-dded496a41c9.qgtool'],['notes','notes-1.0.4-8a31cd9a6b39.qgtool']]){
   const current=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
   if(!current.tools[id].installedVersion){
    const bytes=Array.from(fs.readFileSync(path.resolve(__dirname,'../dist/tool-plugins/f60acca653ac',file)));
    await manager.evaluate(`window.__TAURI__.core.invoke('tools_install_package',{bytes:${JSON.stringify(bytes)},expectedRevision:${current.tools[id].revision}})`);
   }
   const next=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
   if(!next.tools[id].enabled)await manager.evaluate(`window.__TAURI__.core.invoke('tools_set_enabled',{id:${JSON.stringify(id)},expectedRevision:${next.tools[id].revision},enabled:true,clearRevision:null})`);
  }
  await until(()=>board.evaluate("!document.querySelector('#ink-entry').hidden&&!document.querySelector('#notes-entry').hidden"),'native entries');
  const before=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
  const order=['arke','notes','ink'];
  await manager.evaluate(`window.__TAURI__.core.invoke('tools_order',{order:${JSON.stringify(order)},revisions:${JSON.stringify(order.map(id=>before.tools[id].revision))}})`);
  await until(()=>board.evaluate("document.querySelector('#arke-entry').style.getPropertyValue('--tool-position')==='0'"),'panel order');
  const fresh=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
  const reset=['notes','ink','arke'];
  await manager.evaluate(`window.__TAURI__.core.invoke('tools_order',{order:${JSON.stringify(reset)},revisions:${JSON.stringify(reset.map(id=>fresh.tools[id].revision))}})`);
  await board.evaluate("document.querySelector('#notch').click();if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click()");
  await until(()=>board.evaluate("!document.querySelector('#dock').hidden&&!document.querySelector('#dock').classList.contains('morphing')"),'expanded panel');
  if(process.env.QUICKGEN_ENTRY_PREVIEW==='1'){
   const css=fs.readFileSync(path.resolve(__dirname,'../ui/board.css'),'utf8');
   const svg=fs.readFileSync(path.resolve(__dirname,'../ui/arke-icon.svg')).toString('base64');
   await board.evaluate(`(()=>{const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);document.querySelector('#arke-entry img').src=${JSON.stringify('data:image/svg+xml;base64,') }+${JSON.stringify(svg)};})()`);
  }
  await board.screenshot('panel-entry');
  for(const width of [120,280]){
   await board.evaluate(`document.querySelector('#dock').style.setProperty('width','${width}px','important')`);await pause(400);
   for(const id of ['notes','ink','arke']){
    const hit=await board.evaluate(`(()=>{const el=document.querySelector('#${id}-entry'),r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()`);
    assert(hit,id+' entry is obstructed at '+width+'px');
   }
   await board.screenshot('panel-'+width);
   if(process.argv[4]==='entry-polish'){
    for(const theme of ['dark','light']){
     await manager.evaluate(`window.__TAURI__.core.invoke('save_config',{section:'theme',value:${JSON.stringify(theme)}})`);
     await until(()=>board.evaluate(`document.body.classList.contains('light')===${theme==='light'}`),'theme '+theme);
     await pause(200);await board.screenshot('entry-'+theme+'-'+width);
    }
    const brand=await board.evaluate("(()=>{const img=document.querySelector('#arke-entry img');return {loaded:img?.complete&&img.naturalWidth>0,source:img?.getAttribute('src'),filter:img?getComputedStyle(img).filter:'',noteScale:getComputedStyle(document.querySelector('.note-stack-icon')).scale};})()");
    assert(brand.loaded);if(process.env.QUICKGEN_ENTRY_PREVIEW!=='1')assert.equal(brand.source,'arke-icon.svg');assert.equal(brand.filter,'none');assert.equal(brand.noteScale,'1.02');
   }

  }

  const layouts=[];
  for(const width of [120,160,280])for(const order of [['notes','ink','arke'],['notes','arke','ink'],['ink','notes','arke'],['ink','arke','notes'],['arke','notes','ink'],['arke','ink','notes']]){
   const state=await manager.evaluate("window.__TAURI__.core.invoke('tools_read')");
   await manager.evaluate(`window.__TAURI__.core.invoke('tools_order',{order:${JSON.stringify(order)},revisions:${JSON.stringify(order.map(id=>state.tools[id].revision))}})`);
   await until(()=>board.evaluate(`document.querySelector('#panel-bottom-tools').dataset.toolOrder===${JSON.stringify(order.join(','))}`),'permutation applied');
   await board.evaluate(`document.querySelector('#dock').style.setProperty('width','${width}px','important')`);await pause(300);
   const bounds=await board.evaluate(`(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}};const papers=[...document.querySelectorAll('.note-stack-icon i')].map(rect);return {notes:{left:Math.min(...papers.map(r=>r.left)),right:Math.max(...papers.map(r=>r.right)),top:Math.min(...papers.map(r=>r.top)),bottom:Math.max(...papers.map(r=>r.bottom))},arke:rect(document.querySelector('#arke-entry img')),ink:rect(document.querySelector('#ink-entry'))}})()`);
   layouts.push({width,order,bounds});
   fs.writeFileSync(path.join(root,'layout-results.json'),JSON.stringify(layouts,null,2));
   for(let i=0;i<order.length;i++)for(let j=i+1;j<order.length;j++){
    const a=bounds[order[i]],b=bounds[order[j]];
    assert(!(Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)),`Artwork overlap: ${order} at ${width}px`);
   }
   for(const id of ['notes-entry','ink-entry','arke-entry','settings'])await board.point('#'+id);
   await board.screenshot('order-'+width+'-'+order.join('-'));
  }
  await board.evaluate("document.querySelector('#arke-entry').click()");await pause(3000);
  const error=await board.evaluate("document.body.innerText.includes('Arke 启动失败')");assert.equal(error,false);
  fs.writeFileSync(path.join(root,'ui-result.json'),JSON.stringify({previewSourceInjected:process.env.QUICKGEN_ENTRY_PREVIEW==='1',downloadedOfficial:!initial.tools.arke.enabled,sha256:hash,observedProgress,installedBytes:fs.statSync(exe).size,threeToolOrder:true,layoutCases:layouts.length,launchRequested:true,physicalInputTest:false},null,2));
 }finally{manager?.close();board.close();}
})().catch(error=>{fs.writeFileSync(path.join(root,'ui-failure.txt'),String(error.stack));console.error(error);process.exitCode=1;});
