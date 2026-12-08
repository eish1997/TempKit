const invoke=window.__TAURI__.core.invoke;
const presets=[['clay','白模转写实','将白模场景转成写实效果'],['material','材质替换','修改物体材质与表面属性'],['character','角色精修','优化细节、质感与外观'],['mood','场景氛围','调整灯光、天气与环境'],['expand','图片扩展','扩展画面边界与构图'],['style','风格迁移','转换视觉风格']].map(([id,name,prompt])=>({id,name,prompt,cover:''}));
const content=document.getElementById('content'),message=document.getElementById('error');
const fail=e=>message.textContent=String(e);document.getElementById('dismiss').innerHTML=quickgenIcons.x;document.getElementById('dismiss').onclick=()=>invoke('close_manager').catch(fail);

function cardCover(card){return card.cover||'covers/'+(presets.some(p=>p.id===(card.coverPreset||card.id))?(card.coverPreset||card.id):'clay')+'.svg';}
function paintPin(button,item){
 button.innerHTML=quickgenIcons.pin;button.title=item.panelHidden?'加入主面板':'移出主面板';button.setAttribute('aria-label',button.title);button.setAttribute('aria-pressed',String(!item.panelHidden));
}
async function togglePin(item){
 if(item.panelHidden)await invoke('add_ability',{ability:{...item,panelHidden:false}});
 else await invoke('update_panel_card',{id:item.id,field:'panelHidden',value:true,expectedBinding:item.imageBinding||null});
 item.panelHidden=!item.panelHidden;
}
// The host owns atomic append and duplicate detection, including across reloads.
function save(ability){return invoke('add_ability',{ability})}
function toolArtwork(asset){
 const art=document.createElement('div');art.className='tool-art';art.setAttribute('aria-hidden','true');
 const files={ink:'pencil-cursor.png',arke:'arke-icon.svg',bookmarks:'bookmark-pin.png'};
 if(asset.id==='notes')art.innerHTML=window.quickgenNoteStackMarkup;
 else if(files[asset.id]){const img=document.createElement('img');img.src=files[asset.id];img.alt='';img.draggable=false;art.append(img);}
 else art.innerHTML=quickgenIcons[asset.icon]||'';
 return art;
}
function layoutCards(grid){
 const cards=Array.from(grid.children).filter(card=>!card.classList.contains('tool-app'));
 const width=grid.getBoundingClientRect().width;
 if(!width||!cards.length)return;
 const gap=parseFloat(getComputedStyle(grid).columnGap);
 const target=Math.min(164,width);
 // Limit the card frame only; object-fit preserves the image's natural aspect.
 const ratios=cards.map(card=>Math.max(0.5,Math.min(2.5,Number(card.dataset.ratio)||1)));
 const cost=Array(cards.length+1).fill(Infinity);
 const breaks=[],heights=[];
 cost[cards.length]=0;
 for(let start=cards.length-1;start>=0;start--){
  let sum=0;
  for(let end=start;end<cards.length;end++){
   sum+=ratios[end];
   const available=width-gap*(end-start);
   if(available<=0)break;
   const height=available/sum;
   const penalty=(height-target)**2+cost[end+1];
   if(penalty<cost[start]){
    cost[start]=penalty;
    breaks[start]=end+1;
    heights[start]=height;
   }
  }
 }
 for(let start=0;start<cards.length;start=breaks[start]){
  for(let i=start;i<breaks[start];i++){
   cards[i].style.width=Math.floor(heights[start]*ratios[i]*64)/64+'px';
   cards[i].style.height=heights[start]+'px';
  }
 }
}
function libraryPage(){return {title:'资产库',compact:true,mount:async ctx=>{
 let ticket=0,editor=null,menu=null;
 async function openEditor(item,tool=false){
  if(editor?.id===item.id&&editor.tool===tool)return editor.controller;
  if(editor && !await editor.finish())return null;
  const pane=document.createElement('aside');pane.className='library-editor';pane.setAttribute('aria-label',tool?'工具详情':'预设详情');
  const title=document.createElement('strong');title.textContent=tool?item.name:'预设详情';
  const close=document.createElement('button');close.className='editor-close';close.type='button';close.title='关闭详情';close.setAttribute('aria-label',close.title);close.innerHTML=quickgenIcons.x;
  const body=document.createElement('div');pane.append(title,close,body);ctx.root.after(pane);
  const state={id:item.id,tool,controller:null,finish};editor=state;
  function remove(){
   state.controller?.dispose();pane.remove();if(editor===state)editor=null;
   grid.querySelector('.selected')?.classList.remove('selected');
  }
  async function finish(){
   if(!state.controller||state.controller.busy()||!await state.controller.mayLeave())return false;
   remove();return true;
  }
  close.onclick=async()=>{if(await finish())document.getElementById((tool?'tool-':'card-')+state.id)?.focus();};
  const actions={afterDelete:async()=>{remove();await render();},refresh:async id=>{
   const cfg=await ctx.invoke('load_config'),next=cfg.abilities.find(c=>c.id===id);
   if(!next)throw Error('预设已不存在');
   state.controller?.dispose();state.id=id;state.controller=await mountPresetEditor(body,next,actions);await render();
  }};
  document.getElementById((tool?'tool-':'card-')+item.id)?.classList.add('selected');
  if(tool){
   const cleanup=[];
   pane.classList.add('tool-detail-pane');body.className='library-tool-detail';
   const header=document.createElement('header'),description=document.createElement('p');
   description.textContent=item.description;header.append(toolArtwork(item),title);pane.prepend(header);header.after(description);
   const feedback=document.createElement('p');feedback.className='editor-error';feedback.setAttribute('role','alert');

   const active=()=>ctx.active()&&editor===state;
   state.controller={busy:()=>false,mayLeave:async()=>true,dispose:()=>cleanup.forEach(fn=>fn())};
   try{await window.quickgenToolSettings.page(item.id).mount({...ctx,root:body,closeButton:close,feedback,active,onDispose:fn=>cleanup.push(fn),onToolChange:fn=>{state.controller.refresh=fn;},fail:error=>{if(active())feedback.textContent=String(error);},clearError:error=>{if(feedback.textContent===String(error))feedback.textContent='';}});}
   catch(error){if(active()){remove();throw error;}}
   return state.controller;
  }
  try{state.controller=await mountPresetEditor(body,item,actions);return state.controller;}
  catch(error){remove();throw error;}
 }
 function cardMenu(item,x,y){
  menu?.remove();
  const box=document.createElement('div');box.className='asset-menu';box.popover='auto';box.setAttribute('role','menu');menu=box;
  for(const [label,action] of [[item.panelHidden?'加入主面板':'移出主面板',async()=>{await togglePin(item);await render();}],['删除预设',async()=>{const form=await openEditor(item);await form?.deletePreset();}]]){
   const button=document.createElement('button');button.textContent=label;button.setAttribute('role','menuitem');button.onclick=async()=>{box.hidePopover();try{await action();}catch(error){ctx.fail(error);}};box.append(button);
  }
  document.body.append(box);box.showPopover();box.style.left=Math.max(0,Math.min(x,innerWidth-box.offsetWidth))+'px';box.style.top=Math.max(0,Math.min(y,innerHeight-box.offsetHeight))+'px';
  box.ontoggle=()=>{if(!box.matches(':popover-open')){box.remove();if(menu===box)menu=null;}};box.firstChild.focus();
 }
 ctx.onDispose(()=>{menu?.remove();editor?.controller?.dispose();});
 let assets=[],category='全部',presetType='全部',tag='';
 ctx.root.className='asset-library';
 ctx.root.innerHTML='<input type="search" aria-label="搜索资产" placeholder="搜索名称、用途或标签"><nav aria-label="分类"></nav><div class="asset-types" aria-label="预设类型"></div><button class="active-tag" hidden></button><div class="library-grid"></div><p hidden>没有匹配的资产</p>';
 const [search,nav,types,activeTag,grid,empty]=ctx.root.children;
 const count=document.createElement('output');
 function choice(parent,label,action){
  const button=document.createElement('button');
  button.type='button';button.textContent=label;button.onclick=action;parent.append(button);
 }
 for(const label of ['全部','预设','工具','面板中'])choice(nav,label,()=>{category=label;presetType='全部';draw();});
 nav.append(count);
 search.oninput=draw;
 activeTag.onclick=()=>{tag='';draw();};
 let frame=0;
 function scheduleLayout(){
  if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(ctx.active())layoutCards(grid);});
 }
 const observer=new ResizeObserver(scheduleLayout);
 observer.observe(grid);ctx.onDispose(()=>{observer.disconnect();cancelAnimationFrame(frame);});
 async function render(){
  const current=++ticket,next=await ctx.invoke('asset_directory');
  if(current!==ticket||!ctx.active())return;
  assets=next;draw();
 }
 const doubleClickMs=await ctx.invoke('asset_double_click_ms');
 let draft=null,filterTimer;
 ctx.onDispose(()=>clearTimeout(filterTimer));
 function caption(asset,card,title){
  const box=document.createElement('div'),tags=document.createElement('div');
  box.className='asset-caption';tags.className='asset-tags';
  box.append(title,tags);card.append(box);
  function edit(button,previous){
   if(draft){draft.input.focus();return;}
   clearTimeout(filterTimer);
   const input=document.createElement('input');
   input.className='tag-input';input.setAttribute('aria-label',previous?'编辑标签':'新标签');
   input.value=previous||'';button.replaceWith(input);
   draft={card,input};input.focus();input.select();
   let busy=false,failed=false,composing=false;
   input.oncompositionstart=()=>{composing=true;};input.oncompositionend=()=>{composing=false;};
   function finish(){draft=null;input.onblur=null;draw();}
   input.onblur=()=>{if(!busy&&!failed&&!composing)finish();};
   input.onkeydown=async e=>{
    if(e.isComposing||e.keyCode===229||composing||busy)return;
    if(e.key!=='Escape'&&e.key!=='Enter')return;
    e.preventDefault();e.stopPropagation();
    if(e.key==='Escape'){finish();return;}
    busy=true;input.readOnly=true;
    try{
     await ctx.invoke('asset_edit_tag',{kind:asset.kind,id:asset.id,previous,value:input.value});
     await render();
     if(previous&&tag===previous){
      const identity=input.value.normalize('NFKC').trim().toLowerCase();
      const saved=assets.find(row=>row.kind===asset.kind&&row.id===asset.id);
      tag=saved?.tags.find(label=>label.toLowerCase()===identity)||'';
     }
     finish();
    }catch(error){
     busy=false;failed=true;input.readOnly=false;input.setAttribute('aria-invalid','true');
     let feedback=tags.querySelector('output');
     if(!feedback){feedback=document.createElement('output');feedback.setAttribute('role','alert');tags.append(feedback);}
     feedback.textContent=String(error)+' · 回车重试，Esc 取消';input.focus();
    }
   };
  }
  for(const label of asset.tags||[]){
   const chip=document.createElement('button');chip.type='button';chip.textContent=label;
   chip.onclick=e=>{clearTimeout(filterTimer);if(e.detail>1)return;
    filterTimer=setTimeout(()=>{tag=label;draw();},e.detail?doubleClickMs+30:0);
   };
   chip.ondblclick=()=>edit(chip,label);
   chip.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();edit(chip,label);}};
   tags.append(chip);
  }
  const add=document.createElement('button');add.type='button';add.textContent='＋';
  add.setAttribute('aria-label','添加标签');add.onclick=()=>edit(add,null);tags.append(add);
 }
 function draw(){
  if(tag&&!draft&&!assets.some(asset=>asset.tags?.includes(tag)))tag='';
  const options=['全部',...new Set(assets.filter(a=>a.kind==='preset').map(a=>a.presetType))];
  if(!options.includes(presetType))presetType='全部';
  types.replaceChildren();types.hidden=category!=='预设';
  for(const label of options)choice(types,label,()=>{presetType=label;draw();});
  for(const button of nav.querySelectorAll('button'))button.setAttribute('aria-pressed',String(category===button.textContent));
  for(const button of types.children)button.setAttribute('aria-pressed',String(presetType===button.textContent));
  activeTag.hidden=!tag;activeTag.textContent=tag+' ×';
  const query=search.value.trim().toLocaleLowerCase();
  const retained=draft?.card;
  for(const node of [...grid.children])if(node!==retained)node.remove();
  let beforeRetained=!!retained;
  function place(card){grid.insertBefore(card,beforeRetained?retained:null);}
  for(const asset of assets){
   if(retained?.id===(asset.kind==='tool'?'tool-':'card-')+asset.id){beforeRetained=false;continue;}
   const inPanel=asset.kind==='tool'?asset.record.enabled&&asset.record.entryVisible:!asset.card.panelHidden;
   if(category==='面板中'&&!inPanel||category==='工具'&&asset.kind!=='tool'||category==='预设'&&(asset.kind!=='preset'||presetType!=='全部'&&asset.presetType!==presetType))continue;
   const tags=asset.tags||[];
   if(tag&&!tags.includes(tag))continue;
   if(![asset.name,asset.description,asset.card?.prompt,asset.presetType,...tags].some(value=>value?.toLocaleLowerCase().includes(query)))continue;
   if(asset.kind==='tool'){
    const card=document.createElement('div'),title=document.createElement('span');
    card.className='library-card tool-app';card.id='tool-'+asset.id;card.tabIndex=0;
    card.setAttribute('aria-label',asset.name+'，查看工具详情');card.classList.toggle('selected',editor?.tool===true&&editor.id===asset.id);
    const show=()=>openEditor(asset,true).catch(ctx.fail);
    card.onclick=e=>{if(!e.target.closest('button,input'))show();};
    card.onkeydown=e=>{if(e.target===card&&['Enter',' '].includes(e.key)){e.preventDefault();show();}};
    title.textContent=asset.name;title.className='tool-name';
    card.append(toolArtwork(asset),title);place(card);continue;
   }
   const item=asset.card;
   const card=document.createElement('div'),img=document.createElement('img'),title=document.createElement('span'),pin=document.createElement('button');
   card.className='ability library-card';card.id='card-'+item.id;card.tabIndex=0;card.setAttribute('aria-label',item.name+'，查看详情');
   img.src=cardCover(item);img.alt='';title.textContent=item.name;pin.id='preset-'+item.id;
   pin.type='button';paintPin(pin,item);pin.onclick=async e=>{e.stopPropagation();pin.disabled=true;try{await togglePin(item);await render();}catch(error){ctx.fail(error);pin.disabled=false;}};
   card.classList.toggle('selected',editor?.id===item.id&&!editor.tool);
   img.draggable=false;
   let press=null,ghost=null,dragged=false;
   let poll=0;
   function endDrag(){clearTimeout(poll);ghost?.remove();ghost=null;press=null;}
   function placeOutside(x,y){
    endDrag();ctx.invoke('library_place_preset',{preset:item.id,x,y}).catch(ctx.fail);
   }
   async function watchBoundary(active){
    if(press!==active||!card.isConnected){endDrag();return;}
    try{
     const point=await ctx.invoke('library_drag_position');
     if(press!==active)return;
     if(point){placeOutside(...point);return;}
     poll=setTimeout(()=>watchBoundary(active),32);
    }catch(error){endDrag();ctx.fail(error);}
   }
   card.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||e.target.closest('button,input'))return;
    dragged=false;press={id:e.pointerId,x:e.clientX,y:e.clientY};card.setPointerCapture(e.pointerId);
   };
   function moveCard(e){
    if(!press||press.id!==e.pointerId)return;
    if(!dragged&&Math.hypot(e.clientX-press.x,e.clientY-press.y)<4)return;
    dragged=true;
    if(e.clientX<0||e.clientY<0||e.clientX>=innerWidth||e.clientY>=innerHeight){
     placeOutside(e.clientX*devicePixelRatio,e.clientY*devicePixelRatio);return;
    }
    if(!ghost){watchBoundary(press);ghost=img.cloneNode();ghost.className='library-drag-preview';document.body.append(ghost);}
    ghost.style.transform='translate('+e.clientX+'px,'+e.clientY+'px)';
   }
   card.onpointermove=moveCard;
   card.onpointerup=e=>{moveCard(e);endDrag();};
   card.onlostpointercapture=card.onpointercancel=endDrag;
   card.onclick=e=>{if(!dragged&&!e.target.closest('button,input'))openEditor(item).catch(ctx.fail);};
   card.oncontextmenu=e=>{if(e.target.closest('input'))return;e.preventDefault();cardMenu(item,e.clientX,e.clientY);};
   card.onkeydown=e=>{if(e.target!==card)return;if(e.key==='Enter'){e.preventDefault();openEditor(item).catch(ctx.fail);}else if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();const r=card.getBoundingClientRect();cardMenu(item,r.left,r.top);}};
   card.dataset.ratio='1.48';
   img.onload=()=>{if(card.parentNode===grid&&img.naturalHeight){card.dataset.ratio=String(img.naturalWidth/img.naturalHeight);scheduleLayout();}};
   img.onerror=()=>{img.hidden=true;};
   const meta=document.createElement('small');meta.className='asset-meta';meta.textContent=asset.presetType;
   card.append(img,meta,pin);caption(asset,card,title);place(card);
  }
  count.textContent=grid.childElementCount+' 项';empty.hidden=!!grid.childElementCount;scheduleLayout();
 }
 const stop=await window.__TAURI__.event.listen('config-changed',e=>{if(!ctx.active())return;if(e.payload==='toolRegistry')editor?.controller?.refresh?.();if(['abilities','toolRegistry','assetTags'].includes(e.payload))render().catch(ctx.fail);});
 if(!ctx.active()){stop();return;}ctx.onDispose(stop);
 await render();
}};}
const mode=new URLSearchParams(location.search).get('mode');document.getElementById('heading').textContent=mode==='library'?'资产库':'自定义能力';
if(mode==='library'){
 const header=document.querySelector('header');
 header.setAttribute('data-tauri-drag-region','');
 document.getElementById('heading').setAttribute('data-tauri-drag-region','');
 document.getElementById('dismiss').setAttribute('aria-label','关闭资产库');
}
if(['settings','gateway','library','binding'].includes(mode)){
 const back=document.getElementById('back');back.innerHTML=quickgenIcons['arrow-left'];
 const heading=document.getElementById('heading');
 let details=content;
 if(mode==='settings'){
  heading.textContent='设置';
  content.classList.add('settings-layout');
  details=document.createElement('div');details.className='settings-details';
 }
 const navigation=window.quickgenManagerNavigation.create({content:details,heading,back,message,invoke,onRootBack:mode==='binding'?()=>document.getElementById('dismiss').onclick():null});
 document.getElementById('dismiss').onclick=async()=>{try{await invoke('close_manager');if(mode!=='library')navigation.dispose();}catch(error){fail(error);}};
 if(mode==='settings'){
  const sidebar=document.createElement('nav');sidebar.className='settings-sidebar';sidebar.setAttribute('aria-label','设置分类');
  content.append(sidebar,details);
  for(const [id,page] of window.quickgenSettingsPages.categories()){
   const button=document.createElement('button');button.id='settings-'+id;button.textContent=page.title;
   button.onclick=()=>{
    if(button.hasAttribute('aria-current')&&back.hidden)return;
    sidebar.querySelector('[aria-current]')?.removeAttribute('aria-current');
    button.setAttribute('aria-current','page');details.scrollTop=0;
    navigation.start(page);
   };
   sidebar.append(button);
  }
  sidebar.firstElementChild.click();
 }else{
  navigation.start(mode==='binding'?window.quickgenPresetSettingsPage(new URLSearchParams(location.search).get('presetId')):mode==='library'?libraryPage():window.quickgenSettingsPages.connections());
 }
}else{
document.getElementById('heading').textContent='添加预设';
mountPresetEditor(content).catch(fail);
}
async function mountPresetEditor(content,item=null,actions=null){
 let cover=item?.cover||'',dirty=false,locked=false,disposed=false;
 const report=error=>{if(!disposed)(item?form.querySelector('.editor-error'):message).textContent=String(error);};
content.innerHTML=`<form class="preset-editor">
 ${item?'':`<div class="preset-create-choices">
  <div role="radiogroup" aria-label="预设类型" class="preset-choice-row preset-types"></div>
  <div role="radiogroup" aria-label="模型绑定" class="preset-choice-row preset-bindings" hidden></div>
  <button type="button" name="configureBinding" hidden>配置新绑定</button>
 </div>`}
 <textarea name="prompt" aria-label="提示词" placeholder="输入提示词…" maxlength="2000"></textarea>
 <div class="reference-heading">参考图<nav class="reference-nav" aria-label="参考图翻页" hidden><button type="button" title="向前翻" aria-label="向前翻">${quickgenIcons['arrow-left']}</button><button type="button" title="向后翻" aria-label="向后翻">${quickgenIcons['arrow-left']}</button></nav><span>图 1 为待修改原图</span></div>
 <div class="reference-strip"><div class="reference-slots"></div><button type="button" class="more-references" title="增加参考图槽位" aria-label="增加参考图槽位">${quickgenIcons.plus}</button></div>
 <div class="preset-parameters"></div>
 <div class="preset-preview">
  <img src="covers/clay.svg" alt=""><span class="cover-glyph" aria-hidden="true">${quickgenIcons['image-plus']}</span>
  <input name="cover" type="file" accept="image/png,image/jpeg,image/webp" aria-label="更换封面" title="点击更换封面">
  <input name="name" aria-label="预设标题" title="点击修改标题" value="新预设" required maxlength="24">
 </div>
 <button class="add-preset" ${item?'':'disabled'} type="submit" title="添加到面板" aria-label="添加到面板">${quickgenIcons.plus}</button>
</form>`;
const form=content.querySelector('form'),preview=form.querySelector('.preset-preview img'),draft=item?structuredClone(item):{outputCount:1};
let binding=null,modelChange=null,saveButton=null;
function markDirty(){
 if(!item||disposed)return;
 const current=slots.map(s=>s.image).filter(Boolean);
 const changed=form.elements.prompt.value!==item.prompt||form.elements.name.value!==item.name||cover!==(item.cover||'')||
  JSON.stringify(current)!==JSON.stringify(initialRefs)||modelChange!==null||['imageBinding','panelAspect','imageParameters','outputCount'].some(k=>JSON.stringify(draft[k]??null)!==JSON.stringify(item[k]??null));
 if(changed!==dirty)invoke('set_preset_draft_open',{open:changed}).catch(report);
 dirty=changed;if(saveButton)saveButton.disabled=!changed;
}
if(item){
 const error=document.createElement('p');error.className='editor-error';error.setAttribute('role','alert');form.append(error);
 preview.src=cardCover(item);form.elements.prompt.value=item.prompt;form.elements.name.value=item.name;
 form.addEventListener('input',e=>{if(e.target.type!=='file')markDirty();});
 if(item.imageBinding){try{binding=await invoke('gateway_image_binding',{reference:item.imageBinding});}catch(error){report(error);}}
}

const params=form.querySelector('.preset-parameters');
function drawParams(){params.replaceChildren();renderPresetParameters(binding,draft,(name,choices,current,field)=>{
 const group=document.createElement('div');group.setAttribute('role','group');group.setAttribute('aria-label',name);params.append(group);
 for(const [title,value,disabled=false] of choices){
  const button=document.createElement('button');button.type='button';button.disabled=disabled;
  button.setAttribute('aria-pressed',String(!disabled&&value===current));button.setAttribute('aria-label',title);
  button.title=disabled?'尚未绑定支持此选项的模型':title;
  if(value===null)button.innerHTML=quickgenIcons['wand-sparkles'];else button.textContent=title;
  if(field&&!disabled)button.onclick=()=>{
   if(field==='size'){draft.imageParameters={...draft.imageParameters};if(value)draft.imageParameters.size=value;else delete draft.imageParameters.size;draft.panelAspect='follow';}
   else draft[field==='aspect'?'panelAspect':field]=value;
   markDirty();drawParams();
  };
  group.append(button);
 }
});}
drawParams();
form.elements.name.onfocus=()=>form.elements.name.select();
const draftId=crypto.randomUUID();
let coverTask=Promise.resolve(),coverError=null,coverSequence=0,saved=false;
const coverInput=form.elements.cover;
let pickerOpen=false;
function finishPicker(){
 if(!pickerOpen)return;
 pickerOpen=false;invoke('set_cover_picker_open',{open:false}).catch(report);
}
function wirePicker(input){input.onclick=async e=>{
 e.preventDefault();
 if(pickerOpen)return;
 pickerOpen=true;
 try{
  await invoke('set_cover_picker_open',{open:true});
  input.showPicker();
 }catch(error){finishPicker();report(error);}
};
input.addEventListener('cancel',finishPicker);}
wirePicker(coverInput);

form.elements.cover.onchange=e=>{
 finishPicker();
 const sequence=++coverSequence,file=e.target.files[0];cover='';coverError=null;message.textContent='';
 coverTask=(async()=>{
  if(!file){cover=item?.cover||'';preview.src=item?cardCover(item):'covers/clay.svg';return;}
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('请选择 5 MB 以内的 PNG/JPG/WebP');
  const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('封面读取失败'));r.readAsDataURL(file)});
  const img=new Image();img.src=data;await img.decode();
  if(sequence===coverSequence){cover=data;preview.src=data;markDirty();}
 })().catch(e=>{if(sequence===coverSequence){coverError=e instanceof DOMException?Error('封面图片损坏或格式不支持'):e;report(coverError)}});
};
const slots=[],slotList=form.querySelector('.reference-slots'),more=form.querySelector('.more-references');
function numberSlots(){
 let next=2;
 for(const slot of slots){
  const number=slot.image?next++:null;
  slot.badge.textContent=number?'图 '+number:'';
  slot.input.setAttribute('aria-label',number?'更换图 '+number:'添加参考图');
  slot.input.title=number?'更换图 '+number:'添加参考图';
 }
}
function addSlot(existing){
 const tile=document.createElement('div');tile.className='reference-tile';
 tile.innerHTML=`<label><span>${quickgenIcons['image-plus']}</span><img alt="参考图" hidden><input name="reference" type="file" accept="image/png,image/jpeg,image/webp"></label><small></small><button type="button" class="clear-reference" title="移除参考图" aria-label="移除参考图" hidden>${quickgenIcons.x}</button>`;
 slotList.append(tile);
 const slot={input:tile.querySelector('input'),badge:tile.querySelector('small'),image:null,pending:Promise.resolve(),error:null,sequence:0};
 const thumb=tile.querySelector('img'),clear=tile.querySelector('button');
 slots.push(slot);wirePicker(slot.input);numberSlots();
 if(existing){slot.image=existing;clear.hidden=false;numberSlots();
  invoke('preset_reference_preview',{id:existing,presetId:item.id}).then(result=>{if(slot.image===existing&&!disposed){thumb.src=result.data;thumb.hidden=false;}}).catch(report);}
 clear.onclick=()=>{slot.sequence++;slot.image=null;slot.error=null;slot.input.value='';thumb.hidden=true;thumb.removeAttribute('src');clear.hidden=true;message.textContent='';numberSlots();markDirty();};
 slot.input.onchange=()=>{
  finishPicker();const file=slot.input.files[0];if(!file)return;
  const seq=++slot.sequence;slot.error=null;message.textContent='';
  slot.pending=(async()=>{
   if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('参考图请选择 5 MB 以内的 PNG/JPG/WebP');
   const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('参考图读取失败'));reader.readAsDataURL(file);});
   const img=new Image();img.src=data;await img.decode();
   if(seq===slot.sequence){slot.image=[data,file.name];thumb.src=data;thumb.hidden=false;clear.hidden=false;numberSlots();markDirty();}
  })().catch(error=>{if(seq===slot.sequence){slot.error=error;clear.hidden=false;report(error);}});
 };
 return tile;
}
const initialRefs=item?.referenceResourceIds||(item?.referenceResourceId?[item.referenceResourceId]:[]);
for(let i=0;i<Math.max(5,initialRefs.length);i++)addSlot(initialRefs[i]);
const refNav=form.querySelector('.reference-nav'),[prevPage,nextPage]=refNav.children;
function updateReferenceNav(){
 const end=slotList.scrollWidth-slotList.clientWidth;
 refNav.hidden=end<=1;prevPage.disabled=slotList.scrollLeft<=1;nextPage.disabled=slotList.scrollLeft>=end-1;
}
function scrollReferences(distance){slotList.scrollLeft+=distance;updateReferenceNav();}
prevPage.onclick=()=>scrollReferences(-slotList.clientWidth);
nextPage.onclick=()=>scrollReferences(slotList.clientWidth);
slotList.addEventListener('scroll',updateReferenceNav);
slotList.addEventListener('wheel',event=>{
 if(event.ctrlKey||event.shiftKey||Math.abs(event.deltaX)>Math.abs(event.deltaY)||!event.deltaY)return;
 const before=slotList.scrollLeft;
 scrollReferences(event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?slotList.clientWidth:1));
 if(slotList.scrollLeft!==before)event.preventDefault();
},{passive:false});
const observer=window.ResizeObserver&&new window.ResizeObserver(updateReferenceNav);observer?.observe(slotList);
more.onclick=()=>{addSlot();slotList.scrollLeft=slotList.scrollWidth;updateReferenceNav();};
if(item){
 if(item.generationType==='text-to-image')for(const el of form.querySelectorAll('.reference-heading,.reference-strip'))el.hidden=true;
 return setupVersionEditor();
}
const choices=await invoke('preset_model_choices');
const types=form.querySelector('.preset-types'),models=form.querySelector('.preset-bindings'),configureButton=form.elements.configureBinding;
let configure=false,available=[];
function addChoice(group,name,value,caption,required,checked=false){
 const label=document.createElement('label'),input=document.createElement('input'),text=document.createElement('span');
 input.type='radio';input.name=name;input.value=value;input.required=required;input.checked=checked;
 text.textContent=caption;label.append(input,text);group.append(label);
}
addChoice(types,'generationType','text-to-image','文生图',true);
addChoice(types,'generationType','image-to-image','图生图',true);
function updateCreateBindings(){
 const type=form.elements.generationType.value,text=type==='text-to-image';
 models.replaceChildren();models.hidden=!type;configureButton.hidden=!type||!choices.length;
 for(const el of form.querySelectorAll('.reference-heading,.reference-strip'))el.hidden=!type||text;
 if(!type)return;
 available=choices.flatMap(c=>{
  if(configure)return [{model:c.model,connection:c.connection,policy:{model:c.model,sizes:[],qualities:[],response_format:null}}];
  const versions=c.versions.filter(v=>v.binding.capability_id===(text?'image-generate':'image-edit'));
  return versions.map(v=>({model:c.model,connection:c.connection,binding:v.binding,showRevision:versions.length>1}));
 });
 if(!text&&!configure)addChoice(models,'createBinding','','未绑定',false,true);
 for(const [i,v] of available.entries()){
  const caption=v.model+' · '+v.connection+(v.showRevision?' · '+v.binding.revision.slice(0,8):'');
  addChoice(models,'createBinding',String(i),caption,text||configure);
 }
 if(!models.childElementCount)models.textContent=configure?'暂无可配置模型':'暂无文生图绑定';
 configureButton.textContent=configure?'选择已有绑定':'配置新绑定';
}
types.onchange=()=>{configure=false;updateCreateBindings();};
configureButton.onclick=()=>{configure=!configure;updateCreateBindings();};
updateCreateBindings();
form.querySelector('[type=submit]').disabled=false;
form.onsubmit=async e=>{
 e.preventDefault();const button=form.querySelector('[type=submit]');if(button.disabled)return;
 const type=form.elements.generationType.value,chosen=models.querySelector('input:checked'),selected=chosen?.value?available[Number(chosen.value)]:null;
 if(!saved&&(!type||((type==='text-to-image'||configure)&&!selected))){fail(!type?'请选择预设类型':'请选择模型绑定');return;}
 types.inert=models.inert=true;configureButton.disabled=true;
 button.disabled=true;form.elements.cover.disabled=true;slotList.inert=true;more.disabled=true;
 try{if(!saved){await Promise.all([coverTask,...slots.map(slot=>slot.pending)]);const refError=slots.find(slot=>slot.error)?.error;if(coverError||refError)throw coverError||refError;const images=type==="text-to-image"?[]:slots.map(slot=>slot.image).filter(Boolean);const name=form.elements.name.value.trim(),prompt=form.elements.prompt.value.trim()||(images.length?'请结合参考图处理输入原图。':'');if(!name||!prompt)throw Error('请填写标题，并添加提示词或参考图');const ability={id:draftId,name,prompt,cover,outputCount:draft.outputCount,generationType:type};if(selected){
 ability.imageBinding=selected.binding||await invoke('register_preset_binding',{connection:selected.connection,policy:selected.policy,text:ability.generationType==='text-to-image'});
 }if(images.length)await invoke('add_reference_preset',{ability,images});else await save(ability);saved=true;form.elements.name.disabled=true;form.elements.prompt.disabled=true;button.title='关闭';button.setAttribute('aria-label','关闭');button.innerHTML=quickgenIcons.x}await invoke('close_manager')}
 catch(e){fail(e);types.inert=models.inert=saved;configureButton.disabled=saved;button.disabled=false;form.elements.cover.disabled=saved;slotList.inert=saved;more.disabled=saved}
};
async function setupVersionEditor(){
 const tabs=document.createElement('div');tabs.className='version-tabs';tabs.setAttribute('role','tablist');
 form.prepend(tabs);form.prepend(form.querySelector('.preset-preview'));
 const model=document.createElement('select');model.className='version-model';model.setAttribute('aria-label','模型');form.insertBefore(model,params);
 const choices=await invoke('preset_model_choices');
 const models=[{label:'模型 · 未绑定',reference:null,policy:null}];
 for(const choice of choices){
  const compatible=choice.versions.filter(v=>v.binding.capability_id===(item.generationType==="text-to-image"?"image-generate":"image-edit"));
  const versions=item.generationType==='text-to-image'?compatible:compatible.length?compatible:[null];
  for(const v of versions){
   const policy={model:choice.model,sizes:v?.sizes||[],qualities:v?.qualities||[],response_format:v?.response_format||null};
   models.push({label:choice.model,connection:choice.connection,reference:v?.binding,policy});
  }
 }
 const matches=m=>item.imageBinding&&m.reference&&m.reference.connection_id===item.imageBinding.connection_id&&m.reference.revision===item.imageBinding.revision&&m.reference.capability_id===item.imageBinding.capability_id;
 if(item.imageBinding&&!models.some(matches))models.push({label:binding?.policy.model||'当前绑定不可用',reference:item.imageBinding,policy:binding?.policy});
 for(const [i,m] of models.entries()){
  const option=document.createElement('option');option.value=i;option.textContent=m.label;
  if(models.filter(n=>n.label===m.label).length>1)option.textContent+=' · '+(m.connection||m.reference.connection_id)+' · '+(m.reference?.revision||'默认');
  model.append(option);if(matches(m))model.value=i;
 }
 model.onchange=()=>{const m=models[Number(model.value)];binding=m.policy?{policy:m.policy}:null;
  modelChange=m.policy&&!m.reference?[m.connection,m.policy]:null;draft.imageBinding=m.reference||null;
  delete draft.imageParameters;delete draft.panelAspect;markDirty();drawParams();};
 const footer=document.createElement('div');footer.className='version-actions';form.querySelector('.add-preset').replaceWith(footer);
 function action(icon,label,click){const b=document.createElement('button');b.type='button';b.innerHTML=quickgenIcons[icon];b.title=label;b.setAttribute('aria-label',label);b.onclick=click;footer.append(b);return b;}
 const pin=action('pin','',()=>run(async()=>{await togglePin(item);paintPin(pin,item);}));
 paintPin(pin,item);
 action('copy','复制为新卡',()=>run(()=>commit('copy')));
 const active=item.activeVersion||1;
 const removeVersion=action('file-minus-2','删除当前版本',()=>requestDelete('deleteVersion'));
 removeVersion.disabled=(item.versions||[item]).filter(Boolean).length<2;
 if(removeVersion.disabled)removeVersion.title='仅剩一个版本，可删除整张预设';
 action('trash-2','删除整张预设',()=>requestDelete('deletePreset'));
 async function requestDelete(action){
  const whole=action==='deletePreset';
  const caption=whole?'删除「'+item.name+'」及全部版本？':'删除「'+item.name+'」的 v'+active+'？';
  if(locked||!await confirmAction(caption+(dirty?' 未保存的修改也会丢弃。':''),whole?'删除预设':'删除版本'))return;
  await run(async()=>{
   await invoke('preset_edit',{edit:{action,expected:item,target:active}});
   dirty=false;
   if(whole)await actions.afterDelete();else{await invoke('set_preset_draft_open',{open:false});await actions.refresh(item.id);}
  });
 }
 saveButton=action('check','保存新版本',()=>run(()=>commit('save')));saveButton.disabled=true;
 async function run(work){if(locked)return;locked=true;form.inert=true;report('');try{await work();}catch(error){report(error);}finally{locked=false;form.inert=false;}}
 async function mayLeave(){
  return !dirty||await confirmAction('放弃未保存的修改？','放弃');
 }
 async function confirmAction(caption,confirmLabel){
  if(form.querySelector('.draft-question'))return false;
  const box=document.createElement('div');box.className='draft-question';
  const text=document.createElement('span');text.textContent=caption;
  const cancel=document.createElement('button'),discard=document.createElement('button');
  cancel.type=discard.type='button';cancel.textContent='取消';discard.textContent=confirmLabel;
  box.append(text,cancel,discard);form.prepend(box);for(const child of form.children)if(child!==box)child.inert=true;cancel.focus();
  return new Promise(resolve=>{for(const [b,value] of [[cancel,false],[discard,true]])b.onclick=()=>{box.remove();for(const child of form.children)child.inert=false;resolve(value);};});
 }
 for(let v=1;v<=(item.versions?.length||1);v++){
  if(item.versions&&!item.versions[v-1])continue;
  const tab=document.createElement('button');tab.type='button';tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(v===(item.activeVersion||1)));
  tab.innerHTML=quickgenIcons.library;tab.append('v'+v);tabs.append(tab);
  tab.onclick=async()=>{if(locked||v===(item.activeVersion||1)||!await mayLeave())return;await run(()=>commit('switch',v));};
 }
 if(form.closest('.library-editor')){
  const fields=document.createElement('div');fields.className='preset-detail-fields';
  const feedback=form.querySelector('.editor-error');
  for(const field of [...form.children])if(field!==footer&&field!==feedback)fields.append(field);
  form.replaceChildren(fields,feedback,footer);
 }
 tabs.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
 async function commit(action,target=0){
  await Promise.all([coverTask,...slots.map(slot=>slot.pending)]);
  if(action!=='switch'){
   const err=coverError||slots.find(s=>s.error)?.error;if(err)throw err;
   draft.name=form.elements.name.value.trim();draft.prompt=form.elements.prompt.value.trim()||(slots.some(s=>s.image)?'请结合参考图处理输入原图。':'');draft.cover=cover;
   if(!draft.name||!draft.prompt)throw Error('请填写标题，并添加提示词或参考图');
  }
  const data={...draft};delete data.versions;
  if(action==='copy'){data.name=Array.from(data.name).slice(0,21).join('')+' 副本';}
  if(action==='copy'&&!data.cover)data.coverPreset=item.coverPreset||item.id;
  const id=await invoke('preset_edit',{edit:{action,expected:item,draft:data,target,new_id:draftId,references:slots.map(s=>s.image).filter(Boolean),model:modelChange}});
  dirty=false;await invoke('set_preset_draft_open',{open:false});await actions.refresh(id);
 }
 form.onsubmit=e=>{e.preventDefault();if(dirty)saveButton.click();};
 return {busy:()=>locked,mayLeave,deletePreset:()=>requestDelete('deletePreset'),dispose:()=>{disposed=true;observer?.disconnect();}};
}

}
