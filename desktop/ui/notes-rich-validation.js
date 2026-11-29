'use strict';
globalThis.quickgenNotesRichValidation={async run(api,mode){
 const invoke=window.__TAURI__.core.invoke,sleep=ms=>new Promise(r=>setTimeout(r,ms)),pending=new Map(),expected=new Map();
 const result={ok:false,kind:mode,notes:100,residentWindows:10,durationTargetMs:mode==='notes-rich-capacity'?1800000:12000,edits:0,cycles:0,inkSteps:0,maxEditMs:0,editSamples:[],checks:[],physicalInputTest:false};
 const require=(value,message)=>{if(!value)throw Error(message)},canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);
 const p=(content=[],todo=false,done=false)=>({type:'paragraph',attrs:{todo,done},...(content.length?{content}: {})}),t=(text,marks)=>({type:'text',text,...(marks?{marks}: {})});
 const fixture=i=>({version:1,doc:{type:'doc',content:[p([t(`混合便签 ${i} 中文`,[{type:'strong'}])]),{type:'blockquote',attrs:{id:`quote-${i}`},content:[p([t('引用与待办。'.repeat(8))],true,i%2===0),p([t('跨行'),{type:'hard_break'},t('文字')])]},{type:'horizontal_rule'},p([{type:'tag',attrs:{id:`tag-${i}`,label:'标签'+i,createdAt:0,color:['blue','green','pink'][i%3]}},t(' 高亮内容',[{type:'highlight'}])]),p()]}});
 let token=0,unlisten,start;
 const stage=async step=>{result.step=step;await invoke('board_capacity_progress',{result});};
 const waitReady=async()=>{for(let n=0;n<3;n++){try{await invoke('notes_flush');return;}catch(e){if(n===2)throw e;}finally{await invoke('notes_release');}await sleep(300);}};
 const verify=async()=>{const notes=await invoke('notes_list');require(notes.length===100,'note count changed');for(const note of notes){const e=expected.get(note.id);require(e&&canonical(note.document)===canonical(e.document)&&note.text===e.text&&note.theme===e.theme&&!note.deleted,'durable rich document mismatch '+note.id);}return notes;};
 try{
  await stage('initializing');require((await invoke('notes_list')).length===0,'requires fresh isolated data');
  if(mode==='notes-rich-smoke'){
   const initial=await invoke('shortcuts_read'),next=structuredClone(initial.bindings);next.note={modifiers:3,key:83};
   const saved=await invoke('shortcuts_save',{value:next,expected:initial.bindings});require(canonical(saved)===canonical(next),'shortcut save mismatch');
   let conflict=false;try{await invoke('shortcuts_save',{value:initial.bindings,expected:initial.bindings});}catch{conflict=true}require(conflict,'stale shortcut baseline accepted');
   require(canonical((await invoke('shortcuts_read')).bindings)===canonical(next),'conflict changed shortcuts');
   await invoke('shortcuts_save',{value:initial.bindings,expected:next});
   await api.shortcut('board');require(api.state().open,'empty board shortcut did not open');await api.shortcut('white');await api.shortcut('preview');require(api.state().passthrough,'preview did not enter');
   const blank=await invoke('board_shortcut_probe',{x:10,y:10});require(blank.ignore&&!blank.full,'empty preview blocks desktop');
   await api.shortcut('preview');require(!api.state().passthrough&&api.state().boardBackground==='white','preview lost prior background');
   const fixtureCanvas=document.createElement('canvas');fixtureCanvas.width=48;fixtureCanvas.height=32;const context=fixtureCanvas.getContext('2d');context.fillStyle='#e05040';context.fillRect(0,0,48,32);const blob=await new Promise(r=>fixtureCanvas.toBlob(r,'image/png'));
   require((await api.importFiles([new File([blob],'shortcut-fixture-a.png',{type:'image/png'}),new File([blob],'shortcut-fixture-b.png',{type:'image/png'})])).added===2,'preview fixture import failed');await api.shortcut('preview');await sleep(200);await api.sync();
   const image=document.querySelector('.board-image'),bounds=image.getBoundingClientRect(),x=bounds.left+30,y=bounds.top+30,hit=await invoke('board_shortcut_probe',{x,y});require(!hit.ignore&&!hit.full,'native preview image is not interactive');
   const camera=api.state().scale,resource=api.items[0].resourceId;image.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaY:-120}));await api.save();
   const scene=await invoke('scene_snapshot');require(scene.items[0].displayScale>1&&!scene.items[1].displayScale&&api.state().scale===camera&&scene.items[0].resourceId===resource,'preview wheel changed wrong image/camera/resource');
   await api.shortcut('gray');await api.shortcut('note');require(api.state().open&&(await invoke('notes_list')).length===0,'note shortcut changed the board or created a note');api.hide();await api.save();
   result.shortcuts={hostRoundtrip:true,staleRejected:true,emptyBoard:true,previewNativeRegion:true,imageNativeHit:true,singleImageWheelAndPersistence:true,backgroundRestore:true,physicalInputTest:false};
  }

  // Actual add-page -> Tauri command -> isolated catalogue/vault. No network.
  await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='connection-pages.js';s.onload=resolve;s.onerror=reject;document.head.append(s);});
  const connectionRoot=document.createElement('section'),connectionErrors=[];document.body.append(connectionRoot);
  await window.quickgenConnectionPages.add().mount({root:connectionRoot,invoke,active:()=>true,fail:e=>connectionErrors.push(String(e))});
  const cf=connectionRoot.querySelector('form'),cb=cf.querySelector('button'),cs=cf.querySelector('[role=status]');cf.elements.account.value='synthetic';
  cf.elements.address.value='http://127.0.0.1:1/v1/models';cf.elements.token.value='synthetic-only';await cf.onsubmit({preventDefault(){}});
  require(!cb.disabled&&cs.textContent.includes('未保存')&&cf.elements.token.value===''&&(await invoke('gateway_connections')).length===0,'known address rejection must allow correction without writing');
  cf.elements.address.value='http://127.0.0.1:1/v1/';cf.elements.token.value='synthetic invalid';await cf.onsubmit({preventDefault(){}});
  require(!cb.disabled&&cs.textContent.includes('未保存')&&cf.elements.token.value===''&&(await invoke('gateway_connections')).length===0,'known credential rejection must allow correction without writing');
  cf.elements.token.value='synthetic-only';await cf.onsubmit({preventDefault(){}});await cf.onsubmit({preventDefault(){}});
  const connections=await invoke('gateway_connections');require(cb.disabled&&cs.textContent.includes('已保存')&&connections.length===1&&connections[0].base_url==='http://127.0.0.1:1/'&&connections[0].status==='unverified','v1 input must create exactly one canonical unverified connection');
  require((await invoke('task_snapshot')).length===0,'saving connection submitted a task');connectionRoot.remove();result.connectionInput={knownRejectionRetry:true,v1CanonicalOrigin:true,duplicateSubmitBlocked:true,noModelCalls:true,physicalInputTest:false};
  unlisten=await window.__TAURI__.event.listen('note-capacity-ack',e=>{const p=pending.get(e.payload.token);if(p?.id===e.payload.id){pending.delete(e.payload.token);clearTimeout(p.timeout);e.payload.error?p.reject(Error(e.payload.error)):p.resolve(e.payload);}});
  const ids=[];
  for(let i=0;i<100;i++){let n=await invoke('note_create');n=await invoke('note_patch',{id:n.id,patch:{field:'document',revision:n.text_revision,document:fixture(i)}});n=await invoke('note_patch',{id:n.id,patch:{field:'theme',revision:n.theme_revision,theme:['default','yellow','green','blue','pink','purple','paper'][i%7]}});if(i>=10)await invoke('note_set_resident',{id:n.id,resident:false});else ids.push(n.id);expected.set(n.id,n);}
  const placed=await invoke('notes_list');require(new Set(placed.slice(0,10).map(n=>n.x+','+n.y)).size===10,'new notes overlap at identical positions');result.checks.push('new note placement reserves distinct durable origins');
  for(const id of ids)await invoke('note_open',{id});await waitReady();const windows=await invoke('notes_capacity_windows');require(windows.total===10&&windows.visible===10,'expected 10 resident editors');
  if(mode==='notes-rich-smoke'){require(await invoke('note_focus_recent'),'open note focus target missing');result.shortcuts.noteFocusCommand=true;}
  result.checks.push('100 structured documents / seven themes / tags / quotes / todo / 10 native editor windows');await stage('opening-ink');
  await api.ink(true);for(let n=0;n<100;n++){const status=await invoke('ink_diagnostic',{action:'status'});if(status.ready===status.windows.length&&status.ready>0)break;if(n===99)throw Error('ink windows never ready');await sleep(100);}
  const originalStyle=(await invoke('ink_snapshot')).session.style;
  const expectedColors=['#ed6957','#f4c85b','#79bd91','#70aee4','#b099db','#faf6e9','#484744','#ed9857','#e887b4','#55c6c2'];
  for(let index=0;index<10;index++){const changed=await invoke('ink_color',{index});require(changed.session.style.color===expectedColors[index]&&changed.session.style.width===originalStyle.width,'host color shortcut mismatch');require(changed.session.objects.length===0,'color shortcut changed objects');}
  let invalidColor=false;try{await invoke('ink_color',{index:10});}catch{invalidColor=true}require(invalidColor,'out of range color accepted');await invoke('ink_style',{style:originalStyle});result.colorKeys={tenHostColors:true,widthPreserved:true,noObjectsCreated:true,invalidRejected:true,physicalInputTest:false};
  result.activeInk=await invoke('ink_diagnostic',{action:'seed'});require(result.activeInk.active&&result.activeInk.objects===550&&result.activeInk.windows.every(w=>w.visible&&!w.transparent&&w.toolWindow),'active native annotation capture incorrect');
  if(mode==='notes-rich-smoke'){
   await api.shortcut('board');require((await invoke('ink_snapshot')).session.active,'Alt+Q stopped drawing');await api.shortcut('white');await sleep(100);await api.sync();result.normalLayers=await invoke('board_layers_probe');
   await api.ink(false);await api.shortcut('preview');await api.ink(true);const before=api.state();await api.shortcut('note');await sleep(200);await api.sync();
   require(api.state().open&&api.state().passthrough&&api.state().boardBackground===before.boardBackground,'Alt+S changed transparent board');require(!(await invoke('ink_snapshot')).session.active,'Alt+S did not release drawing');
   result.previewLayers=await invoke('board_layers_probe');require(result.previewLayers.inkWindowsAbove>0,'released ink disappeared below preview');
   await api.shortcut('white');await api.shortcut('note');require(api.state().open&&!api.state().passthrough,'Alt+S changed normal board');result.normalLayersAfterFocus=await invoke('board_layers_probe');api.hide();await api.save();await api.ink(true);
  }
  result.layer=await invoke('ink_diagnostic',{action:'layer'});result.translation=await invoke('ink_diagnostic',{action:'translate'});
  await invoke('ink_clear',{stream:'diagnostic-clear',sequence:1});require((await invoke('ink_diagnostic',{action:'status'})).objects===0,'clear did not remove every monitor');
  let snap=await invoke('ink_snapshot');await invoke('ink_mutate',{stream:'diagnostic-undo',sequence:1,epoch:snap.session.epoch,revision:snap.session.revision,mutation:{op:'undo'}});require((await invoke('ink_diagnostic',{action:'status'})).objects===550,'clear is not one undo');
  await invoke('ink_clear',{stream:'diagnostic-clear',sequence:1});require((await invoke('ink_diagnostic',{action:'status'})).objects===550,'lost clear reply retry erased restored objects');
  await api.ink(false);result.inactiveLayer=await invoke('ink_diagnostic',{action:'layer'});await invoke('ink_clear',{stream:'diagnostic-clear',sequence:2});require((await invoke('ink_diagnostic',{action:'status'})).objects===0,'inactive clear failed');await api.ink(true);
  snap=await invoke('ink_snapshot');await invoke('ink_mutate',{stream:'diagnostic-undo',sequence:2,epoch:snap.session.epoch,revision:snap.session.revision,mutation:{op:'undo'}});require((await invoke('ink_diagnostic',{action:'status'})).objects===550,'inactive clear undo failed');result.checks.push('native clear flush / undo / lost reply receipt / inactive clear');
  const sceneBefore=await invoke('scene_snapshot');start=performance.now();let nextEdit=0,nextCycle=0,nextReport=0,nextInk=0;await stage('measuring');
  while(performance.now()-start<result.durationTargetMs){const elapsed=performance.now()-start;
   if(elapsed>=nextCycle){await verify();await api.ink(false);const off=await invoke('ink_diagnostic',{action:'status'});require(!off.active&&off.windows.every(w=>w.transparent),'exit retained native mouse capture');result.inactiveInk=off;await api.set(true);require(Number(document.querySelector('#notes-overview').dataset.rendered)===100,'overview tiles missing');require((await invoke('notes_capacity_windows')).visible===0,'overview did not hide editors');await sleep(150);await api.set(false);require((await invoke('notes_capacity_windows')).visible===10,'resident editors not restored');await api.ink(true);result.cycles++;nextCycle=elapsed+30000;}
   if(elapsed>=nextEdit){const id=ids[result.edits%10],before=expected.get(id),document=JSON.parse(JSON.stringify(before.document));document.doc.content[0].content=[t(`持续编辑 ${result.edits} 中文`,[{type:'strong'}])];document.doc.content[1].content[0].attrs.done=result.edits%2===0;const n=++token,at=performance.now();let timeout;
    const ack=new Promise((resolve,reject)=>{timeout=setTimeout(()=>{pending.delete(n);reject(Error('editor save acknowledgement timed out'));},15000);pending.set(n,{id,resolve,reject,timeout});});
    try{await invoke('notes_capacity_edit',{id,text:'',document,token:n});await ack;}finally{clearTimeout(timeout);pending.delete(n);}
    const stored=await invoke('note_get',{id});require(canonical(stored.document)===canonical(document),'editor changed rich structure or tag timestamp');require(stored.theme===before.theme,'editing changed theme');expected.set(id,stored);const ms=performance.now()-at;result.maxEditMs=Math.max(result.maxEditMs,ms);result.editSamples.push(ms);result.edits++;nextEdit=elapsed+1000;
   }
   if(elapsed>=nextInk){await invoke('ink_diagnostic',{action:'step',step:result.inkSteps++});nextInk=elapsed+250;}
   if(elapsed>=nextReport){result.elapsedMs=elapsed;await stage('measuring');nextReport=elapsed+10000;}await sleep(25);
  }
  while(result.inkSteps%4)await invoke('ink_diagnostic',{action:'step',step:result.inkSteps++});await api.ink(false);result.finalInk=await invoke('ink_diagnostic',{action:'status'});require(result.finalInk.objects===550&&!result.finalInk.active&&result.finalInk.windows.every(w=>w.transparent),'final objects / released input mismatch');
  await invoke('notes_flush');result.finalNotes=await verify();require(canonical(await invoke('scene_snapshot'))===canonical(sceneBefore),'image scene changed');const exported=await invoke('recovery_export');require(exported.manifest.noteCount===100,'export count mismatch');result.exportDirectory=exported.directory;result.elapsedMs=performance.now()-start;result.checks.push('native capture enabled then released; serialized rich edits; exact final documents and themes; unchanged scene; recovery export');result.ok=true;result.flushExit=true;
 }catch(error){result.error=String(error);}finally{unlisten?.();for(const p of pending.values())clearTimeout(p.timeout);await invoke('board_smoke_finish',{result});}
}};
