const ui='../../desktop/ui/';
const assets=[
 ['clay','白模转写实','图生图','将白模场景转成写实效果'],
 ['material','材质替换','图生图','修改物体材质与表面属性'],
 ['mood','场景氛围','图生图','调整灯光、天气与环境'],
 ['notes','便签','工具','在桌面记录和整理文字','panel-top'],
 ['ink','画笔','工具','在桌面画线和标注','settings-2'],
 ['arke','Arke','工具','打开文件管理器','arke-icon.svg'],
 ['agent-demo','整理素材清单','Agent 任务','输入一组素材，整理为一份清单。此卡用于预览未来类型。','library']
];
const get=id=>document.getElementById(id);
const dlg=get('library'), grid=get('cards');
let filter='全部';
let pins=new Set(['clay','notes','mood']);
try{const saved=JSON.parse(localStorage.getItem('tempkit.assetLibrary.demo'));if(Array.isArray(saved))pins=new Set(saved)}catch{}
// Example tags supplied by the authoring agent when preparing these assets.
const initialTags={clay:['建筑','写实'],material:['材质','建筑'],mood:['光照','场景'],notes:['记录'],ink:['标注'],arke:['素材整理'],'agent-demo':['素材整理','清单']};
const tagKey='tempkit.assetLibrary.demo.tags.v1';
let tagData={};
try{tagData=JSON.parse(localStorage.getItem(tagKey))||{}}catch{}
let activeTag='';
function tagsFor(id){
 if(!tagData[id])tagData[id]=Object.fromEntries(initialTags[id].map(name=>[name,'agent']));
 return tagData[id];
}
function tagIdentity(value){return value.normalize('NFKC').trim().toLowerCase()}
function saveTag(id,value,source){
 const name=value.normalize('NFKC').trim();
 if(!name)return;
 const tags=tagsFor(id);
 const existing=Object.keys(tags).find(key=>tagIdentity(key)===tagIdentity(name));
 if(existing && (tags[existing]!=='removed'||source==='agent'))return;
 Object.defineProperty(tags,existing||name,{value:source,writable:true,enumerable:true,configurable:true});
 persistTags();
}
function persistTags(){try{localStorage.setItem(tagKey,JSON.stringify(tagData))}catch{}}
function tagNames(id){return Object.keys(tagsFor(id)).filter(name=>tagData[id][name]!=='removed')}
let filterTimer;
function editTag(id,button,previous=''){
 clearTimeout(filterTimer);
 const input=document.createElement('input');
 input.className='tag-input';input.placeholder='新标签';input.value=previous;
 input.setAttribute('aria-label',previous?'编辑标签':'新标签');
 button.replaceWith(input);input.focus();input.select();
 input.onblur=()=>input.replaceWith(button);
 input.onkeydown=e=>{
  if(e.isComposing||e.keyCode===229)return;
  if(e.key!=='Enter'&&e.key!=='Escape')return;
  e.preventDefault();e.stopPropagation();
  if(e.key==='Escape'){input.replaceWith(button);button.focus();return}
  const next=input.value.normalize('NFKC').trim();
  if(previous!==next){
   if(previous)tagsFor(id)[previous]='removed';
   if(next)saveTag(id,next,'user');
   persistTags();
   if(previous && activeTag===previous){
    activeTag=tagNames(id).find(name=>tagIdentity(name)===tagIdentity(next))||'';
   }
  }
  render();grid.querySelector('.tag-add[data-asset="'+id+'"]')?.focus();
 };
}
function tagList(id){
 const list=document.createElement('div');list.className='tags';
 for(const name of tagNames(id)){
  const chip=document.createElement('button');chip.className='chip';chip.textContent=name;
  chip.title='单击筛选，双击编辑';chip.setAttribute('aria-keyshortcuts','F2');
  chip.onclick=e=>{
   clearTimeout(filterTimer);
   const filterByTag=()=>{if(chip.isConnected){activeTag=name;render()}};
   if(e.detail===0)filterByTag();
   else if(e.detail===1)filterTimer=setTimeout(filterByTag,500);
  };
  chip.ondblclick=()=>editTag(id,chip,name);
  chip.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();editTag(id,chip,name)}};
  list.append(chip);
 }
 const add=document.createElement('button');add.className='tag-add';add.dataset.asset=id;
 add.title='添加标签';add.setAttribute('aria-label',add.title);add.innerHTML=quickgenIcons.plus;
 add.onclick=()=>editTag(id,add);
 list.append(add);return list;
}
function group(row){return row[2]==='工具'?'工具':'预设'}
let presetType='';
const types=get('preset-types');
const presetKinds=new Set(assets.filter(row=>group(row)==='预设').map(row=>row[2]));
for(const type of ['',...presetKinds]){
 const button=document.createElement('button');
 button.textContent=type||'全部类型';
 button.dataset.kind=type;
 button.onclick=()=>{presetType=type;render()};
 types.append(button);
}
function face(row){
 const button=document.createElement('button');
 button.className='face';button.setAttribute('aria-label',row[1]);
 const art=row[4]==='arke-icon.svg'?'<img src="'+ui+'arke-icon.svg" alt="">':quickgenIcons[row[4]];
 const cover=row[0]==='mood'?'../preset-flow/ridge.jpg':ui+'covers/'+row[0]+'.svg';
 button.innerHTML=row[4]?'<span class="symbol">'+art+'</span>':'<img class="cover" src="'+cover+'" alt="">';
 const name=document.createElement('b');name.textContent=row[1];button.append(name);
 button.onclick=()=>{if(!dlg.open)dlg.showModal()};
 return button;
}
// Choose breaks for the whole set so a short tail can borrow from earlier rows.
function layoutCards(){
 const cards=Array.from(grid.children);
 const width=grid.getBoundingClientRect().width;
 if(!width||!cards.length)return;
 const gap=parseFloat(getComputedStyle(grid).columnGap);
 const target=Math.min(164,width);
 const ratios=cards.map(card=>Number(card.dataset.ratio)||1);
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
new ResizeObserver(layoutCards).observe(grid);
function render(){
 const query=get('search').value.trim().toLowerCase();
 types.hidden=filter!=='预设';
 types.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.kind===presetType)));
 const visible=assets.filter(row=>(filter==='全部'||filter===group(row)||(filter==='面板中'&&pins.has(row[0])))&&(filter!=='预设'||!presetType||row[2]===presetType)&&(!activeTag||tagNames(row[0]).includes(activeTag))&&[...row.slice(1,4),...tagNames(row[0])].join(' ').toLowerCase().includes(query));
 const active=get('active-tag');active.hidden=!activeTag;active.textContent=activeTag+' ×';active.title='清除标签筛选';active.onclick=()=>{activeTag='';render()};
 grid.replaceChildren();get('empty').hidden=visible.length>0;get('count').textContent=visible.length+' 项';
 for(const row of visible){
  const card=document.createElement('article');card.className='card';card.append(face(row));
  const image=card.querySelector('img.cover');
  if(image){
   card.dataset.ratio=String(160/108);
   const measure=()=>{if(image.naturalHeight){card.dataset.ratio=String(image.naturalWidth/image.naturalHeight);layoutCards()}};
   image.addEventListener('load',measure,{once:true});if(image.complete)measure();
  }
  const meta=document.createElement('div');meta.className='meta';meta.textContent=row[2];
  const pin=document.createElement('button');pin.className='pin';pin.innerHTML=quickgenIcons.pin;
  pin.title=pins.has(row[0])?'移出面板':'加入面板';pin.setAttribute('aria-label',row[1]+'：'+pin.title);pin.setAttribute('aria-pressed',String(pins.has(row[0])));
  pin.onclick=()=>{if(pins.has(row[0]))pins.delete(row[0]);else pins.add(row[0]);try{localStorage.setItem('tempkit.assetLibrary.demo',JSON.stringify([...pins]))}catch{}render();};
  const caption=document.createElement('div');caption.className='caption';
  caption.append(card.querySelector('.face b'),tagList(row[0]));
  card.append(meta,pin,caption);grid.append(card);
 }
 layoutCards();
 document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.type===filter)));
 get('mini').replaceChildren(...assets.filter(a=>pins.has(a[0])).map(face));
}
get('open').onclick=()=>dlg.showModal();get('close').onclick=()=>dlg.close();
get('search').oninput=render;
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{filter=b.dataset.type;render()});
render();dlg.showModal();
