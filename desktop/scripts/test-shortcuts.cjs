const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {JSDOM}=require('../node_modules/jsdom');
const ui=fs.readFileSync(path.join(__dirname,'../ui/shortcut-settings.js'),'utf8');
const board=fs.readFileSync(path.join(__dirname,'../ui/board.js'),'utf8');
const defaults=()=>Object.fromEntries(['note','board','ink','gray','white','black','preview'].map((a,i)=>[a,{modifiers:1,key:[83,81,87,49,50,51,192][i]}]));
async function page(invoke){const dom=new JSDOM('<main></main>',{runScripts:'outside-only'});dom.window.structuredClone=structuredClone;dom.window.eval(ui);await dom.window.quickgenShortcutSettings.page().mount({root:dom.window.document.querySelector('main'),invoke,active:()=>true,onDispose(){},fail(e){throw e}});return dom;}
test('settings captures physical keys, saves expected baseline, defaults require save',async()=>{
 let saved,calls=0;const dom=await page(async(cmd,args)=>{if(cmd==='shortcuts_read')return{bindings:defaults(),defaults:defaults(),errors:[]};if(cmd==='shortcuts_save'){calls++;saved=args;return args.value;}}),d=dom.window.document;
 const input=d.querySelector('input');input.dispatchEvent(new dom.window.KeyboardEvent('keydown',{code:'KeyX',key:'x',altKey:true,bubbles:true,cancelable:true}));
 await [...d.querySelectorAll('button')][0].onclick();assert.equal(saved.value.note.key,88);assert.equal(saved.expected.note.key,83);assert.match(d.querySelector('[role=status]').textContent,/已保存/);
 [...d.querySelectorAll('button')][1].onclick();assert.equal(calls,1);assert.equal(input.value,'Alt + S');assert.equal(dom.window.quickgenShortcutSettings.capture({code:'Backquote',altKey:true}).key,192);dom.window.close();
});
test('ordinary isolated settings distinguish saved preferences from Windows registration',async()=>{
 const dom=await page(async(cmd,args)=>cmd==='shortcuts_read'
  ? {bindings:defaults(),defaults:defaults(),errors:[],nativeKeysEnabled:false} : args.value);
 const doc=dom.window.document,status=doc.querySelector('[role=status]');
 assert.match(status.textContent,/试用全局快捷键/);
 await doc.querySelector('button').onclick();
 assert.match(status.textContent,/已保存。当前隔离窗口未启用全局快捷键/);
 dom.window.close();
});
test('unconfirmed save locks resubmission; failed read exposes retry',async()=>{
 let reads=0;const dom=await page(async cmd=>{if(cmd==='shortcuts_read'){if(++reads===2)throw Error('read failed');return{bindings:defaults(),defaults:defaults(),errors:[]}}throw Error('registration conflict');});const buttons=[...dom.window.document.querySelectorAll('button')];await buttons[0].onclick();assert.ok(buttons[0].disabled);await buttons[2].onclick();assert.ok(buttons[0].disabled);assert.match(dom.window.document.querySelector('[role=status]').textContent,/读取失败/);await buttons[2].onclick();assert.equal(buttons[0].disabled,false);dom.window.close();
});
test('preview wheel scales only hovered image at pointer and preserves source and camera',()=>{
 const source=board.slice(board.indexOf("$('canvas').addEventListener('wheel'"),board.indexOf("$('stack').onclick="));let listener,saves=0;const a={id:'a',x:10,y:20,src:'original',resourceId:'resource'},b={id:'b',x:30,y:40},el={dataset:{image:'a'},style:{}};
 const context={quickgenBoardImageLayout:require('../ui/board-image-layout.js'),paintImageEdges(){},$:()=>({addEventListener:(name,fn)=>listener=fn}),gesture:null,passthrough:true,items:[a,b],scale:2,tx:5,ty:6,saveSoon:()=>saves++,zoom(){throw Error('camera zoomed')}};vm.runInNewContext(source,context);listener({preventDefault(){},target:{closest:()=>el},deltaY:-100,clientX:100,clientY:100});assert.ok(a.displayScale>1);assert.equal(b.displayScale,undefined);assert.equal(a.src,'original');assert.equal(a.resourceId,'resource');assert.equal(context.scale,2);assert.equal(saves,1);assert.ok(Math.abs((47.5-a.x)/a.displayScale-37.5)<1e-8);
});
test('shortcut preview roundtrip retains background, explicit color exits, no note creation',async()=>{
 const source=board.slice(board.indexOf('async function runShortcut('),board.indexOf('function paintDesktopPeek()'));let focused=0;
 const c={navigation:null,shortcutBusy:false,quitting:false,noteBarrier:false,outboundDragging:false,storageReady:true,inkTools:{active:false},notesMode:{active:false},open:true,passthrough:false,boardBackground:'white',setPassThrough(v){c.passthrough=v},paintBoardBackground(){},syncNative:async()=>{},hideCanvas(){c.open=false},invoke:async cmd=>{assert.equal(cmd,'note_focus_recent');focused++},hints:{set(){throw Error('shortcut failed')}}};vm.runInNewContext(source,c);
 await c.runShortcut('preview');assert.ok(c.passthrough);await c.runShortcut('preview');assert.equal(c.passthrough,false);assert.equal(c.boardBackground,'white');await c.runShortcut('preview');await c.runShortcut('black');assert.equal(c.passthrough,false);assert.equal(c.boardBackground,'black');await c.runShortcut('note');assert.equal(focused,1);assert.equal(c.open,true);
});
