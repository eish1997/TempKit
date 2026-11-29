const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');
async function fixture(initial,handler){
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only'}),w=dom.window,clean=[];let state={currentVersion:require('../package.json').version,phase:'idle',installed:true,automatic:true,...initial};const calls=[],errors=[];
 w.eval(fs.readFileSync(require.resolve('../ui/update-settings.js'),'utf8'));
 await w.quickgenUpdateSettings.page().mount({root:w.document.querySelector('main'),onDispose:f=>clean.push(f),fail:e=>errors.push(String(e)),invoke:async(cmd,args)=>{calls.push([cmd,args]);if(cmd==='updates_read')return {...state};if(handler)return handler(cmd,args,state);}});
 return {w,calls,errors,set:s=>Object.assign(state,s),button:text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text),dispose(){clean.forEach(f=>f());dom.window.close();}};
}
test('download ready offers explicit restart and warns about temporary ink',async()=>{
 const f=await fixture({phase:'ready',version:'0.2.1',hasInk:true});try{
  assert.equal(f.calls.filter(c=>c[0]==='updates_restart').length,0);
  assert.match(f.w.document.body.textContent,/清空当前临时画笔/);
  await f.button('重启更新').onclick();assert.equal(f.calls.filter(c=>c[0]==='updates_restart').length,1);
 }finally{f.dispose()}
});
test('failed check remains retryable and never installs',async()=>{
 const f=await fixture({},async(cmd,args,state)=>{if(cmd==='updates_check'){state.phase='error';state.error='断网';throw Error('断网');}});try{
  await f.button('检查更新').onclick();assert.equal(f.errors.length,1);assert.equal(f.button('重试检查').disabled,false);
  assert.equal(f.calls.some(c=>c[0]==='updates_restart'),false);
 }finally{f.dispose()}
});
test('portable or isolated build cannot offer an installer action',async()=>{
 const f=await fixture({installed:false});try{assert.equal(f.button('检查更新').disabled,true);assert.equal(f.button('重启更新').hidden,true);}finally{f.dispose()}
});

test('slow check coalesces clicks and late completion cannot mutate a disposed page',async()=>{
 let finish;const f=await fixture({},cmd=>cmd==='updates_check'?new Promise(r=>finish=r):null);
 const first=f.button('检查更新').onclick();await f.button('检查更新').onclick();
 assert.equal(f.calls.filter(c=>c[0]==='updates_check').length,1);
 const count=f.calls.length;f.dispose();finish();await first;assert.equal(f.calls.length,count);
});
test('restart failure permits retry without an automatic second submission',async()=>{
 let attempts=0;const f=await fixture({phase:'ready'},async cmd=>{if(cmd==='updates_restart'){attempts++;throw Error('保存失败');}});
 try{await f.button('重启更新').onclick();assert.equal(attempts,1);assert.equal(f.button('重启更新').disabled,false);assert.match(f.errors[0],/保存失败/);}finally{f.dispose()}
});
test('preference sends the saved baseline and desired checkbox value',async()=>{
 let request;const f=await fixture({automatic:true},async(cmd,args,s)=>{if(cmd==='updates_preference'){request=args;s.automatic=args.automatic;}});
 try{const checkbox=f.w.document.querySelector('input');checkbox.checked=false;await checkbox.onchange();assert.deepEqual(JSON.parse(JSON.stringify(request)),{expected:true,automatic:false});assert.equal(checkbox.checked,false);}finally{f.dispose()}
});
