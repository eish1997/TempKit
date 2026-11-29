const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');
async function fixture(invoke){
 const dom=new JSDOM('<main></main>',{runScripts:'outside-only',url:'https://quickgen.test'}),w=dom.window;
 w.eval(fs.readFileSync(require.resolve('../ui/connection-pages.js'),'utf8'));
 let active=true;const cleanups=[],errors=[],calls=[],root=w.document.querySelector('main');
 const ctx={root,active:()=>active,onDispose:f=>cleanups.push(f),fail:e=>errors.push(String(e)),invoke:async(name,args)=>{calls.push({name,args});return invoke(name,args);}};
 await w.quickgenConnectionPages.add().mount(ctx);const form=root.querySelector('form'),button=form.querySelector('button'),status=form.querySelector('[role=status]');
 form.elements.address.value='https://example.com/v1';form.elements.account.value='test';form.elements.token.value='synthetic-only';
 return {dom,form,button,status,calls,errors,submit:()=>form.onsubmit({preventDefault(){}}),leave(){active=false;cleanups.forEach(f=>f());},close:()=>dom.window.close()};
}
test('known host input rejection allows correction, clears secret and does not claim uncertain save',async()=>{
 let attempt=0;const f=await fixture(async(_,args)=>{if(!attempt++)throw {code:'invalid_input',message:'访问令牌不能为空。'};return {id:args.profile.connection_id,status:'unverified'};});
 try{await f.submit();assert.equal(f.button.disabled,false);assert.match(f.status.textContent,/未保存/);assert(!f.status.textContent.includes('未确认'));assert.equal(f.form.elements.token.value,'');assert.match(f.errors[0],/访问令牌/);f.form.elements.token.value='synthetic-fixed';await f.submit();assert.match(f.status.textContent,/已保存/);assert.equal(f.calls.length,2);assert(f.button.disabled);}finally{f.close();}
});
test('uncertain failure stays locked and never repeats creation',async()=>{
 const f=await fixture(async()=>{throw {code:'save_unconfirmed',message:'保存回执丢失'};});try{await f.submit();await f.submit();assert.equal(f.calls.length,1);assert(f.button.disabled);assert.match(f.status.textContent,/未确认/);assert.equal(f.form.elements.token.value,'');}finally{f.close();}
});
test('leaving during save ignores late errors on the new page',async()=>{
 let reject;const f=await fixture(()=>new Promise((_,r)=>reject=r));try{const pending=f.submit();f.leave();reject({code:'invalid_input',message:'late'});await pending;assert.equal(f.errors.length,0);assert.equal(f.form.elements.token.value,'');}finally{f.close();}
});
test('unrecognised success cannot unlock a second creation',async()=>{
 const f=await fixture(async()=>null);try{await f.submit();assert.match(f.status.textContent,/未确认/);assert(f.button.disabled);await f.submit();assert.equal(f.calls.length,1);}finally{f.close();}
});
test('wrong connection receipt remains uncertain',async()=>{
 const f=await fixture(async()=>({id:'different',status:'unverified'}));try{await f.submit();assert.match(f.status.textContent,/未确认/);assert(f.button.disabled);}finally{f.close();}
});
test('pending save prevents duplicate submit and late success cannot paint departed page',async()=>{
 let resolve;const f=await fixture(()=>new Promise(r=>resolve=r));try{const pending=f.submit();await f.submit();assert.equal(f.calls.length,1);const status=f.status.textContent;f.leave();resolve({id:f.calls[0].args.profile.connection_id,status:'unverified'});await pending;assert.equal(f.status.textContent,status);assert.equal(f.errors.length,0);}finally{f.close();}
});
