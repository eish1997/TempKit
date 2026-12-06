const $=s=>document.querySelector(s);
const world=$('#world'), stage=$('#stage'), view=$('#view'), wires=$('#wires');
const promptText='将输入图像转为复古丝网版画。保留主体轮廓，用青绿层叠表现远山，暖朱色点亮天空，叠加细微纸纹。';
const photo='<img class="photo" src="ridge.jpg" alt="山色版画参考图">';
const nodes=[{kind:'source',x:100,y:318},{kind:'preset',x:400,y:304},{kind:'sink',x:740,y:324}];
let links=[[0,1],[1,2]], pending=null, scale=1;
const layouts=[[[-128,-164],[102,-191],[-16,165]],[[-220,-170],[220,-164],[220,118]],[[-224,-174],[6,-174],[236,-174]]];
const content=[['提示词',promptText],['参考图',photo],['参数设置','<div class="params">画幅<b>3 : 2</b></div><div class="params">分辨率<b>1K</b></div><div class="params">结果数量<b>1 张</b></div>']];
const variant=0;
const presets=[
 ['clay','白模转写实','保留模型轮廓和相机角度，补足自然光照与真实材质。'],
 ['material','材质替换','保留结构和光照，将表面替换为参考图的材质。'],
 ['character','角色精修','保留人物姿态和五官，细化轮廓和明暗层次。'],
 ['mood','场景氛围','保留原图构图，参考远山的青绿色调与暖色落日，调整场景光照。'],
 ['expand','图片扩展','沿画面边缘延展场景，保持透视、光照和纹理连续。'],
 ['style','风格迁移',promptText]
];
const referenceSet=[
 {src:'ridge.jpg',name:'落日青山'},
 {src:'mist.jpg',name:'雾中山脊'},
 {src:'dusk.jpg',name:'暮色层峦'}
];
function references(index){return index===3?referenceSet:referenceSet.slice(0,1)}
function referenceImage(ref){return '<img class="photo" src="'+ref.src+'" alt="'+ref.name+'">'}
function referenceGallery(refs){
 return '<h3>参考图 <span>'+refs.length+' 张</span></h3><div class="ref-grid">'+refs.map(ref=>'<button class="thumb" title="放大'+ref.name+'" data-ref="'+ref.src+'">'+referenceImage(ref)+'</button>').join('')+'</div>';
}
const preview=document.createElement('dialog');
preview.className='ref-preview';
preview.innerHTML='<img><form method="dialog"><span></span><button>关闭</button></form>';
document.body.append(preview);
const cover=key=>'../../desktop/ui/covers/'+key+'.svg';
const tile=(index,draggable=false)=>{const [key,label]=presets[index];return '<div class="ability" draggable="'+draggable+'" data-index="'+index+'"><img draggable="false" src="'+cover(key)+'" alt=""><span>'+label+'</span></div>'};
$('#abilities').innerHTML=presets.map((_,i)=>tile(i,true)).join('');
document.querySelectorAll('[data-icon]').forEach(b=>b.innerHTML=window.quickgenIcons[b.dataset.icon]||'');
$('#theme').onclick=()=>document.body.classList.toggle('light');
function port(type,id){return '<button class="port '+type+(type==='output'&&pending===id?' selected':'')+'" data-port="'+type+'" aria-label="'+(type==='input'?'输入口':'输出口')+'"></button>'}
function draw(){
 stage.replaceChildren();
 nodes.forEach((n,id)=>{
 const box=document.createElement('article');box.className='box '+n.kind;box.dataset.id=id;
 box.style.cssText+=';left:'+n.x+'px;top:'+n.y+'px';
 if(n.kind==='preset'){
  box.innerHTML=tile(n.preset??3)+port('input',id)+port('output',id);
  const face=box.querySelector('.ability');
  face.tabIndex=0;
  face.setAttribute('role','button');
  face.setAttribute('aria-expanded',String(!!n.open));
 }
 else{box.style.width='126px';box.innerHTML=n.kind==='source'?photo+port('output',id):'<small>输出口</small><strong>图像结果</strong>'+port('input',id)}
 stage.append(box);
 if(n.open)content.forEach(([title,body],i)=>{const leaf=document.createElement('div'),[dx,dy]=layouts[variant][i];leaf.className='box leaf';leaf.dataset.owner=id;leaf.style.left=n.x+dx+'px';leaf.style.top=n.y+dy+'px';leaf.innerHTML='<h3>'+title+'</h3>'+(i===0?presets[n.preset??3][2]:body);if(i===1){const refs=references(n.preset??3);leaf.classList.toggle("multi-ref",refs.length>1);leaf.innerHTML=referenceGallery(refs)}stage.append(leaf)});
 });linework()
}
function linework(){
 let paths='';
 const box=id=>stage.querySelector('[data-id="'+id+'"]');
 for(const [source,target] of links){
  const from=box(source), to=box(target);
  const x=from.offsetLeft+from.offsetWidth, y=from.offsetTop+from.offsetHeight/2;
  const endX=to.offsetLeft, endY=to.offsetTop+to.offsetHeight/2;
  const bend=Math.max(32,Math.min(120,Math.abs(endX-x)*0.45));
  paths+='<path class="flow-wire" d="M '+x+' '+y+' C '+(x+bend)+' '+y+', '+(endX-bend)+' '+endY+', '+endX+' '+endY+'"/>';
 }
 for(const leaf of stage.querySelectorAll('.leaf')){
  const owner=box(leaf.dataset.owner);
  const above=leaf.offsetTop<owner.offsetTop;
  const endX=leaf.offsetLeft+leaf.offsetWidth/2;
  const center=owner.offsetLeft+owner.offsetWidth/2;
  const x=center+(above?Math.sign(endX-center)*24:0);
  const y=owner.offsetTop+(above?0:owner.offsetHeight);
  const endY=leaf.offsetTop+(above?leaf.offsetHeight:0);
  const midY=(y+endY)/2;
  const turn=Math.sign(endX-x);
  const rise=Math.sign(endY-y);
  const radius=Math.min(10,Math.abs(endX-x)/2,Math.abs(endY-y)/2);
  paths+='<path class="detail-wire" d="M '+x+' '+y+' V '+(midY-rise*radius)+' Q '+x+' '+midY+' '+(x+turn*radius)+' '+midY+' H '+(endX-turn*radius)+' Q '+endX+' '+midY+' '+endX+' '+(midY+rise*radius)+' V '+endY+'"/>';
 }
 wires.innerHTML=paths
}
stage.onclick=e=>{
 const thumb=e.target.closest('.thumb');
 if(thumb){
  const img=thumb.querySelector('img');
  preview.querySelector('img').src=img.src;
  preview.querySelector('img').alt=img.alt;
  preview.querySelector('span').textContent=img.alt;
  preview.showModal();return;
 }
 const b=e.target.closest('[data-id]');if(!b)return;const id=Number(b.dataset.id);
 if(b.classList.contains('preset')&&!e.target.closest('.port')&&!nodes[id].open){
  nodes[id].open=true;draw();
  stage.querySelector('[data-id="'+id+'"] .ability').focus({preventScroll:true});
 }
 if(e.target.dataset.port==='output'){pending=pending===id?null:id;$('#hint').textContent=pending===null?'已取消连线。':'请选择目标节点的输入口。';draw()}
 if(e.target.dataset.port==='input'&&pending!==null&&pending!==id){links=links.filter(pair=>pair[1]!==id);links.push([pending,id]);pending=null;$('#hint').textContent='已连接。';draw()}
};
function dismissOutside(target){
 const id=nodes.findIndex(n=>n.open);
 if(id<0||preview.contains(target))return;
 const owner=target?.closest?.('[data-owner], [data-id]');
 if(owner && Number(owner.dataset.owner??owner.dataset.id)===id)return;
 nodes[id].open=false;
 stage.querySelectorAll('[data-owner="'+id+'"]').forEach(el=>el.remove());
 stage.querySelector('[data-id="'+id+'"] .ability').setAttribute('aria-expanded','false');
 linework();
}
document.addEventListener('pointerdown',e=>dismissOutside(e.target),true);
document.addEventListener('focusin',e=>dismissOutside(e.target));
window.addEventListener('blur',()=>{if(preview.open)preview.close();dismissOutside(null)});
stage.onkeydown=e=>{
 if(e.target.matches('.preset .ability') && (e.key==='Enter'||e.key===' ')){
  e.preventDefault();e.target.click();
 }
};
let drag;
stage.onpointerdown=e=>{
 const box=e.target.closest('[data-id]');
 if(!box||e.button!==0||e.target.closest('.port'))return;
 const n=nodes[box.dataset.id];
 drag={n,x:e.clientX,y:e.clientY,left:n.x,top:n.y,moving:false};
};
stage.onpointermove=e=>{
 if(!drag||!e.buttons)return;
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
 if(!drag.moving && Math.hypot(dx,dy)<4)return;
 if(!drag.moving){drag.moving=true;stage.setPointerCapture(e.pointerId)}
 drag.n.x=Math.max(12,Math.min(780,drag.left+dx/scale));
 drag.n.y=Math.max(50,Math.min(520,drag.top+dy/scale));
 draw();
};
window.addEventListener('pointerup',()=>drag=null);
window.addEventListener('pointercancel',()=>drag=null);
$('#abilities').ondragstart=e=>{const card=e.target.closest('.ability');if(!card)return;const i=Number(card.dataset.index);e.dataTransfer.setData('application/x-tempkit-prototype',String(i));e.dataTransfer.setData('text/plain',presets[i][2])};
function accept(e){if(e.dataTransfer.types.includes('application/x-tempkit-prototype'))e.preventDefault()}
view.ondragover=accept;view.ondrop=e=>{if(!e.dataTransfer.getData('application/x-tempkit-prototype'))return;e.preventDefault();const rect=world.getBoundingClientRect();nodes.push({kind:'preset',preset:Number(e.dataTransfer.getData('application/x-tempkit-prototype')),x:Math.max(12,Math.min(780,(e.clientX-rect.left)/scale-100)),y:Math.max(50,Math.min(520,(e.clientY-rect.top)/scale-25))});draw()};
const entry=$('textarea');entry.ondragover=accept;entry.ondrop=e=>{if(!e.dataTransfer.getData('application/x-tempkit-prototype'))return;e.preventDefault();entry.setRangeText(e.dataTransfer.getData('text/plain'),entry.selectionStart,entry.selectionEnd,'end');$('#attachments').insertAdjacentHTML('beforeend',references(Number(e.dataTransfer.getData('application/x-tempkit-prototype'))).map(referenceImage).join(''))};
let zoom=1;
function resize(){
 const fit=Math.min(view.clientWidth/1000,view.clientHeight/650,1.4);
 scale=fit*zoom;
 world.style.transform='scale('+scale+')';
 world.style.top=Math.max(0,(view.clientHeight-650*scale)/2)+'px';
 $('#zoom-value').textContent=Math.round(scale*100)+'%';
}
$('#zoom-out').onclick=()=>{zoom=Math.max(.5,zoom/1.2);resize()};
$('#zoom-in').onclick=()=>{zoom=Math.min(3,zoom*1.2);resize()};
$('#zoom-value').onclick=()=>{zoom=zoom/scale;resize()};
$('#fit').onclick=()=>{zoom=1;view.scrollTo(0,0);resize()};
window.onresize=resize;draw();resize();
