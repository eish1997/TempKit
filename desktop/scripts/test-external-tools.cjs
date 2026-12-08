const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(){
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window;
 w.eval(fs.readFileSync(require.resolve('../ui/icons.js'),'utf8'));
  w.eval(fs.readFileSync(require.resolve('../ui/tool-settings.js'),'utf8'));
 const record={installedVersion:null,entryVisible:true,enabled:false,revision:0,order:2};
 let progress={phase:'idle'},active=true,readsFail=false,adds=0,resolveAdd,rejectAdd;
 const errors=[],cleanup=[];
 const ctx={root:w.document.querySelector('main'),active:()=>active,onDispose:fn=>cleanup.push(fn),fail:e=>errors.push(String(e)),clearError:()=>{},
  async invoke(command,args){
   if(command==='tools_read'){
    if(readsFail)throw Error('read failed');
    return {tools:{arke:{...record}},catalog:{arke:{kind:'external',panel:{label:'Arke 文件管理'}}},externalProgress:{arke:{...progress}}};
   }
   if(command==='tools_add_arke'){
    assert.equal(args.expectedRevision,record.revision);adds++;progress={phase:'downloading',bytes:1048576};
    return new Promise((resolve,reject)=>{resolveAdd=resolve;rejectAdd=reject;});
   }
   if(command==='tools_set_enabled'){record.enabled=args.enabled;record.revision++;return {...record};}
   if(command==='tools_launch_arke')return;
   throw Error(command);
  }};
 await w.quickgenToolSettings.page('arke').mount(ctx);
 return {dom,ctx,record,errors,get adds(){return adds;},failRead(){readsFail=true;},restoreRead(){readsFail=false;},
  async remount(){active=false;cleanup.splice(0).forEach(fn=>fn());ctx.root.replaceChildren();active=true;await w.quickgenToolSettings.page('arke').mount(ctx);},
  finish(lost=false){record.installedVersion='0.9.2';record.enabled=true;record.revision++;progress={phase:'ready'};lost?rejectAdd(Error('reply lost')):resolveAdd({...record});},
  fail(){progress={phase:'error',error:'下载中断'};rejectAdd(Error('下载中断'));},
  close(){active=false;cleanup.forEach(fn=>fn());dom.window.close();}};
}
test('one click adds; repeated click is blocked; lost reply reconciles without download replay',async()=>{
 const f=await fixture();try{
  const work=f.ctx.root.querySelector('#tool-add-arke').onclick();await flush();
  assert.equal(f.ctx.root.querySelector('#tool-add-arke').disabled,true);
  await f.ctx.root.querySelector('#tool-add-arke').onclick();assert.equal(f.adds,1);
  f.finish(true);await work;assert.match(f.ctx.root.textContent,/已添加/);assert.equal(f.adds,1);
 }finally{f.close();}
});
test('navigation during download reads host progress and completion on return',async()=>{
 const f=await fixture();try{
  const work=f.ctx.root.querySelector('#tool-add-arke').onclick();await flush();await f.remount();
  assert.match(f.ctx.root.textContent,/正在下载/);assert.equal(f.ctx.root.querySelector('#tool-add-arke').disabled,true);
  f.finish();await work;await f.remount();assert.match(f.ctx.root.textContent,/已添加/);assert.equal(f.adds,1);
 }finally{f.close();}
});
test('failed download offers retry, unreadable outcome removes actions until explicit reread',async()=>{
 const f=await fixture();try{
  let work=f.ctx.root.querySelector('#tool-add-arke').onclick();await flush();f.fail();await work;
  assert.equal(f.ctx.root.querySelector('#tool-add-arke').getAttribute('aria-label'),'重试添加');
  work=f.ctx.root.querySelector('#tool-add-arke').onclick();await flush();f.failRead();f.finish(true);await work;
  assert.equal(f.ctx.root.querySelector('#tool-add-arke'),null);
  const retry=[...f.ctx.root.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='重新读取工具状态');
  assert.equal(retry.hidden,false);f.restoreRead();await retry.onclick();assert.match(f.ctx.root.textContent,/已添加/);
 }finally{f.close();}
});
test('removing entry disables the tool without invoking external uninstall',async()=>{
 const f=await fixture();try{
  const work=f.ctx.root.querySelector('#tool-add-arke').onclick();await flush();f.finish();await work;
  await [...f.ctx.root.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='移除入口').onclick();
  assert.equal(f.record.enabled,false);assert.equal(f.record.installedVersion,'0.9.2');assert.match(f.ctx.root.textContent,/程序与数据保留/);
 }finally{f.close();}
});
