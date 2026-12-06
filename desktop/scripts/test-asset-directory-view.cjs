'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
test('directory snapshot supports alternate preset types and ignores obsolete replies',async()=>{
 const dom=new JSDOM('<header><button id="back"></button><b id="heading"></b><button id="dismiss"></button></header><main id="content"></main><output id="error"></output>',{url:'http://tauri.localhost/manager.html?mode=library',runScripts:'outside-only',pretendToBeVisual:true});
 const {window}=dom,doc=window.document,pending=[],calls=[];
 let change;
 window.ResizeObserver=class{observe(){}disconnect(){}};
 window.__TAURI__={core:{invoke:async(command)=>{
  calls.push(command);
  if(command==='asset_directory')return new Promise(resolve=>pending.push(resolve));
  if(command==='asset_double_click_ms')return 500;
  assert.equal(command,'manager_page_size');
 }},event:{listen:async(_,fn)=>{change=fn;return ()=>{};}}};
 const preset=(id,type)=>({kind:'preset',id,name:id,presetType:type,tags:['设计'],card:{id,name:id,prompt:'图稿整理',panelHidden:true}});
 const snapshot=[preset('image','图生图'),preset('workflow','Agent 任务'),{kind:'tool',id:'ink',name:'画笔',description:'在桌面画线和标注',tags:[],record:{enabled:false}}];
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 try{
  for(const file of ['icons.js','manager-navigation.js','manager.js'])window.eval(fs.readFileSync(path.join(__dirname,'../ui',file),'utf8'));
  await tick();pending.shift()(snapshot);await tick();
  const query=value=>{
   const input=doc.querySelector('input[type=search]');input.value=value;input.dispatchEvent(new window.Event('input'));
   return [...doc.querySelectorAll('.library-card')].map(c=>c.id);
  };
  assert.deepEqual(query('画笔'),['tool-ink']);
  assert.deepEqual(query('标注'),['tool-ink']);
  doc.querySelector('nav button:nth-child(2)').click();
  assert.deepEqual(query('标注'),[]);
  assert.deepEqual(query('图稿'),['card-image','card-workflow']);
  [...doc.querySelectorAll('.asset-types button')].find(b=>b.textContent==='Agent 任务').click();
  const search=doc.querySelector('input[type=search]');search.value='设计';search.dispatchEvent(new window.Event('input'));
  assert.equal(doc.querySelectorAll('.library-card').length,1);assert(doc.querySelector('#card-workflow'));
  change({payload:'toolRegistry'});change({payload:'abilities'});
  assert.equal(pending.length,2);pending[1]([preset('updated','Agent 任务')]);await tick();
  pending[0](snapshot);await tick();assert(doc.querySelector('#card-updated'));assert(!doc.querySelector('#card-workflow'));
  assert.deepEqual([...new Set(calls)],['manager_page_size','asset_double_click_ms','asset_directory']);
 }finally{dom.window.close();}
});
