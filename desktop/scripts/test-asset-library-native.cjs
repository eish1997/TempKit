'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
module.exports=async function({board,webview,until,root,restart}){
 await board.evaluate("document.querySelector('#library').click()");
 const manager=await webview('manager'),ev=manager.evaluate;
 const click=async selector=>{
  await ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  await ev('document.querySelector('+JSON.stringify(selector)+')?.scrollIntoView({block:"center"})');
  await manager.click(selector);
 };
 const key=async(key,code)=>{for(const type of ['keyDown','keyUp'])await manager.send('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:code});};
 const input='.tag-input',card='#card-character';
 const search=value=>ev("(()=>{const s=document.querySelector('input[type=search]');s.value="+JSON.stringify(value)+";s.dispatchEvent(new Event('input'));})()");
 const found=()=>ev("document.querySelectorAll('.library-card').length");
 try{
  await until(()=>ev("!!document.querySelector('#tool-notes')"),'local catalog');
  if(restart){
   await search('重启标签');assert.equal(await found(),1);
   assert(await ev("document.querySelector('#preset-character').getAttribute('aria-pressed')==='true'"));
   const restored=await ev("window.__TAURI__.core.invoke('asset_directory').then(rows=>rows.find(r=>r.id==='character'))");
   assert(!restored.tags.includes('删除演练'));assert.equal(restored.card.activeVersion||1,1);
   await manager.screenshot('library-restart');return;
  }
  assert.equal(await found(),9);
  await click('nav button:nth-child(3)');assert.equal(await found(),3);
  await click('nav button:nth-child(2)');assert.equal(await found(),6);
  await click('.asset-types button:nth-child(2)');
  await search('优化细节');assert.equal(await found(),1);
  await until(()=>ev("document.querySelector('#card-character').style.height!==''"),'measured cover');
  await click(card+' .asset-tags button');
  await manager.send('Input.imeSetComposition',{text:'jue',selectionStart:3,selectionEnd:3});
  await manager.send('Input.insertText',{text:'角色整理'});
  await ev("window.assetDraft=document.activeElement;window.assetDraft.setSelectionRange(1,3);window.priorType=document.querySelector('.asset-types button')");
  await board.evaluate("window.__TAURI__.core.invoke('add_ability',{ability:{id:'asset-extra',name:'跨窗新增',prompt:'测试',cover:''}})");
  await until(()=>ev("!window.priorType.isConnected && window.assetDraft===document.activeElement"),'refresh landed without replacing editor');
  assert.deepEqual(await ev("[window.assetDraft.selectionStart,window.assetDraft.selectionEnd]"),[1,3]);
  assert(await ev("window.assetDraft===document.activeElement&&document.activeElement.value==='角色整理'"));
  for(const theme of ['light','dark']){
   await board.evaluate("window.__TAURI__.core.invoke('save_config',{section:'theme',value:"+JSON.stringify(theme)+"})");
   await until(()=>ev("document.documentElement.dataset.theme==="+JSON.stringify(theme)),'theme applied');
   await manager.screenshot('library-edit-'+theme);
  }
  // Force the host's actual atomic configuration write to fail in this fresh data root.
  assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'utf8'),'QuickGen isolated test data v1');
  const fault=path.join(root,'config.tmp');
  fs.mkdirSync(fault);
  try{
   await key('Enter',13);
   await until(()=>ev("document.querySelector('.asset-tags output')?.textContent.includes('回车重试')"),'retry action');
   assert(await ev("document.activeElement===window.assetDraft && window.assetDraft.value==='角色整理'"));
   await manager.screenshot('library-write-failed');
  }finally{fs.rmdirSync(fault);}
  await key('Enter',13);
  await until(()=>ev("document.querySelector('#card-character .asset-tags button')?.textContent==='角色整理'"),'saved tag');
  await until(()=>ev("document.querySelector('#card-character').style.height!==''"),'measured cover');
  await click(card+' .asset-tags button');
  await until(()=>ev("!document.querySelector('.active-tag').hidden"),'tag filter');
  await click('.active-tag');
  await ev("document.querySelector('#card-character .asset-tags button').focus()");
  await key('F2',113);await manager.send('Input.insertText',{text:'重启标签'});await key('Enter',13);
  await until(()=>ev("document.querySelector('#card-character .asset-tags button')?.textContent==='重启标签'"),'renamed');
  await search('重启标签');assert.equal(await found(),1);
  await click(card+' .asset-tags [aria-label="添加标签"]');
  await manager.send('Input.insertText',{text:'删除演练'});await key('Enter',13);

  await until(()=>ev("[...document.querySelectorAll('#card-character .asset-tags button')].some(b=>b.textContent==='删除演练')"),'second label saved');
  await ev("[...document.querySelectorAll('#card-character .asset-tags button')].find(b=>b.textContent==='删除演练').id='remove-test'");
  await ev("document.querySelector('#remove-test').scrollIntoView({block:'center'})");
  const p=await manager.point('#remove-test');
  for(const clickCount of [1,2])for(const type of ['mousePressed','mouseReleased']){
   await manager.send('Input.dispatchMouseEvent',{type,...p,button:'left',buttons:type==='mousePressed'?1:0,clickCount});
  }
  await until(()=>ev("document.activeElement.value==='删除演练'"),'double click editor');
  await key('Backspace',8);await key('Enter',13);
  await until(()=>ev("!document.querySelector('.tag-input')&&!document.querySelector('#card-character').textContent.includes('删除演练')"),'deleted label');
  assert(await ev("document.querySelector('.active-tag').hidden"));
  const editHost=(previous,value)=>ev("window.__TAURI__.core.invoke('asset_edit_tag',"+JSON.stringify({kind:'preset',id:'character',previous,value})+")");
  await Promise.all([editHost(null,'并行甲'),editHost(null,'并行乙')]);
  const result=await Promise.allSettled([editHost('并行甲','甲一'),editHost('并行甲','甲二')]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  assert.match(String(result.find(r=>r.status==='rejected').reason),/标签已改变/);
  const committed=await ev("window.__TAURI__.core.invoke('asset_directory').then(rows=>rows.find(r=>r.id==='character').tags)");
  assert(committed.includes('并行乙')&&committed.includes('重启标签'));
  assert.equal(committed.filter(t=>t==='甲一'||t==='甲二').length,1);
  fs.writeFileSync(path.join(root,'tag-recovery.json'),JSON.stringify({configWriteRetried:true,committed,conflicts:1}));
  await editHost(null,'Canvas');
  await editHost(null,'待合并');
  const named=label=>"Array.from(document.querySelectorAll('#card-character .asset-tags button')).find(b=>b.textContent==="+JSON.stringify(label)+")";
  await until(()=>ev("!!("+named('待合并')+")"),'tag ready for merge');
  await ev(named('待合并')+".click()");
  await until(()=>ev("document.querySelector('.active-tag').textContent==='待合并 ×'"),'active tag before merge');
  await ev(named('待合并')+".focus()");await key('F2',113);
  await manager.send('Input.insertText',{text:' ＣＡＮＶＡＳ '});await key('Enter',13);
  await until(()=>ev("document.querySelector('.active-tag').textContent==='Canvas ×'&&!!document.querySelector('#card-character')"),'canonical tag after merge');
  await click('.active-tag');
  await click('#preset-character');
  await until(()=>ev("document.querySelector('#preset-character')?.getAttribute('aria-pressed')==='true'"),'panel pin');
  await click('#preset-character');
  await until(()=>board.evaluate("!document.querySelector('#abilities [data-preset=character]')"),'removed from panel');
  await until(()=>ev("document.querySelector('#preset-character')?.getAttribute('aria-pressed')==='false'"),'kept in library');
  await click('#preset-character');
  await until(()=>ev("document.querySelector('#preset-character')?.getAttribute('aria-pressed')==='true'"),'found and pinned again');
  await search('不存在的用途');assert.equal(await found(),0);
  await search('');await click('nav button:first-child');
  await until(async()=>await found()===10,'cross-window addition');
  await until(()=>ev("Array.from(document.querySelectorAll('.library-card')).every(c=>parseFloat(c.style.width)>0)"),'measured rows');
  const edges=await ev("(()=>{const grid=document.querySelector('.library-grid').getBoundingClientRect(),rows=new Map();for(const card of document.querySelectorAll('.library-card')){const r=card.getBoundingClientRect();const row=rows.get(r.top)||[];row.push(r);rows.set(r.top,row);}return [...rows.values()].map(row=>[row[0].left-grid.left,grid.right-row.at(-1).right]);})()");
  assert(edges.every(row=>row.every(error=>Math.abs(error)<=1)),JSON.stringify(edges));
  await manager.screenshot('library-all');
  await click('nav button:nth-child(3)');
  await click('#tool-notes .asset-caption > span');assert(!await ev("!!document.querySelector('dialog[open]')"));
  await click('#tool-notes [aria-label="添加标签"]');
  await manager.send('Input.insertText',{text:'待取消'});await key('Escape',27);
  assert(!await ev("document.querySelector('#tool-notes').textContent.includes('待取消')"));
  await click('#tool-notes [aria-label="添加标签"]');
  await manager.send('Input.insertText',{text:'工具标签'});await key('Enter',13);
  await until(()=>ev("document.querySelector('#tool-notes').textContent.includes('工具标签')"),'tool tag saved');
  await search('工具标签');assert.equal(await found(),1);await search('');
  await click('#tool-notes > button');
  await until(()=>ev("!!document.querySelector('#tool-install')"),'tool manager from asset');
  const packagePath=require('node:path').resolve(__dirname,'../evidence/tool-plugins/p5-packages/isolated-panel-packages/notes-1.0.4-8a31cd9a6b39.qgtool');
  await manager.chooseFile(packagePath,'input[type=file]');
  await until(()=>ev("!!document.querySelector('#tool-toggle-notes')"),'installed locally');
  await until(()=>ev("!!document.querySelector('#tool-toggle-notes:not(:disabled)') && !document.querySelector('#tool-install').disabled && !document.querySelector('#tool-check-updates').disabled"),'install finished');
  await ev("document.querySelector('#tool-toggle-notes').click()");
  await until(()=>board.evaluate("!document.querySelector('#notes-entry').hidden"),'tool shown on panel');
  await click('#back');
  await until(()=>ev("document.querySelector('#tool-notes > button')?.getAttribute('aria-pressed')==='true'"),'library shows enabled tool');
  await click('nav button:nth-child(4)');
  const shortcuts=()=>board.evaluate("window.__TAURI__.core.invoke('shortcuts_read').then(s=>s.bindings)");
  const bindings=await shortcuts();
  await click('#tool-notes > button');
  await until(()=>ev("!document.querySelector('#tool-notes')"),'panel filter follows hide');
  await until(()=>board.evaluate("document.querySelector('#notes-entry').hidden"),'tool hidden on panel');
  assert(await ev("window.__TAURI__.core.invoke('tools_read').then(s=>s.tools.notes.enabled)"));
  assert.deepEqual(await shortcuts(),bindings);
  await click('nav button:nth-child(3)');await click('#tool-notes > button');
  await until(()=>board.evaluate("!document.querySelector('#notes-entry').hidden"),'tool restored');
  await click('nav button:nth-child(4)');
  await ev("window.__TAURI__.core.invoke('tools_read').then(s=>window.__TAURI__.core.invoke('tools_set_entry_visible',{id:'notes',visible:false,expectedRevision:s.tools.notes.revision}))");
  await until(()=>ev("!document.querySelector('#tool-notes')"),'host notification updates panel filter without local redraw');
  await click('#dismiss');
  await until(()=>board.evaluate("!!document.querySelector('#abilities [data-preset=character]')"),'back on panel');
  await board.evaluate("const restoredCard=document.querySelector('#abilities [data-preset=character]');restoredCard.scrollIntoView({block:'center'});restoredCard.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:restoredCard.getBoundingClientRect().left+5,clientY:restoredCard.getBoundingClientRect().top+5}))");
  await until(()=>board.evaluate("!!document.querySelector('.card-options')"),'re-added preset opens panel controls');
 }finally{manager.close();}
};
