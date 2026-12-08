const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('../node_modules/jsdom');
const source=fs.readFileSync('desktop/ui/board.js','utf8');
function fixture({fail=false,text=false,sizes}={}){
 const {window}=new JSDOM('<div id="abilities"></div>'),{document}=window,calls=[],messages=[];
 const ctx=vm.createContext({document,window,queueMicrotask,open:false,outboundDragging:false,performance:window.performance,innerWidth:800,innerHeight:600,cards:new Map(),presets:[],
  $:id=>document.getElementById(id),src:()=>'',icon:()=>'<svg></svg>',syncNativeSoon(){},trackBoardWork(){},
  invoke:async(cmd,args)=>{calls.push([cmd,args]);if(fail)throw Error('write failed');if(cmd==='gateway_image_binding')return {policy:{sizes}};},notice:m=>messages.push(m)});
 vm.runInContext(fs.readFileSync("desktop/ui/preset-parameters.js","utf8"),ctx);
 vm.runInContext(source.slice(source.indexOf('function renderCards('),source.indexOf('renderCards(initialConfig.abilities);')),ctx);
 ctx.renderCards([{id:'sample',name:'sample',prompt:'sample',generationType:text?'text-to-image':'image-to-image',imageBinding:sizes?{}:null}]);
 const card=document.querySelector('.ability');
 const event=(type,options={})=>card.dispatchEvent(new window.KeyboardEvent(type,{bubbles:true,cancelable:true,...options}));
 return {document,card,event,calls,messages,settled:()=>vm.runInContext('saveQueue',ctx)};
}
test('context menu contains only the explicitly labelled removal action',async()=>{
 const f=fixture();f.card.click();assert.equal(f.document.querySelector('.card-options'),null);
 f.event('contextmenu');await f.settled();
 const panel=f.document.querySelector('.card-options'),action=panel.lastElementChild;
 assert.equal(panel.children.length,1);assert.equal(action.textContent,'移出面板');
 assert.equal(action.getAttribute('aria-label'),'移出面板');assert(action.querySelector('svg'));assert.equal(f.calls.length,0);
 action.click();await f.settled();assert.equal(f.calls.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])),['update_panel_card',{id:'sample',field:'panelHidden',value:true,expectedVersion:1,expectedBinding:null}]);
 assert.deepEqual(f.messages,['已移出面板']);assert(!panel.isConnected);
});
test('keyboard shortcut opens panel, Escape restores focus',async()=>{
 const f=fixture();f.event('keydown',{key:'F10',shiftKey:true});await f.settled();
 const panel=f.document.querySelector('.card-options');assert.equal(f.document.activeElement,panel.querySelector('.remove-panel-card'));
 panel.dispatchEvent(new f.document.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert(!panel.isConnected);assert.equal(f.document.activeElement,f.card);assert.equal(f.calls.length,0);
});
test('failed removal keeps the action available and reports the error',async()=>{
 const f=fixture({fail:true});f.event('contextmenu');await f.settled();
 const action=f.document.querySelector('.remove-panel-card');action.click();await f.settled();
 assert(action.isConnected);assert(!action.disabled);assert.match(f.messages[0],/write failed/);
});
test('changing output size retains the expanded description and its draft',async()=>{
 const f=fixture({text:true,sizes:['1024x1024']});
 f.event('keydown',{key:'Enter'});await new Promise(setImmediate);
 const input=f.document.querySelector('textarea');
 input.click();input.value='未提交的描述';input.dispatchEvent(new f.document.defaultView.Event('input'));
 f.document.querySelector('[aria-label="尺寸"] button:nth-child(2)').click();
 await f.settled();await new Promise(setImmediate);
 assert.equal(f.document.querySelector('.description-expanded textarea').value,'未提交的描述');
});
test('card drag is owned by its pointer until release, Escape or focus loss',()=>{
 const f=fixture(),w=f.document.defaultView;
 const other=f.card.cloneNode(true);
 other.dataset.preset='other';f.card.after(other);
 f.document.elementFromPoint=()=>other;
 const down=()=>{let prevented=false;f.card.onpointerdown({button:0,pointerId:1,clientX:8,clientY:8,preventDefault(){prevented=true;}});assert(prevented);};
 const pointer=(type,id,x)=>f.document.dispatchEvent(Object.assign(new w.Event(type),{pointerId:id,clientX:x,clientY:8}));
 down();pointer('pointerup',1,12);
 down();f.event('keydown',{key:'Escape'});pointer('pointerup',1,22);
 down();w.dispatchEvent(new w.Event('blur'));pointer('pointerup',1,22);
 down();pointer('pointercancel',1,22);pointer('pointerup',1,22);
 assert.equal(f.calls.length,0);
 down();pointer('pointercancel',2,22);pointer('pointerup',2,22);pointer('pointerup',1,22);pointer('pointerup',1,22);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0][1].field,'moveBefore');
 assert.equal(f.calls[0][1].value,'other');
});

test('short press opens parameters for either type, and only text has input and generate',async()=>{
 for(const text of [false,true]){
  const f=fixture({text}),w=f.document.defaultView;
  const pointer=type=>f.card.dispatchEvent(Object.assign(new w.Event(type,{bubbles:true}),{button:0,pointerId:1,clientX:8,clientY:8}));
  pointer('pointerdown');pointer('pointerup');await f.settled();
  const panel=f.document.querySelector('.card-options');
  assert.equal(panel.querySelectorAll('[role=group]').length,3);
  assert.equal(panel.querySelector('.remove-panel-card'),null);
  if(text){
   assert.equal(panel.firstElementChild.tagName,'TEXTAREA');assert.equal(panel.lastElementChild.textContent,'生成');
   assert(!panel.classList.contains('description-expanded'));
   panel.firstElementChild.click();assert(panel.classList.contains('description-expanded'));
   panel.firstElementChild.value='草稿';panel.firstElementChild.dispatchEvent(new w.Event('input'));
   f.event('contextmenu');assert.equal(f.document.querySelector('.card-options').children.length,1);
   f.event('keydown',{key:'Enter'});await f.settled();assert.equal(f.document.querySelector('textarea').value,'草稿');
  }else assert.equal(panel.querySelector('textarea,.generate-text-image'),null);
 }
});
