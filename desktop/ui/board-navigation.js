(function(root){'use strict';
 function projection(items,view,width,height){
  const left=Math.min(view.x,...items.map(i=>i.x)),top=Math.min(view.y,...items.map(i=>i.y));
  const right=Math.max(view.x+view.width,...items.map(i=>i.x+i.width)),bottom=Math.max(view.y+view.height,...items.map(i=>i.y+i.height));
  const ratio=Math.min((width-12)/Math.max(1,right-left),(height-12)/Math.max(1,bottom-top));
  return{ratio,x:(width-(right-left)*ratio)/2-left*ratio,y:(height-(bottom-top)*ratio)/2-top*ratio};
 }
 function centerCamera(point,map,scale,width,height){return{tx:width/2-(point.x-map.x)/map.ratio*scale,ty:height/2-(point.y-map.y)/map.ratio*scale};}
 function fitCamera(item,width,height){
  const scale=Math.max(.05,Math.min(4,(width-32)/item.width,(height-32)/item.height));
  return{scale,tx:width/2-(item.x+item.width/2)*scale,ty:height/2-(item.y+item.height/2)*scale};
 }
 function mount({getState,onCamera,onChanged,canInteract}){
  const map=document.getElementById('board-minimap');
  let frame=0,projectionNow=null,drag=null;
  function schedule(){if(!frame)frame=requestAnimationFrame(paint);}
  function paint(){
   frame=0;const s=getState(),wasHidden=map.hidden;map.hidden=!s.open||s.suspended||!s.items.length;if(wasHidden!==map.hidden)onChanged();
   if(map.hidden)return;
   const width=map.clientWidth,height=map.clientHeight,dpr=devicePixelRatio||1;
   if(map.width!==Math.round(width*dpr)||map.height!==Math.round(height*dpr)){map.width=Math.round(width*dpr);map.height=Math.round(height*dpr);}
   const view={x:-s.tx/s.scale,y:-s.ty/s.scale,width:innerWidth/s.scale,height:innerHeight/s.scale};
   projectionNow=drag?.projection||projection(s.items,view,width,height);const p=projectionNow,c=map.getContext('2d'),theme=getComputedStyle(map);
   c.setTransform(dpr,0,0,dpr,0,0);c.clearRect(0,0,width,height);c.fillStyle=theme.getPropertyValue('--surface');c.fillRect(0,0,width,height);
   for(const item of s.items){const x=item.x*p.ratio+p.x,y=item.y*p.ratio+p.y,w=item.width*p.ratio,h=item.height*p.ratio;
    if(item.image?.complete&&item.image.naturalWidth)c.drawImage(item.image,x,y,w,h);else{c.fillStyle=theme.getPropertyValue('--muted');c.fillRect(x,y,w,h);}
    if(item.selected){c.strokeStyle='#38bdf8';c.lineWidth=1;c.strokeRect(x,y,w,h);}
   }
   c.fillStyle='#38bdf81a';c.strokeStyle='#38bdf8';c.lineWidth=1.5;c.fillRect(view.x*p.ratio+p.x,view.y*p.ratio+p.y,view.width*p.ratio,view.height*p.ratio);c.strokeRect(view.x*p.ratio+p.x,view.y*p.ratio+p.y,view.width*p.ratio,view.height*p.ratio);
  }
  const point=e=>{const r=map.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
  function move(e){if(!drag||e.pointerId!==drag.id)return;e.preventDefault();e.stopPropagation();const p=point(e);if(Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>3)drag.moved=true;onCamera(centerCamera({x:p.x-drag.offset.x,y:p.y-drag.offset.y},drag.projection,drag.scale,innerWidth,innerHeight));}
  map.onpointerdown=e=>{
   if(e.button!==0||!canInteract()||!projectionNow)return;e.preventDefault();e.stopPropagation();const s=getState(),p=point(e),m=projectionNow;
   const center={x:(innerWidth/2-s.tx)/s.scale*m.ratio+m.x,y:(innerHeight/2-s.ty)/s.scale*m.ratio+m.y};
   const inside=Math.abs(p.x-center.x)<=innerWidth/s.scale*m.ratio/2&&Math.abs(p.y-center.y)<=innerHeight/s.scale*m.ratio/2;
   drag={id:e.pointerId,start:p,moved:false,projection:m,scale:s.scale,tx:s.tx,ty:s.ty,offset:inside?{x:p.x-center.x,y:p.y-center.y}:{x:0,y:0}};
   map.focus({preventScroll:true});map.setPointerCapture(e.pointerId);map.classList.add('dragging');move(e);onChanged();
  };
  function finish(cancel=false){if(!drag)return;const old=drag;drag=null;map.classList.remove('dragging');if(map.hasPointerCapture(old.id))map.releasePointerCapture(old.id);if(cancel)onCamera({tx:old.tx,ty:old.ty});schedule();onChanged();}
  // Native hit-region updates can release WebView pointer capture while the button
  // remains down. Follow the gesture on document until up/cancel/blur instead.
  document.addEventListener('pointermove',move,true);
  document.addEventListener('pointerup',e=>{if(drag?.id===e.pointerId){e.stopPropagation();if(!drag.moved)onCamera(centerCamera(point(e),drag.projection,drag.scale,innerWidth,innerHeight));finish();}},true);
  document.addEventListener('pointercancel',()=>finish(true),true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();e.stopImmediatePropagation();finish(true);}},true);
  map.onkeydown=e=>{if(e.key==='Escape'&&drag){e.preventDefault();e.stopPropagation();finish(true);return;}if(!canInteract()||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();e.stopPropagation();const s=getState();onCamera({tx:s.tx+(e.key==='ArrowLeft'?innerWidth/4:e.key==='ArrowRight'?-innerWidth/4:0),ty:s.ty+(e.key==='ArrowUp'?innerHeight/4:e.key==='ArrowDown'?-innerHeight/4:0)});};
  window.addEventListener('blur',()=>finish(true));window.addEventListener('resize',()=>{finish(true);schedule();});
  return{schedule,get dragging(){return!!drag;},focus(id){
   if(!canInteract())return;
   const item=getState().items.find(item=>item.id===id);if(!item)return;
   finish(true);onCamera(fitCamera(item,innerWidth,innerHeight));schedule();onChanged();
  }};
 }
 const api={projection,centerCamera,fitCamera,mount};if(typeof module==='object')module.exports=api;else root.quickgenBoardNavigation=api;
})(globalThis);
