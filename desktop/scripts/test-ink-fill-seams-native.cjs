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
 const board=await webview('board');let manager,ink;const report={physicalInputTest:false,cases:[]};
 try{
  await until(()=>board.evaluate("typeof document.querySelector('#settings')?.onclick==='function'"),'main ready');await board.evaluate("document.querySelector('#settings').click()");manager=await webview('manager');await until(()=>manager.evaluate("typeof document.querySelector('#settings-updates')?.onclick==='function'"),'manager');
  const invoke=(cmd,args={})=>manager.evaluate(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)},${JSON.stringify(args)})`);
  const dir=path.resolve(__dirname,'../dist/ink-fill-seams/packages'),file=fs.readdirSync(dir).find(n=>n.startsWith('ink-')&&n.endsWith('.qgtool'));
  await invoke('tools_install_package',{bytes:Array.from(fs.readFileSync(path.join(dir,file))),expectedRevision:0});let tools=await invoke('tools_read');await invoke('tools_set_enabled',{id:'ink',enabled:true,expectedRevision:tools.tools.ink.revision,clearRevision:null});tools=await invoke('tools_read');await board.evaluate(`window.__TAURI__.core.invoke('ink_set_active',{enabled:true,toolGeneration:${tools.runtime.ink.generation}})`);ink=await webview('ink');await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function'"),'ink ready');
  await ink.evaluate("window.seamErrors=[];window.addEventListener('error',e=>seamErrors.push(String(e.error||e.message)));");
  if(process.env.TEMPKIT_FILL_DIAGNOSTIC==='1'){report.diagnosticSourceInjection=true;for(const name of ['ink-regions.js','ink-fill.js'])await ink.evaluate(fs.readFileSync(path.resolve(__dirname,'../plugins/ink',name),'utf8'));}
  const polygon=[{x:100.3,y:100.7},{x:500.4,y:70.2},{x:550.6,y:550.1},{x:120.2,y:590.8}];
  await ink.evaluate(`window.seamPolygon=${JSON.stringify(polygon)};window.seamSeq=0;window.seamApply=async mutation=>{const s=await window.__TAURI__.core.invoke('ink_snapshot');return window.__TAURI__.core.invoke('ink_mutate',{stream:'seam-fixture',sequence:++window.seamSeq,epoch:s.session.epoch,revision:s.session.revision,mutation});}`);
  for(const width of [1,3,9]){
   await ink.evaluate(`(async()=>{let s=await window.__TAURI__.core.invoke('ink_snapshot');if(s.session.objects.length)await seamApply({op:'erase',ids:s.session.objects.map(e=>e.item.id)});await seamApply({op:'viewport',monitor:s.screen.key,expected:s.session.viewport,viewport:{x:0,y:0,scale:1}});for(const [i,points] of [[...seamPolygon,seamPolygon[0]],[seamPolygon[0],seamPolygon[2]],[seamPolygon[1],seamPolygon[3]]].entries())await seamApply({op:'add',object:{id:'edge-${width}-'+i,monitor:s.screen.key,content:{type:'stroke',points,style:{color:'#e887b4',width:${width}}}}});})()`);
   await until(()=>ink.evaluate("(()=>{const a=document.querySelector('#ink').getContext('2d').getImageData(98*devicePixelRatio,98*devicePixelRatio,8*devicePixelRatio,8*devicePixelRatio).data;return a.some((v,i)=>i%4===3&&v>0)})()"),'host fixture rendered');
   for(const [x,y] of [[300,150],[450,300],[330,480],[180,310]]){await ink.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1,modifiers:2});await ink.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1,modifiers:2});await pause(100);}
   assert.equal(await ink.evaluate("(async()=>{const s=await window.__TAURI__.core.invoke('ink_snapshot');return s.session.objects.filter(e=>e.item.content.type==='fill').length})()"),4,'all four regions filled');
   for(const scale of [.7,1,1.6]){
    await ink.evaluate(`(async()=>{const s=await window.__TAURI__.core.invoke('ink_snapshot');await seamApply({op:'viewport',monitor:s.screen.key,expected:s.session.viewport,viewport:{x:13.35,y:7.65,scale:${scale}}});})()`);await pause(120);
    const pixels=await ink.evaluate(`(()=>{const c=document.querySelector('#ink'),ctx=c.getContext('2d'),rgba=ctx.getImageData(0,0,c.width,c.height).data,dpr=devicePixelRatio,poly=seamPolygon;let gaps=0,total=0,minAlpha=255;const samples=[];for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){const p={x:((x+.5)/dpr-13.35)/${scale},y:((y+.5)/dpr-7.65)/${scale}};let inside=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++)if((poly[i].y>p.y)!==(poly[j].y>p.y)&&p.x<(poly[j].x-poly[i].x)*(p.y-poly[i].y)/(poly[j].y-poly[i].y)+poly[i].x)inside=!inside;if(!inside||poly.some((a,i)=>quickgenInkGeometry.distance(p,a,poly[(i+1)%poly.length])<3/${scale}))continue;total++;const alpha=rgba[(y*c.width+x)*4+3];minAlpha=Math.min(minAlpha,alpha);if(alpha<250){gaps++;if(samples.length<10)samples.push({x,y,alpha});}}return{gaps,total,minAlpha,samples,dpr};})()`);
    report.cases.push({width,scale,...pixels});await ink.screenshot('width-'+width+'-scale-'+scale);
   }
  }
  fs.writeFileSync(path.join(root,'fill-seams-result.json'),JSON.stringify(report,null,2));assert(report.cases.every(c=>c.gaps===0),'Interior fill must be opaque across diagonal joins: '+JSON.stringify(report.cases.map(c=>({width:c.width,scale:c.scale,gaps:c.gaps,minAlpha:c.minAlpha}))));report.status='passed';
 }catch(e){if(ink){report.debug=await ink.evaluate("(async()=>{const s=await window.__TAURI__.core.invoke('ink_snapshot');return {active:s.session.active,revision:s.session.revision,objects:s.session.objects.length,errors:window.seamErrors,body:document.body.className}})()").catch(String);report.uiError=await ink.evaluate("document.querySelector('#ink-error')?.textContent+' / '+document.querySelector('#ink-hint')?.textContent").catch(String);await ink.screenshot('failure').catch(()=>{});}report.status='failed';report.error=String(e.stack||e);throw e;}finally{fs.writeFileSync(path.join(root,'fill-seams-result.json'),JSON.stringify(report,null,2));ink?.close();manager?.close();board.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
