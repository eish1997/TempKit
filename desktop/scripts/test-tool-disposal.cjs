const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');

test('note enable owns both native subscriptions and all entry handlers across re-enable',async()=>{
 const dom=new JSDOM('<button id="notes-entry"></button>',{runScripts:'outside-only'});
 const w=dom.window,entry=w.document.getElementById('notes-entry'),listeners=new Map(),cleared=[];
 let toggles=0;
 w.__TAURI__={event:{async listen(name,fn,target){
  assert.equal(target.target.label,'main');listeners.set(name,fn);return ()=>{cleared.push(name);listeners.delete(name);};
 }}};
 w.countToggle=()=>{toggles++;};
 const source=fs.readFileSync(require.resolve('../ui/board.js'),'utf8');
 const functions=source.slice(source.indexOf('function bindPanelContext('),source.indexOf('async function syncNotesPlugin()'));
 w.eval(`let notesBinding=null;const $=id=>document.getElementById(id),hints={clear(){}},notesMode={active:false};
 const quitting=false,noteBarrier=false,switchNotes=window.countToggle,trackBoardWork=()=>{};
 ${functions}
 window.mount=bindNoteEvents;window.dispose=releaseNotesBinding;`);
 try{
  await w.mount(1);assert.equal(listeners.size,2);entry.click();assert.equal(toggles,1);
  await w.dispose();assert.deepEqual(cleared.sort(),['note-changed','note-save-error']);assert.equal(listeners.size,0);
  entry.click();assert.equal(toggles,1);
  await w.mount(3);entry.click();assert.equal(toggles,2);assert.equal(listeners.size,2);
  await w.dispose();assert.equal(listeners.size,0);
 }finally{w.close();}
});

test('one action dispatcher follows the package steps, rejects unknown operations, and suppresses an overlapping gesture',async()=>{
 const dom=new JSDOM('<button id="notes-entry"></button>',{runScripts:'outside-only'});
 const w=dom.window,entry=w.document.querySelector('button'),pending=[];
 const source=fs.readFileSync(require.resolve('../ui/board.js'),'utf8');
 const handler=source.slice(source.indexOf('function bindPanelContext('),source.indexOf('async function releaseNotesBinding()'));
 w.pending=pending;
 w.eval("const quitting=false,noteBarrier=false,hints={clear(){}},trackBoardWork=p=>pending.push(p),notice=e=>{throw Error(e)};"+handler+";window.bind=bindPanelContext;");
 const right=()=>entry.dispatchEvent(new w.MouseEvent('contextmenu',{cancelable:true}));
 let resolve,created=0,opened=null;
 const ops={create:()=>{created++;return new Promise(r=>{resolve=r});},open:note=>{opened=note;}};
 let events=new w.AbortController();
 try{
  assert.throws(()=>w.bind(entry,{steps:['create','unknown']},ops,events.signal));
  w.bind(entry,{steps:['create']},ops,events.signal);
  right();right();assert.equal(created,1);resolve('first');await pending.pop();assert.equal(opened,null);
  events.abort();right();assert.equal(created,1);
  events=new w.AbortController();
  w.bind(entry,{steps:['create','open']},ops,events.signal);
  right();resolve('second');await pending.pop();assert.equal(opened,'second');
 }finally{events.abort();dom.window.close();}
});
