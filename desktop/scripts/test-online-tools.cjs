const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');
const tick=()=>new Promise(r=>setImmediate(r));
async function fixture({enabled=false,installed=false,incompatible=false}={}){
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window;
 w.eval(fs.readFileSync(require.resolve('../ui/tool-settings.js'),'utf8'));
 const record={installedVersion:installed?'1.0.5':null,enabled,entryVisible:true,order:0,revision:0};
 let progress={phase:'ready'},active=true,readError=false,calls=0,finish,fail;
 const errors=[],cleanups=[];
 const ctx={root:w.document.querySelector('main'),active:()=>active,onDispose:fn=>cleanups.push(fn),fail:e=>errors.push(String(e)),clearError(){},
 async invoke(cmd,args){
  if(cmd==='tools_read'){if(readError)throw Error('read unavailable');return {tools:{ink:{...record}},catalog:{ink:{panel:{label:'画笔'}}},online:{available:true,sequence:1,progress:{...progress},entries:[{id:'ink',version:'1.0.6',sha256:'a'.repeat(64),description:'画笔',compatible:!incompatible,minHostVersion:'0.1.2'}]}};}
  if(cmd==='tools_download_install'){assert.equal(args.expectedRevision,record.revision);calls++;progress={phase:'downloading',id:'ink',bytes:1234};return new Promise((r,j)=>{finish=lost=>{record.installedVersion='1.0.6';record.revision++;progress={phase:'ready'};lost?j(Error('reply lost')):r({...record});};fail=()=>{progress={phase:'error',error:'下载中断'};j(Error('下载中断'));};});}
  if(cmd==='tools_set_enabled'){assert.equal(args.expectedRevision,record.revision);record.enabled=args.enabled;record.revision++;return {...record};}
  if(cmd==='tools_refresh_catalog')return;
  throw Error(cmd);
 }};
 await w.quickgenToolSettings.page().mount(ctx);
 return {ctx,record,errors,get calls(){return calls;},finish:lost=>finish(lost),fail:()=>fail(),readFail:()=>{readError=true;},readOK:()=>{readError=false;},
 async remount(){active=false;cleanups.splice(0).forEach(f=>f());ctx.root.replaceChildren();active=true;await w.quickgenToolSettings.page().mount(ctx);},
 close(){active=false;cleanups.forEach(f=>f());w.close();}};
}
const install=f=>f.ctx.root.querySelector('[data-online-install=ink]');
test('online install blocks duplicate click and enables only the confirmed saved revision',async()=>{
 const f=await fixture();try{const p=install(f).onclick();await tick();assert.equal(install(f).disabled,true);await install(f).onclick();assert.equal(f.calls,1);f.finish(false);await p;assert.equal(f.record.enabled,true);assert.equal(install(f),null);}finally{f.close();}
});
test('late lost response is reconciled; unknown read prevents replay and exposes retry',async()=>{
 const f=await fixture();try{const p=install(f).onclick();await tick();f.readFail();f.finish(true);await p;assert.equal(install(f),null);assert.equal(f.ctx.root.querySelector('#tool-install').disabled,true);f.readOK();await [...f.ctx.root.querySelectorAll('button')].find(b=>b.textContent==='重新读取工具状态').onclick();assert.match(f.ctx.root.textContent,/1.0.6 · 已停用/);assert.equal(f.calls,1);}finally{f.close();}
});
test('return during download reads host progress and cannot submit twice',async()=>{
 const f=await fixture();try{const p=install(f).onclick();await tick();await f.remount();assert.equal(install(f).disabled,true);f.finish(true);await p;await f.remount();assert.equal(install(f),null);assert.equal(f.calls,1);}finally{f.close();}
});
test('enabled updates require existing stop barrier; incompatible packages cannot install',async()=>{
 for(const options of [{installed:true,enabled:true},{incompatible:true}]){const f=await fixture(options);try{assert.equal(install(f).disabled,true);assert.equal(f.calls,0);}finally{f.close();}}
});
test('failed download preserves old version and offers retry; installed filter works',async()=>{
 const f=await fixture({installed:true});try{const p=install(f).onclick();await tick();f.fail();await p;assert.equal(f.record.installedVersion,'1.0.5');assert.equal(install(f).disabled,false);assert.match(f.ctx.root.textContent,/下载中断/);}finally{f.close();}
 const empty=await fixture();try{await [...empty.ctx.root.querySelectorAll('button')].find(b=>b.textContent==='已安装').onclick();assert.equal(install(empty),null);}finally{empty.close();}
});
