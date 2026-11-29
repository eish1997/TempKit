'use strict';
const assert = require('node:assert/strict');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = Number(process.argv[2]);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535);

async function connect(page) {
  const url = new URL(page.webSocketDebuggerUrl);
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port);
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (pending.has(msg.id)) pending.get(msg.id)(msg);
  };
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => { pending.delete(key); reject(Error('Timed out: ' + method)); }, 6000);
      pending.set(key, msg => {
        clearTimeout(timer); pending.delete(key);
        if (msg.error) reject(Error(msg.error.message)); else resolve(msg.result);
      });
      socket.send(JSON.stringify({id:key, method, params}));
    });
  }
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
    assert(!r.exceptionDetails, r.exceptionDetails?.text);
    return r.result.value;
  }
  const snapshot = () => evaluate("window.__TAURI__.core.invoke('ink_snapshot')");
  async function drag(button, buttons, x, y, dx, dy) {
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,buttons,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+dx,y:y+dy,button,buttons});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+dx,y:y+dy,button,buttons:0,clickCount:1});
  }
  return {evaluate,snapshot,drag,close:()=>socket.close()};
}

async function until(fn, label) {
  for(let i=0;i<40;i++) {const v=await fn(); if(v)return v; await pause(100);}
  throw Error(label);
}

async function main(){
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const targets=pages.filter(p=>p.type==='page' && /^http:\/\/qgtool\.localhost\/ink-[^/]+\/ink\.html\?/.test(p.url));
  assert.equal(targets.length,2,'Expected two native ink renderers');
  const views=[];
  const results=[];
  try {
    for(const page of targets)views.push(await connect(page));
    for(const [index,v] of views.entries()){
      const s=await v.snapshot();
      assert(s.session.active && !s.session.objects.length);
      const geometry=await v.evaluate('({css:[ink.clientWidth,ink.clientHeight],bitmap:[ink.width,ink.height],ratio:devicePixelRatio})');
      assert.equal(s.screen.scale,geometry.ratio);
      assert.deepEqual(geometry.bitmap,[s.screen.width,s.screen.height]);
      assert.deepEqual(geometry.css.map(n=>Math.round(n*geometry.ratio)),geometry.bitmap);
      const x=geometry.css[0]-92, y=geometry.css[1]-75;
      const alpha=(a,b)=>v.evaluate(`document.querySelector('#ink').getContext('2d').getImageData(Math.round(${a}*devicePixelRatio),Math.round(${b}*devicePixelRatio),1,1).data[3]`);
      const pointMatches=(obj,dx,dy)=>obj?.item.monitor===s.screen.key && obj.item.content.points.some(p=>Math.abs(p.x-x-s.screen.offset_x-dx)<1 && Math.abs(p.y-y-s.screen.offset_y-dy)<1);
      await v.drag('left',1,x,y,32,0);
      await until(async()=>pointMatches((await v.snapshot()).session.objects[0],0,0) && await alpha(x+16,y),'Stroke position or painted pixel mismatch');
      assert.equal((await views[1-index].snapshot()).session.objects.length,0,'Stroke leaked to other display');
      await v.drag('middle',4,x+14,y,8,20);
      await until(async()=>pointMatches((await v.snapshot()).session.objects[0],8,20) && await alpha(x+24,y+20) && !(await alpha(x+16,y)),'Middle-button move or redraw mismatch');
      await v.drag('right',2,x+18,y+20,10,0);
      await until(async()=>!(await v.snapshot()).session.objects.length && !(await alpha(x+24,y+20)),'Erase did not clear scene and pixel');
      results.push({monitor:s.screen.key,screen:s.screen,...geometry,testPoint:[x,y],drawMoveErase:true});
    }
    assert.equal(new Set(results.map(r=>r.ratio)).size,2,'Expected mixed DPI');
    console.log(JSON.stringify({physicalInput:false,windows:results}));
  } finally {for(const v of views)v.close();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
