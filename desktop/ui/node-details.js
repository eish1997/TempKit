'use strict';
window.quickgenNodeDetails=(()=>{
 const definitions=[
  ['prompt','提示词','text',s=>s.prompt],
  ['references','参考图','images',s=>s.referenceResourceIds],
  ['parameters','参数设置','pairs',s=>[
   ['画幅',s.panelAspect==='follow'?'跟随输入':s.panelAspect],
   ['尺寸',s.imageParameters?.size],['质量',s.imageParameters?.quality],['结果数量',s.outputCount]
  ].filter(([,value])=>value!=null&&value!=='')],
  ['negative','负面提示词','text',s=>s.negativePrompt]
 ];
 function mount({world,camera,read,onChange}){
  let active=null,opener=null;
  const dialog=document.createElement('dialog'),large=document.createElement('img'),closeButton=document.createElement('button');
  dialog.className='flow-preview';dialog.setAttribute('aria-label','参考图预览');closeButton.textContent='关闭';
  dialog.append(large,closeButton);document.body.append(dialog);closeButton.onclick=()=>dialog.close();
  let pressedBlank=false;
  dialog.onpointerdown=e=>{pressedBlank=e.target===dialog&&e.button===0;};
  dialog.onclick=e=>{if(pressedBlank&&e.target===dialog)dialog.close();pressedBlank=false;};
  dialog.onclose=()=>{large.removeAttribute('src');if(opener?.isConnected)opener.focus({preventScroll:true});opener=null;};
  dialog.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();dialog.close();}};
  const element=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text!==undefined)el.textContent=text;return el;};
  function close(){
   if(!active)return;
   const prior=active;active=null;opener=null;
   if(dialog.open)dialog.close();prior.face.setAttribute('aria-expanded','false');
   prior.layer.remove();onChange();
  }
  function inside(target){return active&&(active.face.contains(target)||active.layer.contains(target)||dialog.contains(target));}
  for(const type of ['focusin','pointerdown'])document.addEventListener(type,e=>{if(active&&!inside(e.target))close();},true);
  window.addEventListener('blur',close);
  function images(section,ids,node){
   const grid=element('div','node-thumbs');section.append(grid);
   ids.forEach((id,index)=>{
    const title='参考图 '+(index+1)+' / '+ids.length,button=element('button','node-thumb'),image=document.createElement('img');
    button.type='button';button.title=title;button.setAttribute('aria-label',title);image.alt=title;image.draggable=false;
    button.append(image);grid.append(button);
    async function load(){
     button.disabled=true;
     try{
      const {data}=await read(node.id,id);
      if(!button.isConnected)return;
      image.src=data;await image.decode();button.replaceChildren(image);
      button.onclick=()=>{opener=button;large.src=data;large.alt=title;dialog.showModal();closeButton.focus();};
     }catch{button.textContent='重试图 '+(index+1);button.onclick=load;}
     finally{button.disabled=false;}
    }
    load();
   });
  }
  function show(node,face){
   if(active?.face===face)return;
   close();
   const layer=element('div','node-details');world.append(layer);
   active={face,layer};face.setAttribute('aria-expanded','true');onChange();
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   svg.setAttribute('class','detail-links');layer.append(svg);
   const leaves=[];
   for(const [key,title,type,get] of definitions){
    const value=get(node.snapshot);
    if(!value?.length)continue;
    const leaf=element('section','node-detail');leaf.dataset.category=key;leaf.tabIndex=0;
    leaf.append(element('h3','',type==='images'?title+' · '+value.length+' 张':title));layer.append(leaf);
    if(type==='text')leaf.append(element('p','detail-text',value));
    if(type==='images')images(leaf,value,node);
    if(type==='pairs')for(const [label,val] of value){const row=element('div','detail-pair');row.append(element('span','',label),element('b','',val));leaf.append(row);}
    leaves.push(leaf);
   }
   layer.onpointerdown=e=>e.stopPropagation();
   layer.onwheel=e=>{if(e.target.closest('.node-detail')?.scrollHeight>e.target.closest('.node-detail')?.clientHeight)e.stopPropagation();};
   layer.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();face.focus();}};
   const {scale,tx,ty}=camera();
   const taken=[]; // Only sibling details reserve space.
   const cx=node.x+face.offsetWidth/2;
   for(const [index,leaf] of leaves.entries()){
    const w=leaf.offsetWidth,h=leaf.offsetHeight;
    let best=null;
    for(let row=0;row<=leaves.length;row++)for(const above of [index%2===0,index%2!==0])for(const col of [0,-1,1,-2,2]){
     const x=cx-w/2+col*(w+16),y=above?node.y-26-h-row*(h+18):node.y+face.offsetHeight+26+row*(h+18);
     const overlap=taken.reduce((sum,r)=>sum+Math.max(0,Math.min(x+w+6,r.x+r.w)-Math.max(x-6,r.x))*Math.max(0,Math.min(y+h+6,r.y+r.h)-Math.max(y-6,r.y)),0);
     const outside=Math.max(0,-(x*scale+tx))+Math.max(0,(x+w)*scale+tx-innerWidth)+Math.max(0,-(y*scale+ty))+Math.max(0,(y+h)*scale+ty-innerHeight);
     const cost=overlap*1000+outside*4+row*120+Math.abs(col)*80+(above===(index%2===0)?0:12);
     if(!best||cost<best.cost)best={cost,x,y,above};
    }
    const {x,y,above}=best;leaf.style.left=x+'px';leaf.style.top=y+'px';taken.push({x,y,w,h});
    const sy=above?node.y:node.y+face.offsetHeight,ey=above?y+h:y,mid=(sy+ey)/2;
    const endX=x+w/2,startX=cx+(above?Math.sign(endX-cx)*24:0);
    const turn=Math.sign(endX-startX),rise=Math.sign(ey-sy);
    const radius=Math.min(10,Math.abs(endX-startX)/2,Math.abs(ey-sy)/2);
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',`M ${startX} ${sy} V ${mid-rise*radius} Q ${startX} ${mid} ${startX+turn*radius} ${mid} H ${endX-turn*radius} Q ${endX} ${mid} ${endX} ${mid+rise*radius} V ${ey}`);
    svg.append(path);
   }
  }
  return {show,close};
 }
 return {mount};
})();
