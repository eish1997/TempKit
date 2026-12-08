(async()=>{
const $=id=>document.getElementById(id),icon=name=>quickgenIcons[name]||quickgenIcons['plus'];
$('notes-entry').innerHTML=window.quickgenNoteStackMarkup;
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
const rawInvoke=window.__TAURI__.core.invoke;
let notesBinding=null;
const invoke=(command,args)=>notesBinding&&/^(note_|notes_)/.test(command)
 ? rawInvoke(command,{...args,toolGeneration:notesBinding.generation}):rawInvoke(command,args);
const initialConfig=await invoke('load_config');
const diagnostic=await invoke('board_diagnostic').catch(()=> '');
if(diagnostic){const timing=document.createElement('script');timing.src='diagnostic-timing.js';document.head.append(timing)}
const presets=[['clay','白模转写实'],['material','材质替换'],['character','角色精修'],['mood','场景氛围'],['expand','图片扩展'],['style','风格迁移']];
const src=id=>'covers/'+id+'.svg';
const items=[],presetNodes=[],flowEdges=[];
let open=false,pinned=false,placed=false,scale=1,tx=0,ty=0,selected=null,gesture=null,noticeTimer,ghost=null,nextId=1;
let passthrough=false,outboundDragging=false;let boardBackground="gray",shortcutBusy=false;
let desktopPeekIds=new Set();
let navigation=null;
let storageReady=false,storageError=null,saveTimer;
let durable=false,lastLocalScene=null,saveChain=Promise.resolve(),taskSyncBusy=false;
let renderedImageWork='null';
let noteBarrier=false;let quitting=false;let inkTools=null;const pendingBoardWork=new Set();
function trackBoardWork(work){pendingBoardWork.add(work);work.finally(()=>pendingBoardWork.delete(work)).catch(()=>{});return work;}
const sceneClient=new quickgenDurable.SceneClient(invoke),taskMirror=new quickgenDurable.TaskMirror(invoke),resourceImages=new Map(),resourceDimensions=new Map(),placedTaskOutputs=new Set();
async function imageSource(id){if(resourceImages.has(id))return resourceImages.get(id);const {data,record}=await invoke('resource_read',{id});resourceImages.set(id,data);resourceDimensions.set(id,record.resource.media);return data;}
function durableSnapshot(){const state=snapshotScene();state.resourceSchemaVersion=1;state.revision=sceneClient.current?.revision||0;for(const item of state.items)delete item.src;for(const job of state.jobs)delete job.input.src;return state;}
function persistDurable(){
 const captured=durableSnapshot();
 const next=saveChain.then(async()=>{const apply=quickgenDurable.sceneDelta(lastLocalScene||captured,captured);const saved=apply.changed?await sceneClient.mutate(apply):sceneClient.current;lastLocalScene=captured;return saved;});
 saveChain=next.then(()=>hints.clear('scene-save'),error=>{
  hints.set('scene-save',{priority:40,text:'画板尚未保存：'+String(error),actionText:'重试保存',action:()=>trackBoardWork(persistDurable())});
 });
 return next;
}
function jobSubmission(j){
 const submission={submission_id:j.submissionId,preset_id:j.card.el.dataset.preset};
 if(j.input.kind==='text')Object.assign(submission,{description:j.input.name,target_scene:j.targetScene,preset_version:j.presetVersion,batch_id:j.batchId,expected_parameters:j.expectedParameters});
 else Object.assign(submission,{batch_id:j.batchId||null,resource_id:j.input.resourceId,simulate_failure:!!j.fail});
 return submission;
}
function submitDurable(job){return submitJobs([job]);}
async function submitJobs(batch){
 await persistDurable();
 const results=await invoke('task_submit',{submissions:batch.map(jobSubmission)});
 for(const [i,job] of batch.entries()){
  const result=results[i];
  if(result.Err){job.state='failed';job.admissionError=result.Err;continue;}
  job.hostTaskId=result.Ok.id;taskMirror.apply(result.Ok);delete job.admissionError;
 }
 await persistDurable();
 const failed=results.find(result=>result.Err);
 if(failed)throw Error(failed.Err);
}
function durableAction(j,action){return trackBoardWork(durableActionWork(j,action));}
async function durableActionWork(j,action){try{
 if(!j.hostTaskId){if(action==='retry'){j.submissionId=j.submissionId||crypto.randomUUID();j.fail=false;await submitDurable(j)}else{jobs.splice(jobs.indexOf(j),1);await persistDurable();}return;}
 await taskMirror.sync();
 const task=taskMirror.tasks.get(j.hostTaskId);
 if(action==='retry'&&task?.failure?.outcome_unknown&&task.request.capability.connection_id!=='internal-mock'){
  hints.set('regenerate:'+task.id,{priority:40,text:'原请求可能已执行并计费，重新生成可能再次计费',actionText:'确认重新生成',dismissible:true,action:()=>{hints.clear('regenerate:'+task.id);confirmRegenerate(task);}});return;
 }
 await taskMirror.control(j.hostTaskId,action);await syncDurableTasks();
 }catch(error){notice(String(error));}finally{renderJobs();}}
function confirmRegenerate(task){
 return trackBoardWork(invoke('task_control',{command:{task_id:task.id,attempt:task.attempt,event_version:task.event_version,action:'regenerate'}}).then(async next=>{taskMirror.apply(next);await syncDurableTasks();}).catch(error=>notice(String(error))));
}
async function syncDurableTasks(){
 if(!durable||!storageReady||taskSyncBusy||quitting)return;taskSyncBusy=true;
 try{
  await taskMirror.sync();
  if(taskMirror.imageWork?.save_failed)hints.set('image-result-save',{priority:40,text:'图片结果尚未保存，请保留程序并重试保存',actionText:'重试保存',action:()=>trackBoardWork(taskMirror.retryImageSave().then(()=>syncDurableTasks()).catch(error=>notice('保存未完成：'+String(error))))});else hints.clear('image-result-save');
  if(taskMirror.schedulerError)throw Error('任务暂停：'+taskMirror.schedulerError);
  if(gesture||panelLayout?.active)return;
  let changed=false;
  // Host tasks drive reconciliation; local rows only control presentation.
  for(const task of taskMirror.tasks.values()){
   let j=jobs.find(j=>j.hostTaskId===task.id||j.submissionId===task.request.submission_id);
   if(!j&&task.state!=='succeeded'){
    const input=task.request.capability.capability_id==='image-generate'?{kind:'text',name:task.request.text_input?.description||task.request.parameters.prompt,x:0,y:0}:items.find(i=>i.resourceId===task.request.inputs[0]?.resource_id)||{id:'task-input-'+task.id,resourceId:task.request.inputs[0]?.resource_id,name:'原图',x:0,y:0};
    const trial=task.request.preset_id==='tempkit-codex-trial'&&task.request.submission_id.startsWith('trial-');
    const card=trial?{name:'Codex 试跑 · '+task.id.slice(5,13),prompt:task.request.parameters.prompt,el:{dataset:{preset:task.request.preset_id}}}:cards.get(task.request.preset_id)||{name:'已移除能力',prompt:'',el:{dataset:{preset:task.request.preset_id}}};
    j={id:++jobId,hostTaskId:task.id,submissionId:task.request.submission_id,input:input.resourceId?{...input,src:await imageSource(input.resourceId)}:input,card,...freeResultPosition(input)};jobs.push(j);changed=true;
   }
   if(j){
    const state=task.state==='succeeded'?'done':task.state;
    const failure=task.failure||null;
    if(j.state!==state||j.attempt!==task.attempt||JSON.stringify(j.failure||null)!==JSON.stringify(failure)){j.state=state;j.attempt=task.attempt;j.failure=failure;changed=true;}
    j.hostTaskId=task.id;
   }
   if(task.state==='succeeded')for(const output of task.outputs){
    const receipt=task.id+':'+task.attempt+':'+output.resource_id;if(placedTaskOutputs.has(receipt))continue;
    await persistDurable();
    const scene=await sceneClient.place(task,output,current=>{
     if(j)return {x:j.x,y:j.y};
     const input=current.items.find(i=>task.request.inputs.some(r=>r.resource_id===i.resourceId))||{x:0,y:0};
     let x=input.x+198,y=input.y;while(current.items.some(i=>Math.abs(i.x-x)<190&&Math.abs(i.y-y)<150))y+=160;
     return {x,y};
    });
    if(gesture||panelLayout?.active)return;
    nextId=Math.max(nextId,scene.nextId||nextId);
    for(const row of scene.items.filter(row=>row.taskId===task.id&&row.attempt===task.attempt&&row.resourceId===output.resource_id)){if(items.some(item=>item.id===row.id))continue;const data=await imageSource(row.resourceId);if(gesture||panelLayout?.active)return;items.push({...row,src:data});changed=true;}
    placedTaskOutputs.add(receipt);
   }
  }
  if(changed){await persistDurable();renderImages();renderStack();renderOutline();}else if(renderedImageWork!==JSON.stringify(taskMirror.imageWork||null)){renderJobs();}
 }catch(error){notice(String(error));}finally{taskSyncBusy=false;}
}
const jobs=[];const localUrls=new Set();let jobId=0;
const selection=new Set();let spaceHeld=false;
await window.__TAURI__.event.listen('codex-place-image',({payload})=>trackBoardWork((async()=>{
 if(!storageReady||quitting)throw Error('画板正在恢复或退出');
 const {id,resourceId,name}=payload,src=await imageSource(resourceId);
 const rect=$('dock').getBoundingClientRect();
 const item={id,resourceId,name,src,local:true,addedAt:Date.now(),order:nextId++,x:(rect.right+72-tx)/scale,y:(Math.max(80,rect.top)-ty)/scale};
 items.push({...item,...quickgenBoardImageLayout.vacant(items,imageSize,item)});selectImage(id,false);
 renderStack();renderImages();renderOutline();if(!open)showCanvas();await persistDurable();
})()).catch(error=>notice(String(error))));
await window.__TAURI__.event.listen('codex-read-selection',async ({payload:sequence})=>{
 const byId=new Map(items.map(item=>[item.id,item]));
 const selectedItems=Array.from(selection,id=>byId.get(id)).filter(Boolean);
 const rows=selectedItems.map(item=>{
  const dimensions=resourceDimensions.get(item.resourceId);
  return {sceneItemId:String(item.id),resourceId:item.resourceId||'',name:item.name,width:dimensions?.width,height:dimensions?.height};
 });
 try{await invoke('codex_selection_reply',{sequence,items:rows})}catch(error){notice(String(error))}
},{target:{kind:'WebviewWindow',label:'main'}});
$('codex-handoff').onclick=async()=>{
 const item=items.find(row=>selection.has(row.id));
 if(selection.size!==1||!item?.resourceId){notice('请选择一张图片交给 Codex');return}
 try{
  const board=await invoke('codex_board_id');
  const args={board,item:String(item.id),resource:item.resourceId};
  await navigator.clipboard.writeText('请调用 TempKit 的 board_selection 读取这张选图，参数为 '+JSON.stringify(args));
  notice('已复制选图指令，粘贴到 Codex 后可补充处理要求');
 }catch(error){notice('复制选图指令失败：'+String(error))}
};
const marquee=document.createElement("div");marquee.className="selection-marquee";marquee.hidden=true;document.body.append(marquee);
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let stackHovered=null,suppressStackClick=false;
let panelLayout,panelMotion,externalDragging=false,blurTimer;
const dropGate=quickgenBoardMotion.createGate();
let nativeTimer,nativeBusy=false,nativeDirty=false,nativeWaiters=[],managerOpening=false;
const cards=new Map();
function renderCards(abilities){cards.clear();$('abilities').replaceChildren();for(const ability of abilities){if(ability.panelHidden)continue;const card=document.createElement('div'),img=document.createElement('img'),label=document.createElement('span');card.className='ability';card.dataset.preset=ability.id;const text=ability.generationType==='text-to-image';card.setAttribute('aria-label',ability.name+(text?'：文生图，输入描述生成':'：图生图，拖入图片执行')+'，单击设置参数，右键移出面板');img.src=ability.cover||src(presets.some(p=>p[0]===(ability.coverPreset||ability.id))?(ability.coverPreset||ability.id):'clay');img.alt='';label.textContent=ability.name+(text?" · 文生图":" · 图生图");card.append(img,label);card.tabIndex=0;
 const showOptions=e=>{e.preventDefault();e.stopPropagation();openRemovalMenu(card,ability);};
 card.oncontextmenu=showOptions;
 card.onkeydown=e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10'))showOptions(e);else if(['Enter',' '].includes(e.key)){e.preventDefault();openCardOptions(card,ability);}};
 img.draggable=false;
 card.onpointerdown=e=>{if(e.button===0&&!cardPress){e.preventDefault();card.focus({preventScroll:true});cardPress={id:ability.id,card,binding:ability.imageBinding||null,x:e.clientX,y:e.clientY,pointer:e.pointerId,moved:false};watchCardBoundary(cardPress);}};
 $('abilities').append(card);cards.set(ability.id,{ability,el:card,name:ability.name,prompt:ability.prompt})}}
let cardPress=null,lastCancelledDragEnd=-1;
function liftCard(press){
 if(press.preview)return;
 const bounds=press.card.getBoundingClientRect(),image=press.card.querySelector('img');
 const ghost=document.createElement('canvas');ghost.width=108;ghost.height=68;
 const ctx=ghost.getContext('2d');
 ctx.beginPath();ctx.roundRect(0,0,108,68,6);ctx.clip();
 ctx.fillStyle='#363635';ctx.fillRect(0,0,108,68);
 if(image.naturalWidth&&image.naturalHeight){
  const scale=Math.max(108/image.naturalWidth,68/image.naturalHeight),w=image.naturalWidth*scale,h=image.naturalHeight*scale;
  ctx.drawImage(image,(108-w)/2,(68-h)/2,w,h);
 }
 const shade=ctx.createLinearGradient(0,24,0,68);shade.addColorStop(0,'transparent');shade.addColorStop(1,'#000b');
 ctx.fillStyle=shade;ctx.fillRect(0,0,108,68);ctx.fillStyle='white';ctx.font='12px "Segoe UI", sans-serif';
 ctx.fillText(press.card.querySelector('span').textContent,6,60,96);
 press.offsetX=Math.min(107,Math.max(0,Math.round(108*(press.x-bounds.left)/bounds.width)));
 press.offsetY=Math.min(67,Math.max(0,Math.round(68*(press.y-bounds.top)/bounds.height)));
 ghost.className='preset-drag-preview';ghost.setAttribute('aria-hidden','true');document.body.append(ghost);
 press.preview=ghost;press.card.classList.add('lifted');
}
function releaseCard(press){
 press?.preview?.remove();press?.card.classList.remove('lifted');
 if(cardPress===press)cardPress=null;
}
function systemCardPreview(press){
 try{
  liftCard(press);
  const rgba=press.preview.getContext('2d').getImageData(0,0,108,68).data;
  return {rgba:Array.from(rgba),x:press.offsetX,y:press.offsetY};
 }catch{return null}
}
function watchCardBoundary(press){
 window.setTimeout(async()=>{
  if(cardPress!==press)return;
  try{
   const outside=await invoke('preset_external_target',{x:press.x,y:press.y});
   if(cardPress!==press)return;
   if(!outside){watchCardBoundary(press);return;}
   const preview=systemCardPreview(press);
   releaseCard(press);outboundDragging=true;
   const work=invoke('preset_drag_out',{id:press.id,x:press.x,y:press.y,preview}).then(result=>{
    if(result.outcome==='Cancelled')lastCancelledDragEnd=performance.now();
    if(result.outcome==='Returned')finishCardDrop(press,result.x,result.y);
   }).catch(error=>notice('预设拖出未完成：'+String(error))).finally(()=>{outboundDragging=false;syncNativeSoon();});
   trackBoardWork(work);
  }catch(error){if(cardPress===press){releaseCard(press);notice('无法检查拖放位置：'+String(error));}}
 },40);
}
document.addEventListener('pointermove',e=>{
 const press=cardPress;if(!press||e.pointerId!==press.pointer)return;
 if(!press.moved&&Math.hypot(e.clientX-press.x,e.clientY-press.y)<=4)return;
 press.moved=true;liftCard(press);
 press.preview.style.transform='translate3d('+(e.clientX-press.offsetX)+'px,'+(e.clientY-press.offsetY)+'px,0)';
},true);
document.addEventListener('pointerup',e=>{
 const start=cardPress;if(!start||start.pointer!==e.pointerId)return;
 releaseCard(start);
 if(!start.moved&&Math.hypot(e.clientX-start.x,e.clientY-start.y)<=4){if(start.card.contains(e.target))openCardOptions(start.card,cards.get(start.id).ability);return;}
 finishCardDrop(start,e.clientX,e.clientY);
},true);
function finishCardDrop(start,x,y){
 const hit=document.elementFromPoint(x,y);
 const target=hit?.closest('#abilities .ability');
 if(open&&!passthrough&&storageReady&&!quitting&&hit?.closest('#canvas')){
  trackBoardWork(placePreset(start.id,(x-tx)/scale,(y-ty)/scale).catch(error=>notice('放置失败：'+String(error))));
  return;
 }
 if(target&&target.dataset.preset!==start.id)trackBoardWork(invoke('update_panel_card',{id:start.id,field:'moveBefore',value:target.dataset.preset,expectedBinding:start.binding}).catch(error=>notice(String(error))));
}
document.addEventListener('pointercancel',e=>{if(cardPress?.pointer===e.pointerId)releaseCard(cardPress);},true);
window.addEventListener('blur',()=>releaseCard(cardPress));
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&(cardPress||outboundDragging||e.timeStamp<=lastCancelledDragEnd)){releaseCard(cardPress);e.preventDefault();e.stopImmediatePropagation();}
},true);
let optionsPanel=null,saveQueue=Promise.resolve();
function closeCardOptions(){if(optionsPanel){optionsPanel.remove();optionsPanel=null;syncNativeSoon();}}
const descriptionDrafts=new Map();
function addTextControls(panel,card){
 const id=card.ability.id,input=document.createElement('textarea'),button=document.createElement('button');
 panel.classList.add('text-image-input');button.className='generate-text-image';
 input.setAttribute('aria-label','本次描述');input.placeholder='本次描述';input.value=descriptionDrafts.get(id)||'';
 const refreshButton=()=>{button.disabled=!input.value.trim()||panel.hasAttribute('aria-busy');};
 input.oninput=()=>{descriptionDrafts.set(id,input.value);refreshButton();};
 button.type='button';button.textContent='生成';button.disabled=!input.value.trim();
 let composing=false,lastSubmission=null;
 input.addEventListener('compositionstart',()=>{composing=true;});
 input.addEventListener('compositionend',()=>{composing=false;});
 button.onclick=()=>{
  if(composing||!input.value.trim()||!storageReady||quitting||button.disabled||panel.hasAttribute('aria-busy'))return;
  if(!card.ability.imageBinding){notice('请先绑定文生图模型');return;}
  if(lastSubmission&&performance.now()-lastSubmission.time<500&&lastSubmission.value===input.value)return;
  lastSubmission={value:input.value,time:performance.now()};button.disabled=true;
  const source={kind:'text',name:input.value,x:0,y:0};
  const added=createBatch([source],card,{targetScene:'main',presetVersion:card.ability.activeVersion||1,expectedParameters:structuredClone(card.ability.imageParameters||{})});
  trackBoardWork(submitJobs(added).then(syncDurableTasks).catch(error=>{notice(String(error));renderJobs();}).finally(refreshButton));
 };
 input.addEventListener('keydown',e=>{if(composing||e.isComposing)e.stopPropagation();});
 panel.append(input,button);input.focus({preventScroll:true});
 const expand=()=>{
  if(panel.classList.contains('description-expanded'))return;
  panel.classList.add('description-expanded');
  placeCardPanel(panel,card.el);
 };
 input.addEventListener('click',expand);
 input.addEventListener('focus',expand);
 input.addEventListener('beforeinput',expand);
 return button;
}
function createCardPanel(card){
 closeCardOptions();
 const panel=document.createElement('div');panel.className='card-options';optionsPanel=panel;
 document.body.append(panel);panel.tabIndex=-1;
 panel.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();closeCardOptions();card.focus({preventScroll:true});}};
 panel.oncontextmenu=e=>e.preventDefault();
 return panel;
}
function placeCardPanel(panel,card){
 const r=card.getBoundingClientRect(),{width:w,height:h}=panel.getBoundingClientRect();
 panel.style.left=Math.max(4,Math.min(innerWidth-w-4,r.right+w+6<=innerWidth?r.right+5:r.left-w-5))+'px';
 panel.style.top=Math.max(4,Math.min(innerHeight-h-4,r.top))+'px';syncNativeSoon();
}
function openRemovalMenu(card,ability){
 const panel=createCardPanel(card);panel.classList.add('card-removal-menu');
 const remove=document.createElement('button');
 remove.className='remove-panel-card';remove.type='button';remove.title='移出面板';remove.setAttribute('aria-label',remove.title);
 remove.innerHTML=icon('square-minus');remove.querySelector('svg').setAttribute('aria-hidden','true');remove.append('移出面板');
 remove.onclick=()=>{
  if(remove.disabled)return;
  remove.disabled=true;
  saveQueue=saveQueue.then(()=>invoke('update_panel_card',{id:ability.id,field:'panelHidden',value:true,expectedVersion:ability.activeVersion||1,expectedBinding:ability.imageBinding||null}))
   .then(()=>{if(optionsPanel===panel)closeCardOptions();notice('已移出面板');})
   .catch(error=>{remove.disabled=false;notice('移出失败：'+String(error));});
  trackBoardWork(saveQueue);
 };
 panel.append(remove);placeCardPanel(panel,card);remove.focus({preventScroll:true});
}
async function openCardOptions(card,ability,descriptionExpanded=false){
 const panel=createCardPanel(card);
 if(descriptionExpanded)panel.classList.add('description-expanded');
 const generate=ability.generationType==='text-to-image'?addTextControls(panel,cards.get(ability.id)):null;
 if(!generate)panel.focus({preventScroll:true});
 placeCardPanel(panel,card);
 let pending=0;
 const row=(name,choices,current,field)=>{
 const group=document.createElement('div');group.setAttribute('role','group');group.setAttribute('aria-label',name);panel.insertBefore(group,generate);
 if(field==='outputCount'&&current===3)group.setAttribute('aria-description','此预设沿用原有的每张生成 3 张设置');
 for(const [title,value,disabled=false] of choices){const button=document.createElement('button');button.textContent=title;button.disabled=disabled;button.setAttribute('aria-pressed',String(!disabled&&value===current));
 button.title=disabled?'当前模型或尺寸不支持此选项':field==='aspect'?'目标画幅，实际输出可能接近此比例':title;if(value===null){
  button.innerHTML=icon('wand-sparkles');button.querySelector('svg').setAttribute('aria-hidden','true');
  button.title=name==='尺寸'?'自动尺寸（模型默认）':'自动比例（由模型决定）';button.setAttribute('aria-label',button.title);
 }
 group.append(button);
 button.onclick=()=>{if(!field)return;
 pending++;panel.setAttribute('aria-busy','true');if(generate)generate.disabled=true;
 saveQueue=saveQueue.then(async()=>{await invoke('update_panel_card',{id:ability.id,field,value,expectedVersion:ability.activeVersion||1,expectedBinding:ability.imageBinding||null});
 if(field==='size'){
  ability.imageParameters={...ability.imageParameters};
  if(value===null)delete ability.imageParameters.size;else ability.imageParameters.size=value;
  ability.panelAspect="follow";
 }else if(field==='aspect')ability.panelAspect=value;else ability[field]=value;
 if(field==='size'&&optionsPanel===panel){queueMicrotask(()=>{if(optionsPanel===panel)openCardOptions(card,ability,panel.classList.contains('description-expanded'));});}
 for(const b of group.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===button));
 }).catch(error=>notice('保存失败：'+String(error))).finally(()=>{if(!--pending){panel.removeAttribute('aria-busy');if(generate)generate.disabled=!panel.querySelector('textarea').value.trim();}});trackBoardWork(saveQueue);};}};
 try{
 await saveQueue;
 const binding=ability.imageBinding?await invoke('gateway_image_binding',{reference:ability.imageBinding}):null;
 if(optionsPanel!==panel)return;
 renderPresetParameters(binding,ability,row);placeCardPanel(panel,card);
 }catch(error){if(optionsPanel===panel){placeCardPanel(panel,card);notice(String(error));}}
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&optionsPanel){e.stopPropagation();closeCardOptions();}});
window.addEventListener('resize',closeCardOptions);
window.addEventListener('blur',closeCardOptions);
renderCards(initialConfig.abilities);
// Native focus may transition during mouse activation, before click. Dismiss
// explicitly outside the action instead of deleting its click target on blur.
document.addEventListener('pointerdown',event=>{
 if(!event.target.closest('.card-options'))closeCardOptions();
},true);

