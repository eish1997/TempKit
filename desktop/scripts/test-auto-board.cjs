'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
const {setTimeout:delay}=require('node:timers/promises');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'tempkit-discovery-'));
const bin=path.resolve(process.argv[2]);
async function board(label){
 const root=path.join(base,label);fs.mkdirSync(root);
 const web=path.join(root,'webview');
 const child=spawn(path.join(bin,'quickgen-desktop.exe'),['--isolated-data',root],{windowsHide:true,env:{...process.env,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0'},stdio:'ignore'});
 let target;
 for(let i=0;i<100&&!target;i++){
  await delay(150);
  try{
   const port=fs.readFileSync(path.join(web,'EBWebView','DevToolsActivePort'),'utf8').split(/\r?\n/)[0];
   target=(await (await fetch('http://127.0.0.1:'+Number(port)+'/json/list')).json()).find(t=>new URL(t.url).hostname==='tauri.localhost'&&t.url.endsWith('/board.html'));
  }catch{}
 }
 assert(target,'isolated board readiness '+root);
 const ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');let id=0;
 async function rpc(method,params){const n=++id;ws.send(JSON.stringify({id:n,method,params}));for(;;){const [evt]=await once(ws,'message');const r=JSON.parse(evt.data);if(r.id===n){assert(!r.error,JSON.stringify(r.error));return r.result}}}
 async function evaluate(expression){const r=await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert(!r.exceptionDetails,JSON.stringify(r.exceptionDetails));return r.result.value}
 for(let i=0;i<80&&!await evaluate("typeof document.querySelector('#files')?.onchange==='function'");i++)await delay(100);
 for(let i=0;i<80;i++){if(await evaluate("window.__TAURI__.core.invoke('storage_status').then(s=>!!s.scene).catch(()=>false)"))break;await delay(100)}
 return {child,evaluate,rpc,close:async()=>{await evaluate("window.__TAURI__.core.invoke('board_quit')");ws.close();}};
}
function adapter(){
 const child=spawn(path.join(bin,'tempkit-mcp.exe'),[],{windowsHide:true,stdio:['pipe','pipe','inherit']});
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();let seq=0;
 async function req(method,params){child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');const r=JSON.parse((await lines.next()).value);assert(!r.error);return r.result}
 return {init:()=>req('initialize',{}),call:(name,args)=>req('tools/call',{name,arguments:args}),close:()=>child.stdin.end()};
}
(async()=>{
 const boards=[],client=adapter();
 try{
  await client.init();const a=await board('first');boards.push(a);
  async function select(b,name){
   const encoded=await b.evaluate("(()=>{const c=document.createElement('canvas');c.width=c.height=8;return c.toDataURL().split(',')[1]})()");
   const file=path.join(base,name);fs.writeFileSync(file,Buffer.from(encoded,'base64'));
   const doc=await b.rpc('DOM.getDocument',{});const field=await b.rpc('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#files'});
   await b.rpc('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[file]});
   for(let i=0;i<80;i++){if(await b.evaluate("(()=>{const t=[...document.querySelectorAll('.outline-thumb')].find(t=>t.getAttribute('aria-label')==="+JSON.stringify('大纲：'+name)+");if(t)t.click();return !!t})()"))return;await delay(100)}throw Error('image import '+await b.evaluate('document.body.innerText.slice(-800)'));
  }
  await select(a,'first.png');
  let result=await client.call('board_selection',{});assert(!result.isError,JSON.stringify(result.content[0]));assert.equal(JSON.parse(result.content[0].text).name,'first.png');
  const b=await board('second');boards.push(b);
  result=await client.call('board_selection',{});assert.equal(JSON.parse(result.content[0].text).name,'first.png');
  await select(b,'second.png');result=await client.call('board_selection',{});assert.equal(result.content.filter(x=>x.type==='image').length,2);
  const id=await b.evaluate("window.__TAURI__.core.invoke('codex_board_id')");
  await select(b,'third.png');
  result=await client.call('board_selection',{board:id});assert(result.isError);
  result=await client.call('board_selection',{});assert.equal(result.content.filter(x=>x.type==='image').length,2);
  result=await client.call('board_selection',{board:id});const meta=JSON.parse(result.content[0].text);assert.equal(meta.name,'third.png');
  result=await client.call('board_selection',{board:id,item:meta.sceneItemId,resource:meta.resourceId});assert.equal(JSON.parse(result.content[0].text).name,'third.png');
  assert((await client.call('board_selection',{board:id,item:meta.sceneItemId,resource:'wrong'})).isError);
  const other=adapter();
  try{await other.init();await other.call('board_selection',{board:id});assert((await other.call('read_board_image',{reference:meta.reference})).isError)}finally{other.close()}
  assert.deepEqual(await b.evaluate("window.__TAURI__.core.invoke('task_snapshot')"),[]);
  console.log('Verified single board, single selected board among two, two previews, explicit board and stale handoff.');
 }finally{client.close();for(const b of boards.reverse())await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
