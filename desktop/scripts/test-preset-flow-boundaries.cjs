'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
module.exports=async function boundaries({board,managerWork,until,root,node,images}){
 assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'utf8'),'QuickGen isolated test data v1');
 const ev=board.evaluate,id='flow-legacy';
 const scene=()=>ev("window.__TAURI__.core.invoke('scene_snapshot')");
 const invoke=(run,cmd,args)=>run('window.__TAURI__.core.invoke('+JSON.stringify(cmd)+','+JSON.stringify(args)+')');
 const config=run=>run("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='flow-legacy'))");
 const ids=node.snapshot.referenceResourceIds,ordered=Array.from({length:12},(_,i)=>ids[i%3]);
 await managerWork(run=>invoke(run,'add_ability',{ability:{id,name:'旧单图',prompt:'固定版本一',referenceResourceId:ids[2],cover:images[2][0]}}));
 const selector='#abilities .ability[data-preset="flow-legacy"]';
 async function place(xPart,yPart){
  const before=(await scene()).presetNodes.length;
  await ev("document.querySelector('#notch').click()");
  await until(()=>ev('!!document.querySelector('+JSON.stringify(selector)+')'),'legacy card');
  await ev('document.querySelector('+JSON.stringify(selector)+').scrollIntoView({block:"center"})');
  const start=await board.point(selector);
  const end=await ev(`(()=>{for(let y=innerHeight*${yPart};y<innerHeight-104;y+=20)for(let x=innerWidth*${xPart};x<innerWidth-155;x+=30)if(document.elementFromPoint(x,y)?.id==='canvas')return {x,y};throw Error('no free point')})()`);
  await board.mouse('mousePressed',start,1);await board.mouse('mouseMoved',end,1);await board.mouse('mouseReleased',end,0);
  return until(async()=>{const s=await scene();return s.presetNodes.length===before+1&&s.presetNodes.at(-1);},'placed version');
 }
 const first=await place(.51,.26);
 assert.deepEqual(first.snapshot.referenceResourceIds,[ids[2]]);assert.equal(first.snapshot.outputCount,1);
 await board.click('.flow-node[data-node="'+first.id+'"]');
 await until(()=>ev("document.querySelector('.node-thumb img')?.naturalWidth"),'legacy preview');
 assert.equal(await ev("document.querySelector('.node-thumb img').src"),images[2][0]);
 const long='测试长提示词及换行。\n'.repeat(120);
 await managerWork(async run=>{
  const expected=await config(run);
  await invoke(run,'preset_edit',{edit:{action:'save',expected,draft:{...expected,name:'十二图',prompt:long,cover:images[0][0]},references:ordered}});
 });
 const beforeQuickEdit=await place(.42,.70);
 assert.equal(beforeQuickEdit.snapshot.presetVersion,2);
 assert.equal(beforeQuickEdit.snapshot.outputCount,1);
 for(const [field,value] of [['outputCount',8],['size','1024x1024'],['aspect','3:2']]){
  await invoke(ev,'update_panel_card',{id,field,value,expectedBinding:null,expectedVersion:2});
 }
 const second=await place(.78,.66);
 assert.deepEqual(second.snapshot.referenceResourceIds,ordered);assert.equal(second.snapshot.presetVersion,2);
 assert.equal(second.snapshot.outputCount,8);assert.equal(second.snapshot.imageParameters.size,'1024x1024');assert.equal(second.snapshot.panelAspect,'3:2');
 assert.deepEqual((await scene()).presetNodes.find(n=>n.id===beforeQuickEdit.id).snapshot,beforeQuickEdit.snapshot);
 const face='.flow-node[data-node="'+second.id+'"]';
 const meta=await ev("window.__TAURI__.core.invoke('resource_read',{id:"+JSON.stringify(ids[1])+"}).then(r=>r.record.resource.blob_id)");
 assert.match(meta,/^b-r-[\w-]+$/);
 const original=path.join(root,'resource-store','blobs',meta),aside=original+'.fixture-unavailable';
 fs.renameSync(original,aside);
 try{
  await board.click(face);
  await until(()=>ev("Array.from(document.querySelectorAll('.node-thumb')).filter(b=>b.textContent.startsWith('重试图')).length===4"),'four repeated missing slots');
 }finally{fs.renameSync(aside,original);}
 await ev("document.querySelectorAll('.node-thumb').forEach(b=>{if(b.textContent.startsWith('重试图'))b.click()})");
 await until(()=>ev("Array.from(document.querySelectorAll('.node-thumb img')).filter(i=>i.naturalWidth).length===12"),'twelve restored thumbnails');
 assert.equal(await ev("document.querySelector('[data-category=prompt] p').textContent"),long);
 assert.deepEqual(await ev("Array.from(document.querySelectorAll('.node-thumb img'),i=>i.src)"),ordered.map((_,i)=>images[i%3][0]));
 for(let i=0;i<12;i++){
  const thumb='.node-thumb:nth-child('+(i+1)+')';
  await ev('document.querySelector('+JSON.stringify(thumb)+').scrollIntoView({block:"nearest"})');
  await board.click(thumb);
  await until(()=>ev("document.querySelector('.flow-preview').open"),'open slot '+i);
  assert.equal(await ev("document.querySelector('.flow-preview img').src"),images[i%3][0]);
  await board.click('.flow-preview button');
 }
 await board.screenshot('twelve-references');
 await managerWork(async run=>{
  let expected=await config(run);
  await invoke(run,'preset_edit',{edit:{action:'switch',expected,target:1}});
  expected=await config(run);
  await invoke(run,'preset_edit',{edit:{action:'copy',expected,target:1,new_id:'flow-copy',draft:expected,references:[ids[2]]}});
  await invoke(run,'preset_edit',{edit:{action:'deletePreset',expected,target:1}});
 });
 const db=path.join(root,'resource-store','metadata.sqlite');
 const sql=stmt=>execFileSync('python',['-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]);c.execute(sys.argv[2]);c.commit();c.close()',db,stmt]);
 sql("CREATE TRIGGER fixture_save_failure BEFORE UPDATE ON scenes BEGIN SELECT RAISE(ABORT,'fixture_save_failure'); END");
 const from=await board.point(face),to={x:from.x+17,y:from.y+8};
 try{
  await board.mouse('mousePressed',from,1);await board.mouse('mouseMoved',to,1);await board.mouse('mouseReleased',to,0);
  await until(()=>ev("document.querySelector('#hint-action').textContent==='重试保存'"),'persistent save error');
  assert.equal((await scene()).presetNodes.find(n=>n.id===second.id).x,second.x);
  await invoke(ev,'board_quit',{});
  await until(()=>ev("!document.body.inert&&document.querySelector('#notice').textContent.includes('退出前保存失败')"),'quit refused while scene cannot save');
  assert.equal((await scene()).presetNodes.find(n=>n.id===second.id).x,second.x);
 }finally{sql('DROP TRIGGER fixture_save_failure');}
 await board.click('#hint-action');
 const updated=await until(async()=>{const v=(await scene()).presetNodes.find(n=>n.id===second.id);return v.x!==second.x&&v;},'retry same node movement');
 assert.deepEqual(updated.snapshot,second.snapshot);
 assert.equal((await scene()).presetNodes.filter(n=>n.id===second.id).length,1);
 fs.writeFileSync(path.join(root,'boundary-cases.json'),JSON.stringify({legacy:first.id,beforeQuickEdit:beforeQuickEdit.id,twelve:second.id,ordered,missingSlots:4,openedSlots:12,failedQuitRetainedDraft:true,saveRetried:true},null,2));
};