const hints=new quickgenHints.Hints(renderHint);
$('panel-hint').append($('receipt'));
function renderHint(row){
 const el=$('panel-hint');el.hidden=!row;
 $('receipt').hidden=row?.id!=='tasks';$('hint-text').hidden=row?.id==='tasks';
 $('hint-text').textContent=row?.text||'';
 $('hint-action').hidden=!row?.action;$('hint-action').textContent=row?.actionText||'';
 $('hint-action').onclick=()=>row?.action?.();
 $('hint-close').hidden=!row?.dismissible;
 $('hint-close').onclick=()=>hints.clear(row.id);
 syncNativeSoon();
}
function positionHint(){
 const el=$('panel-hint'),tools=$('ink-tools'),visibility=$('dock').hidden||panelMotion?.active?'hidden':'visible';el.style.visibility=visibility;tools.style.visibility=visibility;const saved=$('bookmark-list');saved.style.visibility=visibility;
 let panel=$('panel').getBoundingClientRect();el.style.width=Math.min(panel.width,innerWidth)+'px';tools.style.width=Math.min(Math.max(panel.width,316),innerWidth)+'px';saved.style.width=el.style.width;const inkHeight=tools.hidden?0:tools.offsetHeight+6;const toolHeight=inkHeight+(saved.hidden?0:saved.offsetHeight+6);
 panelLayout?.setBottomInset(toolHeight+(el.hidden?0:el.offsetHeight+6));panel=$('panel').getBoundingClientRect();
 tools.style.left=Math.max(0,Math.min(panel.left,innerWidth-tools.offsetWidth))+'px';tools.style.top=Math.max(0,Math.min(panel.bottom+6,innerHeight-tools.offsetHeight))+'px';
 saved.style.left=Math.max(0,Math.min(panel.left,innerWidth-saved.offsetWidth))+'px';saved.style.top=Math.max(0,Math.min(panel.bottom+inkHeight+6,innerHeight-saved.offsetHeight))+'px';
 el.style.left=Math.max(0,Math.min(panel.left,innerWidth-el.offsetWidth))+'px';el.style.top=Math.max(0,Math.min(panel.bottom+toolHeight+6,innerHeight-el.offsetHeight))+'px';
}
function offerUndo(note){
 const binding=notesBinding;
 const restore=()=>{
  if(quitting||noteBarrier||!binding||notesBinding!==binding)return;
  trackBoardWork((async()=>{try{if(notesMode.active){await switchNotes(false);if(notesMode.active)return;}await mutateNote(binding.invoke('note_restore',{id:note.id}));hints.clear('undo:'+note.id);hints.clear('restore:'+note.id)}catch(error){if(notesBinding!==binding)return;binding.hints.add('restore:'+note.id);hints.set('restore:'+note.id,{priority:40,text:'撤销未完成：'+error,actionText:'重试',action:restore});}})());
 };
 notesBinding?.hints.add('undo:'+note.id);
 hints.set('undo:'+note.id,{priority:30,text:'便签已删除',actionText:'撤销',dismissible:true,action:restore});
}
function notice(text){clearTimeout(noticeTimer);$('notice').textContent=text;$('notice').hidden=false;noticeTimer=setTimeout(()=>$('notice').hidden=true,2400)}
function camera(){saveSoon(); $('world').style.transform=`translate(${tx}px,${ty}px) scale(${scale})`;$('zoom-value').textContent=Math.round(scale*100)+'%';$('zoom-out').disabled=scale<=.05;$('zoom-in').disabled=scale>=4;paintImageEdges() }
function zoom(next,x=innerWidth/2,y=innerHeight/2){next=quickgenBoardImageLayout.clampZoom(next);tx=x-(x-tx)*next/scale;ty=y-(y-ty)*next/scale;scale=next;camera()}
function imageSize(item){return quickgenBoardImageLayout.size(resourceDimensions.get(item.resourceId),item.displayScale||1,devicePixelRatio);}
function arrange(fit=false){
 const r=$('dock').getBoundingClientRect(),columns=r.left>440?2:1;scale=1;tx=0;ty=0;
 const maxWidth=Math.max(180,...items.map(item=>imageSize(item).width));
 const x=Math.max(16,r.left>440?r.left-80-columns*(maxWidth+18):r.right+72),y=Math.max(78,r.top-24);
 quickgenBoardImageLayout.arrange(items,imageSize,{x,y,columns});
 if(fit&&items.length){const right=Math.max(...items.map(i=>i.x+imageSize(i).width)),bottom=Math.max(...items.map(i=>i.y+imageSize(i).height));scale=quickgenBoardImageLayout.clampZoom(Math.min(1,(innerWidth-64)/(right-x),(innerHeight-100)/(bottom-y)));tx=(innerWidth-(right-x)*scale)/2-x*scale;ty=(innerHeight-(bottom-y)*scale)/2-y*scale;}
 placed=true;renderImages();camera();
}
function paintImageEdges(){document.querySelectorAll('.board-image').forEach(el=>{const item=items.find(i=>i.id===el.dataset.image);el.style.setProperty('--selection-width',2/(scale*(item?.displayScale||1))+'px');});}

function renderStack(){saveSoon(); $('stack-pictures').replaceChildren();items.slice(-4).forEach((item,index,visible)=>{const img=document.createElement('img');img.className='stack-picture';const offset=index-(visible.length-1)/2;img.dataset.image=item.id;img.draggable=false;img.style.setProperty('--order',index);img.style.setProperty('--x',offset*Math.min(22,100/Math.max(1,visible.length-1))+'px');img.style.setProperty('--y',Math.abs(offset)*3-5+'px');img.style.setProperty('--angle',offset*8+'deg');img.src=item.src;img.alt='';$('stack-pictures').append(img)});$('stack').classList.toggle('empty',!items.length);$('stack').setAttribute('aria-label','打开图片画板，'+items.length+'张图片') }
function hoverStack(e){
 if(gesture)return;const pictures=[...$('stack-pictures').children];if(!pictures.length)return;
 const r=$('stack').getBoundingClientRect(),ratio=Math.max(0,Math.min(.999,(e.clientX-r.left)/r.width));
 const index=Math.floor(ratio*pictures.length);stackHovered=pictures[index].dataset.image;
 pictures.forEach((n,i)=>n.classList.toggle('lifted',i===index));
}
$('stack').onpointermove=hoverStack;
$('stack').onpointerleave=()=>{if(gesture?.source==='stack')return;stackHovered=null;document.querySelectorAll('.stack-picture').forEach(n=>n.classList.remove('lifted'))};
$('stack').onpointerdown=e=>{if(e.button!==0)return;hoverStack(e);const item=items.find(i=>i.id===stackHovered);if(!item)return;if(!placed)arrange();startDrag(e,item,$('stack'),'stack')};
function renderImages(){
 $('world').replaceChildren();items.forEach(item=>{
  const el=document.createElement('div'),media=resourceDimensions.get(item.resourceId),bounds=quickgenBoardImageLayout.size(media,1,devicePixelRatio);
  el.className='board-image'+(item.result?' simulated-result':'');el.tabIndex=0;
  el.title=item.name+(media?.width?' · '+media.width+' × '+media.height+' px':'')+' · 按住 Ctrl 拖出原图';
  el.dataset.image=item.id;el.setAttribute('aria-label',item.name+'，可拖动到能力卡片');
  el.style.translate=`${item.x}px ${item.y}px`;el.style.width=bounds.width+'px';el.style.height=bounds.height+'px';el.style.transform=`scale(${item.displayScale||1})`;el.style.transformOrigin='0 0';
  const figure=document.createElement('figure'),img=document.createElement('img');img.onload=()=>navigation?.schedule();img.src=item.src;img.alt=item.name;img.draggable=false;figure.append(img);el.append(figure);
  el.ondblclick=e=>{if(e.ctrlKey||e.altKey||e.shiftKey)return;e.preventDefault();cancelGesture();navigation?.focus(item.id);};el.onpointerdown=e=>startDrag(e,item,el);el.onfocus=()=>{if(!selection.has(item.id))selectImage(item.id)};el.classList.toggle('selected',selection.has(item.id));el.classList.toggle('current-image',selected===item.id);
  el.onkeydown=e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();item.x+=(e.key==='ArrowRight'?12:e.key==='ArrowLeft'?-12:0);item.y+=(e.key==='ArrowDown'?12:e.key==='ArrowUp'?-12:0);el.style.translate=`${item.x}px ${item.y}px`}};$('world').append(el);
 });renderPresetNodes();paintImageEdges();renderJobs();paintDesktopPeek();
}

async function placePreset(preset,x,y){
 const id='node-'+crypto.randomUUID();
 await persistDurable();
 const saved=await sceneClient.enqueue(async()=>{
  for(let attempt=0;attempt<3;attempt++){
   try{
    const scene=await invoke('scene_place_preset',{id,preset,x,y,revision:sceneClient.current.revision});
    sceneClient.current=scene;
    return scene;
   }catch(error){
    if(!String(error).includes('scene_version_conflict'))throw error;
    sceneClient.current=await invoke('scene_snapshot');
   }
  }
  throw Error('画板持续变化，请重新放置');
 });
 const node=saved.presetNodes.find(row=>row.id===id);
 if(!node||presetNodes.some(row=>row.id===id))return;
 presetNodes.push(structuredClone(node));
 renderPresetNodes();
}
let wireDrag=null,wireFrame=0;
function removeOwnerEdges(owner){
 for(let i=flowEdges.length-1;i>=0;i--)if(flowEdges[i].from.owner===owner||flowEdges[i].to.owner===owner)flowEdges.splice(i,1);
}
async function changeWire(previous,next){
 await persistDurable();
 await sceneClient.mutate(scene=>{
  const edges=scene.flowEdges??=[];
  if(previous){
   const at=edges.findIndex(edge=>edge.id===previous.id);
   if(at<0||JSON.stringify(edges[at].from)!==JSON.stringify(previous.from)||JSON.stringify(edges[at].to)!==JSON.stringify(previous.to))throw Error('连线已变化，请重新选择');
   edges.splice(at,1);
  }
  if(next)edges.push(next);
 });
 if(previous){const at=flowEdges.findIndex(edge=>edge.id===previous.id);if(at>=0)flowEdges.splice(at,1);}
 if(next)flowEdges.push(next);
 scheduleWires();
}
function editWire(previous,next){
 trackBoardWork(changeWire(previous,next).catch(error=>notice('接线未保存：'+String(error))));
}
function scheduleWires(){
 if(!wireFrame)wireFrame=requestAnimationFrame(()=>{wireFrame=0;drawWires();});
}
function drawWires(){
 const world=$('world'),ns='http://www.w3.org/2000/svg';
 let svg=world.querySelector('.flow-wires');
 if(!svg){svg=document.createElementNS(ns,'svg');svg.classList.add('flow-wires');world.prepend(svg);}
 let front=world.querySelector('.flow-wires-front');
 if(!front){
  front=document.createElementNS(ns,'svg');front.classList.add('flow-wires-front');
  front.setAttribute('aria-hidden','true');world.append(front);
 }
 svg.replaceChildren();front.replaceChildren();
 const activeNode=world.querySelector('.flow-node[aria-expanded=true],.flow-node:focus-within')?.dataset.node;
 const ports=new Map();
 for(const port of world.querySelectorAll('.flow-port')){
  const r=port.getBoundingClientRect(),key=JSON.stringify([port.dataset.owner,port.dataset.direction,port.dataset.role]);
  ports.set(key,{x:(r.left+r.width/2-tx)/scale,y:(r.top+r.height/2-ty)/scale});
 }
 function path(a,b,edge){
  if(!a||!b)return;
  const curve=document.createElementNS(ns,'path'),bend=Math.max(32,Math.abs(b.x-a.x)/2);
  curve.setAttribute('d',`M ${a.x} ${a.y} C ${a.x+bend} ${a.y}, ${b.x-bend} ${b.y}, ${b.x} ${b.y}`);
  if(edge){curve.dataset.edge=edge.id;curve.onpointerdown=e=>e.stopPropagation();curve.oncontextmenu=e=>{e.preventDefault();editWire(edge,null);};}
  svg.append(curve);
  if(!edge||edge.from.owner===activeNode||edge.to.owner===activeNode||(!activeNode&&(selection.has(edge.from.owner)||selection.has(edge.to.owner)))){
   // Keep hit testing on the original wire and on the objects under this visual copy.
   const overlay=document.createElementNS(ns,'path');
   overlay.setAttribute('d',curve.getAttribute('d'));front.append(overlay);
  }
 }
 for(const edge of flowEdges)path(ports.get(JSON.stringify([edge.from.owner,'out',edge.from.role])),ports.get(JSON.stringify([edge.to.owner,'in',edge.to.role])),edge);
 if(wireDrag)path(ports.get(JSON.stringify([wireDrag.from.owner,'out',wireDrag.from.role])),wireDrag.point,null);
}
function addFlowPort(el,owner,direction,spec,index,total){
 const port=document.createElement('button');
 port.type='button';port.className='flow-port';Object.assign(port.dataset,{owner,role:spec.role,direction});
 port.style.top=(100*(index+1)/(total+1))+'%';
 port.title=(direction==='out'?'拖出连线':'连接输入')+' · '+spec.role;
 port.setAttribute('aria-label',port.title);
 port.onpointerdown=e=>{
  e.stopPropagation();
  if(direction!=='out'||e.button!==0||wireDrag||passthrough)return;
  e.preventDefault();
  wireDrag={port,id:e.pointerId,from:{owner,role:spec.role},point:{x:(e.clientX-tx)/scale,y:(e.clientY-ty)/scale}};
  scheduleWires();
 };
 if(spec.max!==undefined)port.dataset.max=String(spec.max);
 if(direction==='in'){
  const attached=()=>flowEdges.filter(edge=>edge.to.owner===owner&&edge.to.role===spec.role);
  const disconnect=e=>{
   const edges=attached();
   if(edges.length!==1)return;
   e.preventDefault();e.stopPropagation();editWire(edges[0],null);
  };
  port.onfocus=port.onpointerenter=()=>{port.title=(attached().length===1?'右键或 Delete 断开输入':'连接输入')+' · '+spec.role;};
  port.oncontextmenu=disconnect;
  port.onkeydown=e=>{if(e.key==='Delete')disconnect(e);};
 }

 el.append(port);
}
document.addEventListener('pointermove',e=>{
  if(!wireDrag||wireDrag.id!==e.pointerId)return;
  wireDrag.point={x:(e.clientX-tx)/scale,y:(e.clientY-ty)/scale};scheduleWires();
},true);
document.addEventListener('pointerup',e=>{
  if(!wireDrag||wireDrag.id!==e.pointerId)return;
  const from=wireDrag.from;wireDrag=null;scheduleWires();
  const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('.flow-port[data-direction="in"]');
  if(!hit)return;
  const to={owner:hit.dataset.owner,role:hit.dataset.role};
  const previous=hit.dataset.max==='1'?flowEdges.find(edge=>edge.to.owner===to.owner&&edge.to.role===to.role):null;
  if(previous?.from.owner===from.owner&&previous.from.role===from.role)return;
  editWire(previous,{id:previous?.id||'wire-'+crypto.randomUUID(),from,to});
},true);
function cancelWire(){if(wireDrag){wireDrag=null;scheduleWires();}}
window.addEventListener('blur',cancelWire);
document.addEventListener('pointercancel',e=>{if(wireDrag?.id===e.pointerId)cancelWire();},true);
document.addEventListener('keydown',e=>{if(wireDrag&&e.key==='Escape'){cancelWire();e.preventDefault();e.stopImmediatePropagation();}},true);
for(const event of ['focusin','focusout'])$('world').addEventListener(event,scheduleWires);
const nodeDetails=quickgenNodeDetails.mount({onChange:scheduleWires,world:$('world'),camera:()=>({scale,tx,ty}),read:(node,id)=>invoke('node_reference_preview',{node,id})});
let nodeDrag=null;
function finishNodeDrag(event,commit){
 const drag=nodeDrag;
 if(!drag||(event?.pointerId!==undefined&&drag.id!==event.pointerId))return;
 nodeDrag=null;
 if(commit&&drag.moved){
  drag.node.x+=(event.clientX-drag.left)/scale;
  drag.node.y+=(event.clientY-drag.top)/scale;
  saveSoon();
 }
 if(commit&&!drag.moved&&drag.el.contains(document.elementFromPoint(event.clientX,event.clientY)))nodeDetails.show(drag.node,drag.el);
 drag.el.style.translate=drag.node.x+'px '+drag.node.y+'px';
 scheduleWires();
}
document.addEventListener('pointermove',e=>{
 if(!nodeDrag||nodeDrag.id!==e.pointerId)return;
 const dx=e.clientX-nodeDrag.left,dy=e.clientY-nodeDrag.top;
 if(!nodeDrag.moved&&Math.hypot(dx,dy)<=4)return;
 if(!nodeDrag.moved)nodeDetails.close();
 nodeDrag.moved=true;
 nodeDrag.el.style.translate=(nodeDrag.node.x+dx/scale)+'px '+(nodeDrag.node.y+dy/scale)+'px';
 scheduleWires();
},true);
document.addEventListener('pointerup',e=>finishNodeDrag(e,true),true);
document.addEventListener('pointercancel',e=>finishNodeDrag(e,false),true);
window.addEventListener('blur',()=>finishNodeDrag(null,false));
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&nodeDrag){finishNodeDrag(null,false);e.preventDefault();e.stopImmediatePropagation();}},true);
function renderPresetNodes(){
 nodeDetails.close();
 const world=$('world');
 world.querySelectorAll('.flow-node').forEach(el=>el.remove());
 for(const node of presetNodes){
  const el=document.createElement('div'),image=document.createElement('img'),label=document.createElement('span');
  el.className='flow-node ability';el.tabIndex=0;el.setAttribute('role','group');el.setAttribute('aria-expanded','false');el.dataset.node=node.id;
  const snapshot=node.snapshot;
  label.textContent=snapshot.name;image.alt='';image.draggable=false;
  image.src=src(presets.some(([id])=>id===snapshot.coverPreset)?snapshot.coverPreset:'clay');
  if(snapshot.coverResourceId)imageSource(snapshot.coverResourceId).then(url=>{image.src=url;}).catch(error=>notice('封面读取失败：'+String(error)));
  el.append(image,label);
  for(const [key,direction] of [["inputs","in"],["outputs","out"]])snapshot[key].forEach((spec,index,all)=>addFlowPort(el,node.id,direction,spec,index,all.length));
  el.style.translate=node.x+'px '+node.y+'px';
  el.onpointerdown=e=>{
   if(e.button!==0||spaceHeld||nodeDrag||passthrough)return;
   e.preventDefault();e.stopPropagation();el.focus({preventScroll:true});
   nodeDrag={id:e.pointerId,el,node,left:e.clientX,top:e.clientY};
  };
  el.onkeydown=e=>{
   if(e.target===el&&['Enter',' '].includes(e.key)){e.preventDefault();e.stopPropagation();nodeDetails.show(node,el);return;}
   if(e.target===el&&e.key==='Escape'){e.preventDefault();e.stopPropagation();nodeDetails.close();return;}
   if(e.key!=='Delete'||e.target!==el)return;
   e.preventDefault();e.stopPropagation();
   removeOwnerEdges(node.id);presetNodes.splice(presetNodes.indexOf(node),1);renderPresetNodes();saveSoon();
  };
  world.append(el);
 }
 for(const el of world.querySelectorAll('.board-image')){
  if(!presetNodes.some(node=>node.snapshot.inputs.length)){el.querySelector('.flow-port')?.remove();continue;}
  if(!el.querySelector('.flow-port'))addFlowPort(el,el.dataset.image,'out',{role:'image'},0,1);
 }
 scheduleWires();
}

function centerOutline(animate=false){
 if(!open||!selected)return;const rail=$('outline'),thumb=[...rail.querySelectorAll('.outline-thumb')].find(n=>n.dataset.image===selected);if(!thumb)return;
 rail.style.setProperty('--edge-pad',Math.max(0,(rail.clientHeight-34)/2)+'px');
 const r=rail.getBoundingClientRect(),t=thumb.getBoundingClientRect();rail.scrollTo({top:rail.scrollTop+t.top+t.height/2-r.top-r.height/2,behavior:animate&&!reduced?'smooth':'instant'});
}
function paintSelection(){scheduleWires();navigation?.schedule();document.querySelectorAll('.board-image,.outline-thumb').forEach(n=>{const active=selection.has(n.dataset.image);n.classList.toggle('selected',active);if(n.classList.contains('board-image'))n.classList.toggle('current-image',active&&selected===n.dataset.image);if(n.classList.contains('outline-thumb'))n.setAttribute('aria-pressed',String(active))})}
function selectImage(id,center=true){selected=id;selection.clear();if(id)selection.add(id);paintSelection();if(center)centerOutline(true)}
function renderOutline(){const list=$('outline-list');list.replaceChildren();[...items].sort((a,b)=>b.addedAt-a.addedAt||b.order-a.order).forEach(item=>{const thumb=document.createElement('button');thumb.className='outline-thumb';thumb.dataset.image=item.id;thumb.dataset.addedAt=String(item.addedAt);thumb.setAttribute('aria-label','大纲：'+item.name);thumb.setAttribute('aria-pressed',String(selected===item.id));const img=document.createElement('img');img.src=item.src;img.alt='';img.draggable=false;thumb.append(img);thumb.onpointerdown=e=>startDrag(e,item,thumb,'outline');thumb.onclick=()=>selectImage(item.id);list.append(thumb)});if(!selected){$('outline').style.setProperty('--edge-pad','0px');$('outline').scrollTop=0}paintSelection();centerOutline()}
new ResizeObserver(()=>{if(open&&!gesture)centerOutline()}).observe($('panel'));
function showCanvas(instant=false){open=true;paintBoardBackground();$('canvas').hidden=false;$('canvas-tools').hidden=false;$('outline').hidden=false;$('stack').setAttribute('aria-expanded','true');if(!placed)arrange();renderOutline();if(!reduced&&!instant)$('canvas').animate([{opacity:0},{opacity:1}],{duration:180,easing:'ease-out'});camera()}
function hideCanvas(){nodeDetails.close();setPassThrough(false);cancelGesture();open=false;$('canvas').hidden=true;$('canvas-tools').hidden=true;$('outline').hidden=true;$('stack').setAttribute('aria-expanded','false');saveSoon()}
function setPassThrough(value,instant=false){
 if(value)nodeDetails.close();
 panelLayout?.cancel();
 clearDesktopPeek();
 passthrough=Boolean(value&&open);cancelGesture();spaceHeld=false;$('canvas').classList.remove('pan-ready');document.body.classList.toggle('desktop-mode',passthrough);$('canvas').inert=false;$('outline').inert=passthrough;
 
 $('canvas-mode').setAttribute('aria-pressed',String(passthrough));$('canvas-mode').setAttribute('aria-label',passthrough?'恢复画板操作模式':'切换桌面穿透模式');$('canvas-mode').innerHTML=icon(passthrough?'panel-top':'monitor');
 $('outline').hidden=passthrough||!open;setPanelVisible(!passthrough||pinned,instant);
 saveSoon();
}
$('canvas-mode').onclick=()=>setPassThrough(!passthrough);

function paintBoardBackground(){document.body.dataset.boardBackground=boardBackground;}
async function runShortcut(action){
 
 if(shortcutBusy||quitting||noteBarrier||outboundDragging||!storageReady)return;shortcutBusy=true;
 try{
  if(action==='ink'){await switchInk(!inkTools?.active);return;}
  if(action==='note'||action==='board'){
   if(action==='note'&&inkTools?.active){await switchInk(false);if(inkTools?.active)return;}
   if(notesMode.active){await switchNotes(false);if(notesMode.active)return;}
   if(action==='note'){await syncNative();await invoke('note_focus_recent');return;}
   if(open)hideCanvas();else{await restorePanel(true);showCanvas(true);}await syncNative();return;
  }
  if(!open||notesMode.active||inkTools?.active)return;
  if(action==='preview')setPassThrough(!passthrough,true);
  else if(['gray','white','black'].includes(action)){boardBackground=action;paintBoardBackground();setPassThrough(false,true);}
  await syncNative();
 }catch(error){hints.set('shortcut-error',{priority:30,text:'快捷键操作未完成：'+String(error),dismissible:true});}
 finally{shortcutBusy=false;}
}

function paintDesktopPeek(){for(const el of document.querySelectorAll('#world .board-image')){const hit=false;if(el.classList.contains('desktop-peek')!==hit)el.classList.toggle('desktop-peek',hit)}}
function clearDesktopPeek(){desktopPeekIds.clear();paintDesktopPeek()}
function setPanelVisible(visible,instant=false){if(!panelMotion){$('dock').hidden=!visible;$('notch').hidden=visible;return Promise.resolve(true)}if(visible===panelMotion.visible&&!panelMotion.active)return Promise.resolve(true);if(visible)dropGate.opening();else dropGate.closed();return panelMotion.set(visible,instant).then(done=>{if(done&&visible)dropGate.expanded();return done})}
function restorePanel(instant=false){return setPanelVisible(true,instant)}
function collapse(instant=false){hideCanvas();setPanelVisible(false,instant);syncNativeSoon()}
function targetAt(x,y){return [...cards.values()].find(card=>{if(card.ability.generationType==="text-to-image")return false;const r=card.el.getBoundingClientRect();return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom})}
function highlight(card){cards.forEach(c=>c.el.classList.toggle('target',c===card))}
function freeResultPosition(input){
 const occupied=[...items,...jobs.filter(j=>j.state!=='done')],size=imageSize(input),panel=$('dock').getBoundingClientRect();
 const overlaps=(a,b)=>a.x<b.x+b.width+10&&a.x+a.width+10>b.x&&a.y<b.y+b.height+10&&a.y+a.height+10>b.y;
 for(let ring=1;ring<60;ring++)for(const [dx,dy]of [[-(size.width+18)*ring,0],[(size.width+18)*ring,0],[0,(size.height+18)*ring],[0,-(size.height+18)*ring]]){
  const candidate={x:input.x+dx,y:input.y+dy,...size};if(overlaps({x:candidate.x*scale+tx,y:candidate.y*scale+ty,width:size.width*scale,height:size.height*scale},{x:panel.left-64,y:panel.top-80,width:panel.width+64,height:panel.height+120}))continue;
  if(!occupied.some(item=>overlaps(candidate,{x:item.x,y:item.y,...(item.resourceId?imageSize(item):{width:180,height:144})})))return{x:candidate.x,y:candidate.y};
 }return{x:input.x-size.width-18,y:input.y};
}
function jobIsMock(j){return taskMirror.tasks.get(j.hostTaskId)?.request.capability.connection_id==='internal-mock';}
function jobSaveFailed(j){
 const work=taskMirror.imageWork,task=taskMirror.tasks.get(j.hostTaskId);
 return !!(work?.save_failed&&task&&work.task_id===task.id&&work.attempt===task.attempt&&work.event_version===task.event_version);
}
function jobStatus(j){
 if(jobSaveFailed(j)||j.failure?.stage==='archive')return '结果保存失败';
 if(j.admissionError)return '提交失败';
 return ({failed:jobIsMock(j)?'模拟失败':'生成失败',interrupted:'已中断',cancelled:'已取消',running:jobIsMock(j)?'模拟生成中…':'生成中…',finalizing:'保存结果中…',queued:'等待生成'})[j.state];
}
function renderJobs(){saveSoon();renderedImageWork=JSON.stringify(taskMirror.imageWork||null);
 document.querySelectorAll('.generation-job').forEach(n=>n.remove());
 for(const j of jobs.filter(j=>j.state!=='done'&&!j.hidden)){
 const el=document.createElement('div');el.className='generation-job '+j.state+(j.failure||jobSaveFailed(j)?' failed':'');el.dataset.job=j.id;el.style.left=j.x+'px';el.style.top=j.y+'px';el.setAttribute('role','status');
 const name=document.createElement('strong');name.textContent=j.input.name+' · '+j.card.name;
 const status=document.createElement('span');const actions=document.createElement('div');actions.className='job-actions';status.textContent=jobStatus(j);el.append(name,status);
 if(j.failure){const error=document.createElement('span');error.className='job-error';error.textContent=j.failure.message;error.title=j.failure.message;el.append(error)}
 if(j.state==='finalizing'&&j.failure?.stage==='archive'){const retry=document.createElement('button');retry.textContent='重试保存';retry.setAttribute('aria-label','重试保存 '+j.input.name);retry.onclick=()=>durableAction(j,'retry_archive');actions.append(retry)}
 if(['failed','interrupted','cancelled'].includes(j.state)){const retry=document.createElement('button');retry.textContent='重试';retry.setAttribute('aria-label','重试 '+j.input.name);retry.onclick=()=>durableAction(j,'retry');actions.append(retry)}
 const action=document.createElement('button');const cancellable=j.state==='queued';action.textContent=cancellable?'取消':'隐藏';action.title=cancellable?'取消尚未执行的任务':'仅隐藏任务卡片；不取消执行，不删除结果';action.setAttribute('aria-label',action.textContent+'任务 '+j.input.name);action.onclick=()=>{if(cancellable)durableAction(j,'cancel');else{j.hidden=true;saveScene();renderJobs()}};actions.append(action);el.append(actions);
 el.onpointerdown=e=>e.stopPropagation();$('world').append(el);
 }
 const pending=jobs.filter(j=>(j.state==='running'||j.state==='queued')&&!jobSaveFailed(j)).length,failed=jobs.filter(j=>j.state==='failed'||j.failure?.stage==='archive'||jobSaveFailed(j)).length;
 $('receipt-show').hidden=!jobs.some(j=>j.hidden&&j.state!=='done');
 if(!jobs.length)hints.clear('tasks');
 if(jobs.length){$('receipt').hidden=false;$('receipt-name').textContent=pending?pending+' 张处理中':failed?failed+' 张失败':jobs.some(j=>j.state!=='done')?'有未完成任务':'全部完成';$('receipt').querySelector('span').textContent=(jobs.every(jobIsMock)?'逐张模拟':'逐张处理')+' · '+jobs.filter(j=>j.state==='done').length+' 张完成';const thumb=$('receipt-image'),src=jobs.at(-1).input.src;thumb.hidden=!src;if(src)thumb.src=src;else thumb.removeAttribute('src');hints.set('tasks',{priority:10});}
}
function createBatch(inputs,card,fields,failFirst=false){
 const added=[],batchId=crypto.randomUUID();
 for(const input of inputs){
  for(let copy=0;copy<(card.ability?.outputCount||1);copy++){
   const job={id:++jobId,submissionId:crypto.randomUUID(),batchId,input:{...input},card,state:'queued',fail:failFirst&&!added.length,...fields,...freeResultPosition(input)};
   added.push(job);jobs.push(job);
  }
 }
 renderJobs();return added;
}
function simulate(inputs,card){
 if(!storageReady){notice('画板尚未恢复，无法提交任务');return;}
 const failFirst=$('simulate-failure').checked;$('simulate-failure').checked=false;
 const added=createBatch(inputs,card,{},failFirst);
 trackBoardWork((async()=>{for(const job of added){try{await submitDurable(job)}catch(error){notice(String(error));renderJobs()}}await syncDurableTasks();})());
}
async function dragOut(item){
 if(outboundDragging||notesMode.active||quitting||!item.resourceId)return;
 outboundDragging=true;cancelGesture();
 try{await invoke('resource_drag_out',{id:item.resourceId});hints.clear('drag-output');}
 catch(error){hints.set('drag-output',{priority:20,text:'拖出未完成：'+String(error)});}
 finally{outboundDragging=false;syncNativeSoon();}
}
function startDrag(e,item,el,source='canvas'){
 if(e.button===0&&e.ctrlKey&&!e.altKey&&!e.shiftKey&&source==='canvas'&&!e.target.closest('button')){e.preventDefault();e.stopPropagation();trackBoardWork(dragOut(item));return;}

 if(e.button!==0||spaceHeld||(source==='canvas'&&e.target.closest('button')))return;e.stopPropagation();e.preventDefault();if(source==='stack')suppressStackClick=false;
 if(passthrough&&source==='canvas')selectImage(item.id,false);
 if(source==='canvas'&&selection.has(item.id)){selected=item.id;paintSelection();centerOutline(true)}else selectImage(item.id,source==='canvas');el.focus({preventScroll:true});el.setPointerCapture(e.pointerId);
 gesture={type:'image',source,item,el,id:e.pointerId,x:e.clientX,y:e.clientY,ix:item.x,iy:item.y,moved:false,members:(source==='canvas'?items.filter(i=>selection.has(i.id)):[item]).map(i=>({item:i,x:i.x,y:i.y,el:[...document.querySelectorAll('.board-image')].find(n=>n.dataset.image===i.id)}))};syncNativeSoon();
}
function moveGroup(g,dx=0,dy=0){if(flowEdges.length)scheduleWires();navigation?.schedule();for(const m of g.members){m.item.x=m.x+dx;m.item.y=m.y+dy;m.el.style.translate=`${m.item.x}px ${m.item.y}px`}}
function cleanDrag(){marquee.hidden=true;if(gesture?.type==='image'){gesture.el.classList.remove('dragging');gesture.el.style.opacity='';gesture.members.forEach(m=>{m.el.classList.remove('dragging');m.el.style.opacity=''})}gesture=null;ghost?.remove();ghost=null;highlight(null);$('canvas').classList.remove('panning');syncNativeSoon()}
function cancelGesture(){if(gesture?.type==='select'){selection.clear();gesture.before.forEach(id=>selection.add(id));selected=gesture.previous;paintSelection();}if(gesture?.type==='image'&&gesture.source==='canvas'){moveGroup(gesture)}cleanDrag()}
// Keep the stack-to-preset corridor internal. Outside this envelope a held
// drag becomes a Windows file copy, using the same guarded export as Ctrl-drag.
function exportStackOutside(e){
 const g=gesture;if(g?.type!=='image'||g.source!=='stack'||!(e.buttons&1)||!g.item.resourceId||outboundDragging||notesMode.active||passthrough||quitting)return false;
 const a=$('stack').getBoundingClientRect(),b=$('panel').getBoundingClientRect(),pad=12;
 if(e.clientX>=Math.min(a.left,b.left)-pad&&e.clientX<=Math.max(a.right,b.right)+pad&&e.clientY>=Math.min(a.top,b.top)-pad&&e.clientY<=Math.max(a.bottom,b.bottom)+pad)return false;
 suppressStackClick=true;
 if(g.el.hasPointerCapture(g.id))g.el.releasePointerCapture(g.id);
 trackBoardWork(dragOut(g.item));return true;
}
 document.addEventListener('pointermove',e=>{
 if(!gesture)return;const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
 if(gesture.type==='select'){
 const left=Math.min(e.clientX,gesture.x),top=Math.min(e.clientY,gesture.y),right=Math.max(e.clientX,gesture.x),bottom=Math.max(e.clientY,gesture.y);
 if(Math.hypot(dx,dy)<4&&!gesture.moved)return;gesture.moved=true;marquee.hidden=false;Object.assign(marquee.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
 selection.clear();if(gesture.additive)gesture.before.forEach(id=>selection.add(id));document.querySelectorAll('.board-image').forEach(n=>{const r=n.querySelector('figure').getBoundingClientRect();if(r.right>left&&r.left<right&&r.bottom>top&&r.top<bottom)selection.add(n.dataset.image)});selected=[...selection].at(-1)||null;paintSelection();return;
 }
 if(gesture.type==='pan'){tx=gesture.tx+dx;ty=gesture.ty+dy;camera();return}
 if(!gesture.moved&&Math.hypot(dx,dy)<4)return;
 if(exportStackOutside(e))return;
 if(!gesture.moved){gesture.moved=true;gesture.el.classList.add('dragging');ghost=document.createElement('img');ghost.className='drag-ghost';ghost.src=gesture.item.src;document.body.append(ghost)}
 const target=targetAt(e.clientX,e.clientY);highlight(target);ghost.hidden=gesture.source==='canvas'&&!target;ghost.style.left=e.clientX+'px';ghost.style.top=e.clientY+'px';gesture.el.style.opacity=target?'.35':'';
 if(gesture.source==='canvas'){moveGroup(gesture,dx/scale,dy/scale);gesture.members.forEach(m=>{m.el.classList.add('dragging');m.el.style.opacity=target?'.35':''})}
 });
 document.addEventListener('pointerup',e=>{
 if(!gesture)return;const g=gesture;
 if(g.source==='stack'&&g.moved)suppressStackClick=true;
 if(g.type==='image'){const card=targetAt(e.clientX,e.clientY);if(card&&g.moved){if(g.source==='canvas'){moveGroup(g)}simulate(g.members.map(m=>m.item),card)}}
 cleanDrag();if(g.type==='image'||g.type==='select')centerOutline(true);
 });document.addEventListener('pointercancel',cancelGesture);
$('canvas').onpointerdown=e=>{
 if(passthrough)return;
 const pan=e.button===1||(e.button===0&&spaceHeld);
 if(!pan&&(e.button!==0||e.target.closest('.board-image,.generation-job')))return;e.preventDefault();
 if(pan){gesture={type:'pan',x:e.clientX,y:e.clientY,tx,ty};$('canvas').classList.add('panning')}
 else{gesture={type:'select',x:e.clientX,y:e.clientY,before:[...selection],previous:selected,additive:e.shiftKey,moved:false};if(!e.shiftKey){selection.clear();selected=null;paintSelection()}const focused=document.activeElement;if(focused?.closest('.board-image'))focused.blur()}
 $('canvas').setPointerCapture(e.pointerId);
};
 document.addEventListener('keydown',e=>{if(e.code==='Space'&&open&&!passthrough&&!e.target.closest('input,textarea')){e.preventDefault();spaceHeld=true;$('canvas').classList.add('pan-ready')}});
 document.addEventListener('keyup',e=>{if(e.code==='Space'){spaceHeld=false;$('canvas').classList.remove('pan-ready')}});
 window.addEventListener('blur',()=>{spaceHeld=false;$('canvas').classList.remove('pan-ready');cancelGesture()});
$('canvas').addEventListener('wheel',e=>{
 e.preventDefault();if(gesture)return;
 if(passthrough){const el=e.target.closest('.board-image'),item=items.find(i=>i.id===el?.dataset.image);if(!item)return;
  const before=item.displayScale||1,next=quickgenBoardImageLayout.clampZoom(before*Math.exp(-e.deltaY*.0015));
  const x=(e.clientX-tx)/scale,y=(e.clientY-ty)/scale;item.x=x-(x-item.x)*next/before;item.y=y-(y-item.y)*next/before;item.displayScale=next;
  el.style.translate=`${item.x}px ${item.y}px`;el.style.transform=`scale(${next})`;paintImageEdges();saveSoon();return;
 }zoom(scale*Math.exp(-e.deltaY*.0015),e.clientX,e.clientY);
},{passive:false});
$('stack').onclick=()=>{if(inkTools?.active){trackBoardWork(switchInk(false).then(()=>{if(!inkTools?.active)showCanvas()})).catch(()=>{});return;}if(notesMode.active)return;if(suppressStackClick){suppressStackClick=false;return}open?hideCanvas():showCanvas()};$('canvas-close').onclick=hideCanvas;$('zoom-in').onclick=()=>zoom(scale*1.2);$('zoom-out').onclick=()=>zoom(scale/1.2);$('zoom-value').onclick=()=>zoom(1);$('fit').onclick=()=>arrange(true);
$('pin').onclick=()=>{pinned=!pinned;$('pin').setAttribute('aria-pressed',String(pinned));$('pin').setAttribute('aria-label',pinned?'取消常驻面板':'常驻面板');if(passthrough)setPassThrough(true)};$('notch').onclick=()=>{restorePanel();if(passthrough)setPassThrough(false)};
$('theme').onclick=async()=>{const next=document.body.classList.contains('light')?'dark':'light';try{await invoke('save_config',{section:'theme',value:next});applyTheme(next)}catch(e){notice(String(e))}};
$('desktop').onpointerdown=()=>{if(!pinned&&!open)collapse()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(gesture){cancelGesture();return}if(open){hideCanvas();$('stack').focus()}else if(!pinned)collapse(true)}});
const noteMutations=new Set();
function mutateNote(work){noteMutations.add(work);work.finally(()=>noteMutations.delete(work)).catch(()=>{});return trackBoardWork(work);}
let overviewRefresh=0;
let overviewView,notesMode={active:false},notesGeneration=0;
let notesAssets=[],notesChanges=Promise.resolve();
function closeNotesOverview(){
 overviewView?.close();overviewView=null;notesMode.active=false;
 const layer=$('notes-overview');layer.hidden=true;delete layer.dataset.rendered;
 document.body.classList.remove('notes-overview-mode');$('notes-entry').setAttribute('aria-expanded','false');syncNativeSoon();
}
function mountNotesOverview(){
 const binding=notesBinding;
 const invoke=(command,args)=>binding.invoke(command,args);
 notesMode={active:false,async set(value){
  if(value===notesMode.active)return;
  if(!value){await invoke('notes_present',{overview:false});await invoke('notes_release');closeNotesOverview();return;}
  const live=async()=>(await invoke('notes_list')).filter(n=>!n.deleted);
  const empty=()=>hints.set('notes-empty',{priority:20,text:'右键便签按钮，新建便签',dismissible:true});
  if(!(await live()).length){empty();return;}
  try{
   await invoke('notes_flush');const notes=await live();if(!notes.length){await invoke('notes_release');empty();return;}
   await invoke('notes_present',{overview:true});
   const layer=$('notes-overview');layer.hidden=false;
   overviewView=await quickgenPanelFrame(layer,'notes',notesGeneration,async(method,args)=>{
    if(method!=='resident'||!notesMode.active||quitting||noteBarrier)throw Error('便签总览动作不可用');
    return mutateNote((async()=>{await invoke('note_set_resident',{id:args.id,resident:args.resident});await refreshNotesOverview();})());
   },message=>{
    if(message.event==='close')trackBoardWork(switchNotes(false));
    if(message.event==='error')notice(String(message.text));
   });
   layer.dataset.rendered=await overviewView.call('render',{notes,reset:true});
   notesMode.active=true;document.body.classList.add('notes-overview-mode');$('notes-entry').setAttribute('aria-expanded','true');syncNativeSoon();
  }catch(error){
   try{await invoke('notes_present',{overview:false});await invoke('notes_release');closeNotesOverview();}
   catch(recovery){if(notesBinding!==binding)throw error;notesMode.active=true;throw Error(String(error)+'；恢复窗口失败：'+recovery);}
   throw error;
  }
 }};
}
async function mountPanelStyles(id,generation,assets){
 const model=await invoke('tools_panel_styles',{id,generation});
 const node=document.createElement('style');node.textContent=model.css;assets.push(node);document.head.append(node);return model;
}
// Only operations supplied by this tool adapter can be invoked by its verified package.
function bindPanelContext(entry,recipe,operations,signal){
 const steps=recipe.steps;
 if(!Array.isArray(steps)||!steps.length||steps.length>8||new Set(steps).size!==steps.length||
    steps.some(name=>typeof name!=='string'||!Object.hasOwn(operations,name)))throw Error('不支持此工具的右键操作');
 const confirm=recipe.confirm,key='tool-context-'+entry.id;
 if(confirm&&(typeof confirm.message!=='string'||!confirm.message||typeof confirm.accept!=='string'||!confirm.accept))throw Error('工具确认提示无效');
 let busy=false;
 async function execute(){
  if(busy||signal.aborted||quitting||noteBarrier)return;
  hints.clear(key);busy=true;
  try{let result;for(const step of steps){
   if(signal.aborted||quitting||noteBarrier)return;
   result=await operations[step](result);if(result===false)return;
  }}catch(error){notice('工具操作失败：'+String(error));}finally{busy=false;}
 }
 entry.addEventListener('contextmenu',e=>{
  e.preventDefault();e.stopPropagation();
  if(busy||quitting||noteBarrier)return;
  if(confirm)hints.set(key,{priority:40,text:confirm.message,actionText:confirm.accept,dismissible:true,action:()=>trackBoardWork(execute())});
  else trackBoardWork(execute());
 },{signal});
 signal.addEventListener('abort',()=>hints.clear(key),{once:true});
}
async function releaseNotesBinding(){
 const binding=notesBinding;notesBinding=null;
 if(!binding)return;
 binding.events.abort();
 const results=await Promise.allSettled(binding.subscriptions.map(unlisten=>unlisten()));
 for(const key of binding.hints)hints.clear(key);
 const failure=results.find(result=>result.status==='rejected');
 if(failure)throw failure.reason;
}
async function bindNoteEvents(generation,context){
 const binding={generation,events:new AbortController(),subscriptions:[],hints:new Set(['notes-empty','notes-mode-error'])};notesBinding=binding;
 const signal=binding.events.signal;
 const invoke=(command,args)=>{
  if(notesBinding!==binding)return Promise.reject(Error('便签调用已过期'));
  return rawInvoke(command,{...args,toolGeneration:generation});
 };
 binding.invoke=invoke;
 const subscribe=async(name,callback)=>{
  const unlisten=await window.__TAURI__.event.listen(name,event=>{if(notesBinding===binding)callback(event);},{target:{kind:'WebviewWindow',label:'main'}});
  binding.subscriptions.push(unlisten);
 };
bindPanelContext($('notes-entry'),context??{steps:['leaveOverview','createNote','openCreatedNote']},{
 leaveOverview:async()=>{if(notesMode.active)await switchNotes(false);return !notesMode.active;},
 createNote:async()=>{const note=await mutateNote(invoke('note_create'));hints.clear('notes-empty');return note;},
 openCreatedNote:note=>mutateNote(invoke('note_open',{id:note.id}))
},signal);
$('notes-entry').addEventListener('click',()=>{if(quitting||noteBarrier)return;trackBoardWork(switchNotes(!notesMode.active));},{signal});
document.addEventListener('keydown',e=>{if(!notesMode.active)return;if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();trackBoardWork(switchNotes(false));}else if(e.code==='Space')e.stopImmediatePropagation();},{capture:true,signal});
await subscribe('note-changed',e=>{const note=e.payload;if(note.deleted)offerUndo(note);else hints.clear('undo:'+note.id);if(notesMode.active)refreshNotesOverview().catch(error=>notice(String(error)));});
await subscribe('note-save-error',e=>{const {id,error}=e.payload;const key='note-error:'+id;binding.hints.add(key);if(error)hints.set(key,{priority:40,text:'便签保存未完成：'+error,actionText:'查看',action:()=>{if(noteBarrier||quitting)return;trackBoardWork((async()=>{if(notesMode.active){await switchNotes(false);if(notesMode.active)return;}await mutateNote(invoke('note_open',{id}));})().catch(error=>notice(String(error))));}});else hints.clear(key);});
}
async function syncNotesPlugin(){
 const state=await invoke('tools_read'),runtime=state.runtime.notes;
 if(notesGeneration!==(runtime.generation||0)||(!runtime.generation&&notesAssets.length)){
  notesGeneration=0;overviewRefresh++;await releaseNotesBinding();closeNotesOverview();
  notesMode={active:false};overviewView=null;
  const layer=$('notes-overview'),replacement=layer.cloneNode(false);
  const grid=document.createElement('div');grid.className='notes-grid';replacement.append(grid);
  replacement.hidden=true;layer.replaceWith(replacement);
  document.body.classList.remove('notes-overview-mode');
  $('notes-entry').setAttribute('aria-expanded','false');$('notes-entry').hidden=true;
  for(const node of notesAssets)node.remove();
  notesAssets=[];delete window.quickgenNotesOverview;delete window.quickgenNoteAppearance;
  if(runtime.generation){
   try{
   const panel=await mountPanelStyles('notes',runtime.generation,notesAssets);
   await bindNoteEvents(runtime.generation,panel.context);
   mountNotesOverview();
   const restored=await invoke('notes_list');
   for(const note of restored.filter(n=>n.deleted))offerUndo(note);
   for(const note of restored.filter(n=>n.resident&&!n.deleted))await invoke('note_open',{id:note.id});
   notesGeneration=runtime.generation;
   }catch(error){
    await releaseNotesBinding();for(const node of notesAssets)node.remove();notesAssets=[];
    closeNotesOverview();throw error;
   }
  }
 }
 $('notes-entry').hidden=!notesGeneration||!state.tools.notes.entryVisible;
 syncNativeSoon();
 if(runtime.error)throw Error(runtime.error);
}
function refreshNotesPlugin(){
 notesChanges=notesChanges.then(syncNotesPlugin).then(()=>hints.clear('notes-plugin-load')).catch(error=>hints.set('notes-plugin-load',{priority:40,text:'便签加载失败：'+error,actionText:'重试',action:refreshNotesPlugin}));
 return notesChanges;
}
async function refreshNotesOverview(){const sequence=++overviewRefresh;if(!notesMode.active)return;const notes=await invoke('notes_list');if(sequence===overviewRefresh&&notesMode.active)$('notes-overview').dataset.rendered=await overviewView.call('render',{notes:notes.filter(n=>!n.deleted),reset:false});}
async function switchNotes(value){
 const binding=notesBinding;
 if(noteBarrier||quitting||!notesGeneration||!binding)return;
 if(value&&inkTools?.active){await switchInk(false);if(inkTools?.active)return;}
 noteBarrier=true;cancelGesture();
 try{await Promise.allSettled([...noteMutations]);await notesMode.set(value);hints.clear('notes-mode-error');}
 catch(error){if(notesBinding!==binding)return;hints.set('notes-mode-error',{priority:40,text:'便签切换未完成：'+error,actionText:'重试',action:()=>trackBoardWork(switchNotes(value))});}
 finally{noteBarrier=false;}
}
async function switchInk(value){
 if(quitting||noteBarrier||!inkTools)return;
 try{if(value&&notesMode.active){await switchNotes(false);if(notesMode.active)return;}if(value){await syncNative();}await inkTools.set(value);hints.clear('ink-mode-error');}
 catch(error){hints.set('ink-mode-error',{priority:40,text:'画笔切换未完成：'+error,actionText:'重新打开',action:()=>trackBoardWork(switchInk(true))});throw error;}
}
async function clearInk(){if(quitting||noteBarrier||!inkTools)return;try{await inkTools.clear();hints.clear('ink-clear-error');}catch(error){hints.set('ink-clear-error',{priority:40,text:'画笔清空未确认：'+error,actionText:'重试清空',action:()=>trackBoardWork(clearInk())});}}
let inkMount=null,inkChanges=Promise.resolve();
async function unmountInk(){
 const mounted=inkMount;
 inkMount=null;inkTools=null;$('ink-entry').hidden=true;
 if(!mounted)return;
 mounted.events.abort();
 if(mounted.unlisten)await mounted.unlisten();
 if(mounted.channel){mounted.channel.onmessage=()=>{};mounted.channel.cleanupCallback();}
 mounted.controls?.dispose();
 for(const node of mounted.assets)node.remove();
 delete window.quickgenInkTools;delete window.quickgenInkColors;
 syncNativeSoon();
}
async function syncInkPlugin(){
 const state=await invoke('tools_read'),generation=state.runtime.ink.generation;
 panelToolRecords=state.tools;
 syncExternalEntry(state);
 $('panel-bottom-tools').dataset.firstTool=state.tools.ink.order<state.tools.notes.order?'ink':'notes';
 if(!generation){await unmountInk();if(state.runtime.ink.error)throw Error(state.runtime.ink.error);return;}
 if(inkMount?.generation===generation){$('ink-entry').hidden=!state.tools.ink.entryVisible;return;}
 await unmountInk();
 const mounted={generation,assets:[],events:new AbortController()};
 inkMount=mounted;
 try{
  const {options,context}=await mountPanelStyles('ink',generation,mounted.assets);
  const {signal}=mounted.events;
  const call=(command,args)=>{
   if(signal.aborted)return Promise.reject(Error('画笔调用已过期'));
   return invoke(command,{...args,toolGeneration:generation});
  };
  const entry=$('ink-entry'),row=$('ink-tools');
  let session=null,changing=Promise.resolve(),clearing=false,clearSequence=1;
  const stream=crypto.randomUUID();
  const choices=quickgenChoiceBar(row,options,option=>{
   changing=changing.then(async()=>{
    if(!session?.active||signal.aborted)return;
    if(option.field==='color')consume(await call('ink_color',{index:(Number(option.key)+9)%10}));
    else consume(await call('ink_style',{style:{...session.style,width:option.value}}));
    hints.clear('ink-style-error');
   }).catch(error=>{if(!signal.aborted)hints.set('ink-style-error',{priority:40,text:'画笔设置未保存：'+error,dismissible:true});});
  },signal);
  function consume(data){
   const next=data?.session;
   if(signal.aborted||!next||(session&&(next.epoch<session.epoch||next.revision<session.revision)))return;
   session=next;choices.select(next.style);
   entry.title=next.active?'放回画笔 · 右键清空全部':'拿起画笔 · 右键清空全部';
   entry.setAttribute('aria-label',next.active?'放回画笔，退出绘制':'拿起画笔，双击输入文字，中键拖动最近一笔或文字');
   entry.setAttribute('aria-pressed',String(next.active));entry.setAttribute('aria-expanded',String(next.active));
   row.hidden=!next.active;syncNativeSoon();
  }
  const controls=inkTools=mounted.controls={
   get active(){return !!session?.active;},
   async set(value){try{await changing;consume(await call('ink_set_active',{enabled:value}));}finally{if(!signal.aborted)consume(await call('ink_snapshot'));}},
   async load(){consume(await call('ink_snapshot'));},
   async clear(){if(clearing)return;clearing=true;try{consume(await call('ink_clear',{stream,sequence:clearSequence}));clearSequence++;}finally{clearing=false;}},
   consume,
   dispose(){entry.onclick=entry.oncontextmenu=null;row.hidden=true;}
  };
  entry.onclick=()=>trackBoardWork(switchInk(!controls.active)).catch(()=>{});
  bindPanelContext(entry,context??{steps:['clearMarks']},{clearMarks:clearInk},signal);
  document.addEventListener('keydown',e=>{
   if(!controls.active||clearing||e.defaultPrevented||e.repeat||e.isComposing||e.keyCode===229||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||!/^\d$/.test(e.key)||e.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return;
   e.preventDefault();choices.key(e.key);
  },{signal});
  const channel=mounted.channel=new window.__TAURI__.core.Channel();channel.onmessage=data=>{if(inkMount===mounted)controls.consume(data)};
  await call('ink_subscribe',{channel});
  mounted.unlisten=await window.__TAURI__.event.listen('ink-error',e=>{const key='ink-error:'+e.payload.id;if(e.payload.error)hints.set(key,{priority:40,text:'画笔更改未确认：'+e.payload.error,actionText:'打开画笔',action:()=>trackBoardWork(switchInk(true)).catch(()=>{})});else hints.clear(key);},{target:{kind:'WebviewWindow',label:'main'}});
  await controls.load();$('ink-entry').hidden=!state.tools.ink.entryVisible;
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&controls.active){e.preventDefault();e.stopImmediatePropagation();trackBoardWork(switchInk(false)).catch(()=>{});}},{capture:true,signal:mounted.events.signal});
 }catch(error){await unmountInk();throw error;}
}
function refreshInkPlugin(){
 inkChanges=inkChanges.then(syncInkPlugin).then(()=>hints.clear('ink-plugin-load')).catch(error=>hints.set('ink-plugin-load',{priority:40,text:'画笔加载失败：'+error,actionText:'重试',action:refreshInkPlugin}));
 return inkChanges;
}
function syncExternalEntry(state){
 const bookmark=state.tools.bookmarks;
 $('bookmarks-entry').hidden=!bookmark?.enabled||!bookmark.entryVisible;
 if($('bookmarks-entry').hidden&&!$('bookmark-list').hidden)closeBookmarkList();
 const record=state.tools.arke,entry=$('arke-entry');
 entry.hidden=!record?.enabled||!record.entryVisible;
 positionToolEntries();
}
function positionToolEntries(){
 if(!panelToolRecords)return;
 const bar=$('panel-bottom-tools');
 const order=Object.keys(panelToolRecords).filter(id=>panelToolRecords[id].enabled&&panelToolRecords[id].entryVisible)
  .sort((a,b)=>panelToolRecords[a].order-panelToolRecords[b].order);
 if(!order.length){delete bar.dataset.toolOrder;bar.style.height='';syncNativeSoon();return;}
 // Slots include the visible artwork, not just the old 36px buttons. Keep the
 // settings button's space free on every row, and center each glyph in its slot.
 const width=36,rowStep=width+2,available=Math.max(width,bar.clientWidth-28);
 let row=0,x=0;const positions=[];
 for(const id of order){if(x&&x+width>available){row++;x=0;}positions.push({id,row,x,width});x+=width;}
 bar.dataset.toolOrder=order.join(',');bar.style.height=(width+2+row*rowStep)+'px';
 positions.forEach(({id,row:line,x,width},index)=>{const style=$(id+'-entry')?.style;if(!style)return;
  style.setProperty('--tool-position',index);style.setProperty('--tool-left',(2+x)+'px');
  style.setProperty('--tool-width',width+'px');style.setProperty('--tool-rise',((row-line)*rowStep)+'px');
 });
 syncNativeSoon();
}
const pinEntry=$('bookmarks-entry'), bookmarkList=$('bookmark-list');
let bookmarkRequest=0, pinBusy=false;
function closeBookmarkList(){
 bookmarkRequest++;bookmarkList.hidden=true;pinEntry.setAttribute('aria-expanded','false');syncNativeSoon();
}
async function bookmarkAction(action,id=null){
 if(pinBusy||quitting)return;
 pinBusy=true;closeBookmarkList();
 const pending=action==='jump'?setTimeout(()=>hints.set('bookmark-recalling',{priority:20,text:'正在返回收藏位置…'}),350):null;
 try{
  const reply=await invoke('tools_bookmark_panel',{action,id});
  notice(reply.message);
 }catch(error){notice(String(error));}
 finally{clearTimeout(pending);if(action==='jump')hints.clear('bookmark-recalling');pinBusy=false;}
}
pinEntry.onclick=()=>trackBoardWork(bookmarkAction('pin'));
async function toggleBookmarkList(){
 if(!bookmarkList.hidden){closeBookmarkList();return;}
 const request=++bookmarkRequest;
 bookmarkList.textContent='正在读取收藏…';bookmarkList.hidden=false;
 pinEntry.setAttribute('aria-expanded','true');syncNativeSoon();
 try{
  const reply=await invoke('tools_bookmark_panel',{action:'list',id:null});
  if(request!==bookmarkRequest)return;
  bookmarkList.replaceChildren();
  if(!reply.items.length)bookmarkList.textContent='还没有收藏';
  for(const item of reply.items){
   const button=document.createElement('button');button.type='button';button.textContent=item.title;
   button.title=[item.title,item.error].filter(Boolean).join(' · ');
   button.onclick=()=>trackBoardWork(bookmarkAction('jump',item.id));bookmarkList.append(button);
  }
 }catch(error){if(request===bookmarkRequest)bookmarkList.textContent=String(error);}
 syncNativeSoon();
}
pinEntry.oncontextmenu=e=>{e.preventDefault();trackBoardWork(toggleBookmarkList());};
document.addEventListener('pointerdown',e=>{if(!bookmarkList.hidden&&!bookmarkList.contains(e.target)&&!pinEntry.contains(e.target))closeBookmarkList();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!bookmarkList.hidden){closeBookmarkList();pinEntry.focus();}});
let arkeLaunching=false;
$('arke-entry').onclick=()=>trackBoardWork((async()=>{
 if(arkeLaunching||quitting)return;arkeLaunching=true;
 try{await invoke('tools_launch_arke');hints.clear('arke-launch');}
 catch(error){hints.set('arke-launch',{priority:40,text:String(error),actionText:'重试',action:()=>$('arke-entry').click()});}
 finally{arkeLaunching=false;}
})());
let panelToolRecords;
const toolBar=$('panel-bottom-tools');
let toolBarWidth=0;new ResizeObserver(()=>{if(toolBar.clientWidth!==toolBarWidth){toolBarWidth=toolBar.clientWidth;positionToolEntries();}}).observe(toolBar);
let dragTool=null,ignoreToolClick=false;
toolBar.addEventListener('pointerdown',e=>{
 const entry=e.target.closest('#ink-entry,#notes-entry,#arke-entry,#bookmarks-entry');
 if(e.button!==0||!entry||!panelToolRecords)return;
 ignoreToolClick=false;dragTool={entry,id:e.pointerId,x:e.clientX,y:e.clientY,moved:false,records:panelToolRecords};
});
toolBar.addEventListener('pointermove',e=>{
 if(dragTool?.id!==e.pointerId||!(e.buttons&1))return;
 if(!dragTool.moved&&Math.hypot(e.clientX-dragTool.x,e.clientY-dragTool.y)>6){
  dragTool.moved=true;dragTool.entry.setPointerCapture(e.pointerId);
 }
});
toolBar.addEventListener('pointercancel',()=>{dragTool=null;});
toolBar.addEventListener('pointerup',e=>{
 const drag=dragTool;dragTool=null;
 if(!drag?.moved||e.pointerId!==drag.id)return;
 ignoreToolClick=true;
 const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('#ink-entry,#notes-entry,#arke-entry,#bookmarks-entry');
 if(!target||target===drag.entry)return;
 const order=Object.keys(drag.records).sort((a,b)=>drag.records[a].order-drag.records[b].order);
 const moved=drag.entry.id.replace('-entry',''),destination=target.id.replace('-entry','');
 const index=order.indexOf(destination);order.splice(order.indexOf(moved),1);order.splice(index,0,moved);
 trackBoardWork(invoke('tools_order',{order,revisions:order.map(id=>drag.records[id].revision)}))
  .catch(error=>notice('入口排序未保存：'+error));
});
toolBar.addEventListener('click',e=>{
 if(ignoreToolClick){ignoreToolClick=false;e.preventDefault();e.stopImmediatePropagation();}
},true);
await window.__TAURI__.event.listen('update-status',e=>{
 if(e.payload.phase==='ready')hints.set('app-update',{priority:10,text:'新版本已下载',actionText:'查看更新',action:()=>manager('settings')});
 else hints.clear('app-update');
});
await window.__TAURI__.event.listen('config-changed',e=>{if(e.payload==='toolRegistry'){refreshInkPlugin();if(storageReady)refreshNotesPlugin();}});
await refreshInkPlugin();
$('receipt-show').onclick=()=>trackBoardWork((async()=>{if(inkTools?.active)await switchInk(false);if(notesMode.active){await switchNotes(false);if(notesMode.active)return;}for(const j of jobs)j.hidden=false;showCanvas(true);renderJobs();})());
$('receipt-close').onclick=()=>hints.clear('tasks');
let copyingImage=false;
async function copyImage(item){
 if(copyingImage)return;copyingImage=true;
 try{const result=await invoke('resource_copy_image',{id:item.resourceId});if(!result?.copied)throw Error('未收到复制确认');hints.clear('clipboard-output');}
 catch(error){hints.set('clipboard-output',{priority:20,text:'复制图片失败：'+String(error)});}
 finally{copyingImage=false;}
}
document.addEventListener('copy',event=>{
 if(event.defaultPrevented||!document.hasFocus()||!open||passthrough||notesMode.active||noteBarrier||quitting||managerOpening||!storageReady||outboundDragging)return;
 if((event.composedPath?.()||[event.target]).some(el=>el?.isContentEditable||el?.matches?.('input,textarea,select,[role="textbox"],[role="dialog"]'))||window.getSelection()?.isCollapsed===false)return;
 if(selection.size!==1)return;const item=items.find(i=>selection.has(i.id));if(!item?.resourceId)return;
 event.preventDefault();trackBoardWork(copyImage(item));
});
document.addEventListener('paste',quickgenClipboardIntake.create({allowed:()=>document.hasFocus()&&!passthrough&&!notesMode.active&&!noteBarrier&&!quitting&&!managerOpening&&storageReady,importFiles,clear:()=>hints.clear('clipboard-input'),report:text=>hints.set('clipboard-input',{priority:20,text})}));
let picking=false;$('import').onclick=()=>{picking=true;$('files').click()};$('files').onchange=async e=>{picking=false;await importFiles([...e.target.files]);e.target.value=''};$('files').addEventListener('cancel',()=>picking=false);
function importFiles(files){if(inkTools?.active)return trackBoardWork(switchInk(false).then(()=>importFiles(files)));if(notesMode.active)return trackBoardWork((async()=>{await switchNotes(false);if(!notesMode.active)return await importFiles(files);})());if(!storageReady){notice('画板尚未恢复，无法导入');return Promise.resolve({added:0});}return trackBoardWork(importFilesWork(files));}
async function importFilesWork(files){let added=0;for(const file of files){if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>20*1024*1024){notice('请选择20 MB以内的PNG、JPG或WebP');continue}const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)}),img=new Image();img.src=url;try{await img.decode()}catch{URL.revokeObjectURL(url);notice('图片无法读取');continue}let record;try{record=await invoke('resource_import',{data:url,name:file.name});resourceImages.set(record.resource.id,url);resourceDimensions.set(record.resource.id,record.resource.media)}catch(error){notice(String(error));continue}const r=$('dock').getBoundingClientRect(),i=items.length;const candidate={id:'local-'+nextId++,name:file.name,src:url,resourceId:record.resource.id,local:true,addedAt:Date.now(),order:nextId,x:(Math.max(16,r.left>440?r.left-410:r.right+72)+(i%2)*198-tx)/scale,y:(Math.max(80,r.top-24)+Math.floor(i/2)*160-ty)/scale};items.push({...candidate,...quickgenBoardImageLayout.vacant(items,imageSize,candidate)});added++}if(added){restorePanel();renderStack();renderImages();renderOutline();if(!open)showCanvas()}return {added};}
document.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files')){e.preventDefault();document.body.classList.add('file-over')}});document.addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('file-over')});document.addEventListener('drop',async e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();document.body.classList.remove('file-over');await importFiles([...e.dataTransfer.files])});
let imageDpr=devicePixelRatio;window.addEventListener('resize',()=>{if(imageDpr!==devicePixelRatio){imageDpr=devicePixelRatio;cancelGesture();renderImages()}if(open&&placed){camera()}});window.addEventListener('beforeunload',()=>localUrls.forEach(url=>URL.revokeObjectURL(url)));
async function initStorage(){
 document.body.inert=true;
 try{
 const status=await invoke('storage_status');let state=status.scene;
 if(!state){
  if(!status.activationAllowed)throw Error('本候选尚未开放生产迁移，请保留原现场并使用已验收版本');
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('quickgen-board-single-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('scene');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  try{state=await new Promise((resolve,reject)=>{const r=db.transaction('scene').objectStore('scene').get('current');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});}finally{db.close();}
  state=await invoke('migration_activate',{snapshot:state||snapshotScene()});
 }
 if(state?.version!==1||state.resourceSchemaVersion!==1)throw Error('资源场景版本不受支持，请保留本地数据');
 durable=!!state?.resourceSchemaVersion;
 if(durable){sceneClient.current=structuredClone(state);lastLocalScene=structuredClone(state);state=structuredClone(state);for(const item of state.items)item.src=await imageSource(item.resourceId);for(const job of state.jobs)if(job.input.resourceId)job.input.src=await imageSource(job.input.resourceId);}
 if(state?.version===1){presetNodes.push(...(state.presetNodes||[]));flowEdges.push(...(state.flowEdges||[]));items.splice(0,items.length,...state.items);jobs.splice(0,jobs.length,...state.jobs.map(j=>({...j,card:{name:j.abilitySnapshot?.name||'已移除能力',prompt:j.abilitySnapshot?.prompt||'',el:{dataset:{preset:j.preset}}}})).filter(j=>j.card));boardBackground=['gray','white','black'].includes(state.boardBackground)?state.boardBackground:'gray';paintBoardBackground();scale=state.scale;tx=state.tx;ty=state.ty;placed=state.placed;nextId=state.nextId;jobId=state.jobId;pinned=state.pinned;selection.clear();state.selection.forEach(id=>{if(items.some(i=>i.id===id))selection.add(id)});selected=state.selected;document.body.classList.toggle('light',state.light);$('pin').setAttribute('aria-pressed',String(pinned));if(state.open){showCanvas();setPassThrough(state.passthrough,true)}}
 storageReady=true;
 if(durable){await taskMirror.sync();for(const job of jobs)if(job.submissionId&&!job.hostTaskId){try{await submitDurable(job)}catch(error){notice(String(error))}}setInterval(syncDurableTasks,500);}
 }catch(error){storageError=String(error);notice('无法恢复本地画板，请保留当前页面：'+storageError);console.error(error)}
 finally{document.body.inert=false;renderStack();renderImages();renderOutline();camera()}
}
function saveSoon(){navigation?.schedule();syncNativeSoon();if(!storageReady)return;clearTimeout(saveTimer);saveTimer=setTimeout(saveScene,150)}
function snapshotScene(){return structuredClone({version:1,presetNodes,flowEdges,items:items.map(i=>({...i})),jobs:jobs.map(({card,...j})=>({...j,preset:card.el.dataset.preset,abilitySnapshot:{name:card.name,prompt:card.prompt}})),scale,tx,ty,placed,nextId,jobId,pinned,selected,selection:[...selection],open,passthrough,boardBackground,light:document.body.classList.contains('light')})}
function saveScene(){if(!storageReady)return;clearTimeout(saveTimer);return persistDurable().catch(error=>{notice('保存失败：'+String(error));throw error});}
 document.addEventListener('pointerup',saveSoon);document.addEventListener('keyup',saveSoon);document.addEventListener('click',saveSoon);document.addEventListener('visibilitychange',()=>{if(document.hidden)saveScene()});window.addEventListener('pagehide',saveScene);
function applyTheme(mode){navigation?.schedule();document.documentElement.dataset.theme=mode;document.body.classList.toggle('light',mode==='light'||(mode==='system'&&matchMedia('(prefers-color-scheme:light)').matches));$('theme').innerHTML=icon(document.body.classList.contains('light')?'sun':'moon')}
function rect(el,pad=0){const r=el.getBoundingClientRect();return{x:r.left-pad,y:r.top-pad,width:r.width+pad*2,height:r.height+pad*2}}
function syncNativeSoon(){if(nativeTimer)return;nativeTimer=setTimeout(()=>{nativeTimer=null;syncNative()},16)}
async function syncNative(){navigation?.schedule();if(nativeBusy){nativeDirty=true;await new Promise(resolve=>nativeWaiters.push(resolve));return syncNative();}nativeBusy=true;try{positionHint();const rects=[],inkControls=[];for(const id of ['notes-overview','notes-entry','ink-entry','ink-tools','bookmark-list','panel-hint','panel','stack','outline','notch','canvas-tools','board-minimap']){const el=$(id);if(!el.closest('[hidden]')&&getComputedStyle(el).display!=='none'&&getComputedStyle(el).visibility!=='hidden'){const bounds=rect(el,id==='stack'?32:6);rects.push(bounds);if(['ink-entry','ink-tools','bookmark-list','panel-hint','notch'].includes(id))inkControls.push(bounds);}}if(optionsPanel)rects.push(rect(optionsPanel,2));const visuals=open&&passthrough?[...document.querySelectorAll('#world .board-image,#world .generation-job')].map(el=>rect(el,16)).filter(r=>r.x<innerWidth&&r.y<innerHeight&&r.x+r.width>0&&r.y+r.height>0):[];const hoverTargets=open&&passthrough?[...document.querySelectorAll('#world .board-image')].map(el=>({id:el.dataset.image,rect:rect(el)})):[];await invoke('board_view',{view:{boardOpen:open&&!notesMode.active,shortcutsOpen:open&&!notesMode.active&&!inkTools?.active,open:open||notesMode.active,passthrough:notesMode.active?false:passthrough,pinned,visuals:notesMode.active?[]:visuals,hoverTargets:notesMode.active?[]:hoverTargets,interacting:Boolean(panelLayout?.active||gesture||panelMotion?.active||navigation?.dragging),rects,inkControls,panel:rect($('panel'))}})}catch(e){notice(String(e))}finally{nativeBusy=false;nativeWaiters.splice(0).forEach(resolve=>resolve());if(nativeDirty){nativeDirty=false;syncNativeSoon()}}}
async function manager(mode,presetId){managerOpening=true;try{await syncNative();await invoke('open_manager',{mode,presetId});if(mode!=='library')await invoke('show_manager')}catch(e){notice(String(e))}finally{managerOpening=false}}
$('add-ability').onclick=()=>manager('add');$('library').onclick=()=>manager('library');$('settings').onclick=()=>manager('settings');

await window.__TAURI__.event.listen('config-changed',async e=>{if(e.payload==='layout')return;try{const cfg=await invoke('load_config');closeCardOptions();renderCards(cfg.abilities);applyTheme(cfg.theme);syncNativeSoon()}catch(e){notice(String(e))}});
function groupBlur(){clearTimeout(blurTimer);blurTimer=setTimeout(async()=>{if(outboundDragging||notesMode.active||inkTools?.active||noteBarrier||pinned||picking||managerOpening||panelLayout?.active||externalDragging)return;try{if(await invoke('board_group_focused'))return}catch(e){notice(String(e));return}if(!open)collapse()},150)}
const nativeChannel=new window.__TAURI__.core.Channel();
nativeChannel.onmessage=async event=>{
 if(event.type==='library-place-preset'){
  await trackBoardWork((async()=>{
   if(quitting||noteBarrier||!storageReady)throw Error('画板尚未就绪，请稍后再拖一次');
   if(inkTools?.active)await switchInk(false);
   if(notesMode.active)await switchNotes(false);
   if(!open)showCanvas(true);
   setPassThrough(false,true);
   const x=Math.max(0,Math.min(innerWidth-96,event.x/devicePixelRatio));
   const y=Math.max(0,Math.min(innerHeight-68,event.y/devicePixelRatio));
   await placePreset(event.preset,(x-tx)/scale,(y-ty)/scale);await syncNative();
  })().catch(error=>notice('放置失败：'+String(error))));
  return;
 }

 if(event.type==='recovery-export'){
  const reply=async(result,error)=>{if(event.requestId)await invoke('board_recovery_complete',{requestId:event.requestId,result:result||null,error:error?String(error):null});};
  if(quitting||noteBarrier){await reply(null,'正在保存或退出，请稍后重试');return;}
  if(!durable||!storageReady){await reply(null,'画板尚未切换到资源库，请先保留原现场');notice('画板尚未切换到资源库，请先保留原现场');return;}
  noteBarrier=true;const priorWork=[...pendingBoardWork];
  trackBoardWork((async()=>{try{
   await Promise.allSettled(priorWork);await invoke('tools_flush');await persistDurable();const result=await invoke('recovery_export');
   await reply(result,null);if(!event.requestId){notice('恢复副本已验证并保存');await invoke('board_recovery_open',{directory:result.directory});}
  }catch(error){await reply(null,error).catch(report=>notice(String(report)));notice('恢复副本未完成：'+String(error));}
  finally{if(!notesMode.active)await invoke('notes_release').catch(error=>notice(String(error)));noteBarrier=false;}})());return;
 }
 if(event.type==='flush-and-quit'){
  const exitTrace=async step=>{if(diagnostic==='generation-recovery')await invoke('board_capacity_progress',{result:{step,pending:pendingBoardWork.size,syncBusy:taskSyncBusy}});};
  await exitTrace('quit-received');
  if(quitting)return;quitting=true;document.body.inert=true;clearTimeout(saveTimer);
  try{
   await exitTrace('quit-wait-work');
   while(pendingBoardWork.size)await Promise.allSettled([...pendingBoardWork]);
   await exitTrace('quit-wait-sync');
   while(taskSyncBusy)await new Promise(resolve=>setTimeout(resolve,25));
   clearTimeout(saveTimer);
   await exitTrace('quit-save-scene');
   if(storageReady)await persistDurable();
   await invoke('tools_flush');await exitTrace('quit-host-barrier');await invoke('board_quit_saved');
  }catch(error){await invoke('updates_save_failed',{error:String(error)}).catch(()=>{});if(!notesMode.active)await invoke('notes_release').catch(()=>{});quitting=false;document.body.inert=false;notice('退出前保存失败，请保留当前页面：'+String(error));if(diagnostic==='generation-recovery')await invoke('board_capacity_progress',{result:{step:'quit-error',error:String(error)}});}
  return;
 }
 if(event.type==='show-panel'){if(notesMode.active){await trackBoardWork(switchNotes(false));if(notesMode.active)return;}setPassThrough(false,true);await restorePanel(true);await syncNative()}
 if(event.type==='shortcut'){await trackBoardWork(runShortcut(event.action));return;}
 if(event.type==='toggle'){if(inkTools?.active){await trackBoardWork(switchInk(false));return;}if(notesMode.active){await trackBoardWork(switchNotes(false));return;}if(open)setPassThrough(!passthrough,true);else{restorePanel(true);if(items.length)showCanvas(true)}syncNativeSoon()}
 if(event.type==='hover'&&passthrough&&open){desktopPeekIds=new Set(event.ids);paintDesktopPeek()}
 if(event.type==='group-blur'){if(event.window==='main')closeCardOptions();groupBlur();}
 if(event.type==='display'){panelMotion?.settle();cancelGesture();if(notesGeneration)trackBoardWork(invoke('notes_rehome').then(()=>hints.clear('note-display-error')).catch(error=>hints.set('note-display-error',{priority:40,text:'便签窗口恢复未完成：'+error,actionText:'重试',action:()=>trackBoardWork(invoke('notes_rehome').then(()=>hints.clear('note-display-error')).catch(error=>notice(String(error))))})));syncNativeSoon()}
 if(event.type==='error')notice(event.message);
 if(outboundDragging&&['enter','over','drop','leave'].includes(event.type))return;
 if(event.type==='enter'){externalDragging=true;restorePanel();document.body.classList.add('file-over');syncNativeSoon()}
 if(event.type==='over'){const factor=window.devicePixelRatio||1;highlight(dropGate.allows()&&!panelMotion?.active?targetAt(event.position.x/factor,event.position.y/factor):null)}
 if(event.type==='leave'){externalDragging=false;document.body.classList.remove('file-over');highlight(null);groupBlur()}
 if(event.type==='drop'){
  externalDragging=false;document.body.classList.remove('file-over');const factor=window.devicePixelRatio||1;const card=dropGate.allows()&&!panelMotion?.active?targetAt(event.position.x/factor,event.position.y/factor):null;
  const files=[];for(const path of event.paths){try{const image=await invoke('read_image',{path});const [head,encoded]=image.data.split(',');const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));files.push(new File([bytes],image.name,{type:head.slice(5,head.indexOf(';'))}))}catch(e){notice(String(e))}}
  const before=new Set(items.map(i=>i.id));await importFiles(files);const added=items.filter(i=>!before.has(i.id));if(card&&added.length)simulate(added,card);highlight(null);syncNativeSoon();
 }
};
await invoke('board_subscribe',{channel:nativeChannel});
new ResizeObserver(syncNativeSoon).observe($('dock'));
window.addEventListener('resize',syncNativeSoon);
panelLayout=quickgenPanelLayout.mount({initial:initialConfig.layout,onChange:()=>{panelMotion?.settle();if(panelLayout?.active)syncNative();else syncNativeSoon();if(open)centerOutline()},onSave:value=>invoke('save_config',{section:'layout',value}),onError:e=>notice(String(e))});
panelMotion=quickgenBoardMotion.mount({dock:$('dock'),notch:$('notch'),prepare:syncNative,changed:syncNativeSoon});
const boardCapacity=diagnostic==='reliable-capacity'&&(await invoke('storage_status')).isolated;
const boardRehearsal=diagnostic==='reliable-rehearsal'&&(await invoke('storage_status')).isolated;
if(boardRehearsal){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='board-rehearsal.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});await quickgenBoardRehearsal.seed();}
const generationRecovery=diagnostic==='generation-recovery'&&(await invoke('storage_status')).isolated&&!await invoke('generation_test',{action:'manual-text'});
const boardReview=diagnostic==='reliable-review'&&(await invoke('storage_status')).isolated;
const boardSmoke=diagnostic==='reliable-base'&&(await invoke('storage_status')).isolated;
if(boardCapacity){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='board-capacity.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});await quickgenBoardCapacity.seed();}
if(boardReview||generationRecovery){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='board-smoke.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});await quickgenBoardSmoke.seed();await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='board-review.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});}
if(boardSmoke){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='board-smoke.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});await quickgenBoardSmoke.seed();}
if(generationRecovery)await invoke('board_capacity_progress',{result:{step:'before-init-storage'}});
navigation=quickgenBoardNavigation.mount({canInteract:()=>storageReady&&!quitting&&!noteBarrier&&!managerOpening&&!outboundDragging&&!notesMode.active&&!inkTools?.active&&!gesture,
 getState:()=>{const images=new Map([...$('world').querySelectorAll('.board-image')].map(el=>[el.dataset.image,el.querySelector('img')]));return{open,suspended:notesMode.active||!!inkTools?.active,scale,tx,ty,items:items.map(item=>({...item,...imageSize(item),selected:selection.has(item.id),image:images.get(item.id)}))}},
 onCamera:next=>{tx=next.tx;ty=next.ty;if(next.scale!==undefined)scale=next.scale;camera()},onChanged:()=>{navigation?.schedule();syncNativeSoon()}});
document.addEventListener('keydown',e=>{
 if(e.key!=='Delete'||e.defaultPrevented||e.isComposing||e.ctrlKey||e.metaKey||e.altKey||!open||!storageReady||quitting||noteBarrier||managerOpening||outboundDragging||notesMode.active||inkTools?.active||gesture||navigation?.dragging)return;
 if((e.composedPath?.()||[e.target]).some(el=>el?.isContentEditable||el?.matches?.('input,textarea,select,[role="textbox"]')))return;
 const target=e.target;if(target!==document.body&&!target.closest?.('#canvas,#outline,#board-minimap'))return;
 if(!selection.size)return;e.preventDefault();
 for(let i=items.length-1;i>=0;i--)if(selection.has(items[i].id)){removeOwnerEdges(items[i].id);items.splice(i,1);}
 selection.clear();selected=null;renderImages();renderStack();renderOutline();saveSoon();
});
await initStorage();if(generationRecovery)await invoke('board_capacity_progress',{result:{step:'before-restore-notes'}});await refreshNotesPlugin();applyTheme(initialConfig.theme);if(diagnostic&&!boardSmoke&&!boardCapacity&&!boardRehearsal&&!boardReview&&items.length){showCanvas(true);setPassThrough(true,true)}syncNativeSoon();
if(generationRecovery){await invoke('board_capacity_progress',{result:{step:'board-ready'}});await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='generation-recovery.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});quickgenGenerationRecovery.run({items,jobs,cards,simulate,sync:syncDurableTasks,save:()=>persistDurable(),busy:()=>taskSyncBusy,work:()=>taskMirror.imageWork});}
if(boardReview)quickgenBoardReview.run({items,jobs,cards,simulate,sync:syncDurableTasks,save:()=>persistDurable(),busy:()=>taskSyncBusy});
if(boardSmoke)quickgenBoardSmoke.run({items,jobs,cards,selection,durable:()=>durable,importFiles,simulate,sync:syncDurableTasks,save:()=>persistDurable(),select:selectImage,hide:hideCanvas,show:showCanvas,busy:()=>taskSyncBusy});
if(boardCapacity)quickgenBoardCapacity.run({items,jobs,cards,simulate,sync:syncDurableTasks,save:()=>persistDurable(),hide:hideCanvas,show:showCanvas,pass:setPassThrough});
if(diagnostic==='notes-restart'&&(await invoke('storage_status')).isolated){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='notes-restart.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});quickgenNotesRestart.run({set:async value=>{await switchNotes(value);if(notesMode.active!==value)throw Error('notes mode transition failed')}});}
if(diagnostic==='notes-fault'&&(await invoke('storage_status')).isolated){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='notes-fault.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});quickgenNotesFault.run();}
if(diagnostic==='notes-capacity'&&(await invoke('storage_status')).isolated){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='notes-capacity.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});quickgenNotesCapacity.run({set:async value=>{await switchNotes(value);if(notesMode.active!==value)throw Error('notes mode transition failed');},active:()=>notesMode.active});}
if(diagnostic==='tool-protocol'&&(await invoke('storage_status')).isolated){
 let result;
 try{await manager('library');result={ok:true,probe:await invoke('tools_protocol_probe'),flushExit:true};}
 catch(error){result={ok:false,error:String(error)};}
 await invoke('board_smoke_finish',{result});
}
if(boardRehearsal)quickgenBoardRehearsal.run({durable:()=>durable,restoreError:()=>storageError});
if(['notes-rich-smoke','notes-rich-capacity'].includes(diagnostic)&&(await invoke('storage_status')).isolated){await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='notes-rich-validation.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});quickgenNotesRichValidation.run({shortcut:runShortcut,importFiles,show:showCanvas,hide:hideCanvas,items,save:persistDurable,sync:syncNative,state:()=>({open,passthrough,boardBackground,scale}),set:async value=>{await switchNotes(value);if(notesMode.active!==value)throw Error('notes mode transition failed');},ink:async value=>{await switchInk(value);if(inkTools?.active!==value)throw Error('ink mode transition failed');}},diagnostic);}

})().catch(error=>{document.body.inert=false;const el=document.getElementById('notice');el.hidden=false;el.textContent='画板启动失败：'+String(error)});


