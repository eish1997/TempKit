(function(root){'use strict';
const EPS=1e-7;
const lerp=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
function partitions(entries){
 const rows=entries.filter(e=>e.item.content.type==='stroke').map(e=>({object:e.item,points:e.item.content.points,cuts:[0,e.item.content.points.length-1]})),segments=[];
 rows.forEach((r,row)=>{for(let i=1;i<r.points.length;i++){const a=r.points[i-1],b=r.points[i];if(Math.hypot(b.x-a.x,b.y-a.y)<EPS)continue;segments.push({a,b,row,i:i-1,minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minY:Math.min(a.y,b.y),maxY:Math.max(a.y,b.y)});}});
 if(segments.length>40000)throw Error('笔迹过于复杂，请减少笔迹后再修剪');
 if(segments.length){const minX=Math.min(...segments.map(s=>s.minX)),maxX=Math.max(...segments.map(s=>s.maxX)),minY=Math.min(...segments.map(s=>s.minY)),maxY=Math.max(...segments.map(s=>s.maxY));
  const cell=Math.max(16,Math.sqrt((maxX-minX+1)*(maxY-minY+1)/segments.length)),grid=new Map(),seen=new Set();let cells=0;
  segments.forEach((s,index)=>{for(let x=Math.floor(s.minX/cell);x<=Math.floor(s.maxX/cell);x++)for(let y=Math.floor(s.minY/cell);y<=Math.floor(s.maxY/cell);y++){
   if(++cells>500000)throw Error('笔迹范围过大，请减少笔迹后再修剪');const key=x+','+y,previous=grid.get(key)||[];
   for(const j of previous){const pair=j+','+index;if(seen.has(pair))continue;seen.add(pair);if(seen.size>2000000)throw Error('交点过多，请减少笔迹后再修剪');const t=segments[j];if(t.row===s.row&&Math.abs(t.i-s.i)<=1)continue;if(s.minX>t.maxX+EPS||t.minX>s.maxX+EPS||s.minY>t.maxY+EPS||t.minY>s.maxY+EPS)continue;
    const dx=s.b.x-s.a.x,dy=s.b.y-s.a.y,ex=t.b.x-t.a.x,ey=t.b.y-t.a.y,den=dx*ey-dy*ex;
    if(Math.abs(den)>EPS){const qx=t.a.x-s.a.x,qy=t.a.y-s.a.y,u=(qx*ey-qy*ex)/den,v=(qx*dy-qy*dx)/den;if(u>=-EPS&&u<=1+EPS&&v>=-EPS&&v<=1+EPS){rows[s.row].cuts.push(s.i+Math.max(0,Math.min(1,u)));rows[t.row].cuts.push(t.i+Math.max(0,Math.min(1,v)));}}
   }
   previous.push(index);grid.set(key,previous);
  }});
 }
 return rows.map(r=>{const cuts=r.cuts.sort((a,b)=>a-b).filter((n,i,a)=>!i||n-a[i-1]>EPS),at=t=>{const i=Math.min(r.points.length-2,Math.floor(t));return i<0?r.points[0]:lerp(r.points[i],r.points[i+1],t-i);};
  const pieces=[];for(let n=1;n<cuts.length;n++){const a=cuts[n-1],b=cuts[n],points=[at(a)];for(let i=Math.floor(a)+1;i<b-EPS;i++)points.push(r.points[i]);points.push(at(b));pieces.push(points);}
  if(!pieces.length)pieces.push(r.points);return{object:r.object,pieces};
 });
}
function splice(parts,removed,newId){const edits=[];for(let row=0;row<parts.length;row++){const {object,pieces}=parts[row];if(!pieces.some((_,i)=>removed.has(row+':'+i)))continue;const after=[];let current=null;
 for(let i=0;i<pieces.length;i++){if(removed.has(row+':'+i)){current=null;continue;}if(current)current.content.points.push(...pieces[i].slice(1));else{current={...object,id:after.length?newId(row,i):object.id,content:{...object.content,points:[...pieces[i]]}};after.push(current);}}
 edits.push({before:object,after});}return{op:'splice',edits};}
// Four-connected fill refuses any component touching the raster boundary.
function flood(mask,width,height,x,y){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>8388608||mask.length!==width*height)throw Error('填充范围过大');
 x=Math.floor(x);y=Math.floor(y);if(x<0||y<0||x>=width||y>=height||mask[y*width+x])return null;
 const seen=new Uint8Array(mask.length),stack=[y*width+x],runs=[];let left=width,right=0,top=height,bottom=0;
 while(stack.length){const index=stack.pop(),sy=Math.floor(index/width),sx=index%width;if(seen[index]||mask[index])continue;let a=sx,b=sx;while(a>0&&!seen[sy*width+a-1]&&!mask[sy*width+a-1])a--;while(b<width-1&&!seen[sy*width+b+1]&&!mask[sy*width+b+1])b++;
  if(a===0||b===width-1||sy===0||sy===height-1)return null;
  seen.fill(1,sy*width+a,sy*width+b+1);runs.push([sy,a,b+1]);if(runs.length>100000)throw Error('填充区域过于复杂');left=Math.min(left,a);right=Math.max(right,b+1);top=Math.min(top,sy);bottom=Math.max(bottom,sy+1);
  for(const row of [sy-1,sy+1]){let pending=false;for(let i=a;i<=b;i++){const free=!mask[row*width+i]&&!seen[row*width+i];if(free&&!pending)stack.push(row*width+i);pending=free;}}
 }
 return{left,top,width:right-left,height:bottom-top,runs:runs.sort((a,b)=>a[0]-b[0]||a[1]-b[1]).map(([y,a,b])=>[y-top,a-left,b-left])};
}
function cursorSize(width){return Math.round(32+64*(Math.sqrt(Math.max(1,Math.min(32,width)))-1)/(Math.sqrt(32)-1));}
// Extend an already closed component underneath its boundary strokes. Competing
// free regions stop the extension at the stroke's interior, so it cannot cross
// into a neighbouring region or bridge an open outline.
function underpaint(mask,width,height,area){
 const labels=new Uint8Array(mask.length),queue=new Int32Array(mask.length);let head=0,tail=0;
 for(let i=0;i<mask.length;i++)if(!mask[i])labels[i]=2;
 for(const [y,a,b] of area.runs)labels.fill(1,(y+area.top)*width+a+area.left,(y+area.top)*width+b+area.left);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*width+x;if(labels[i]&&((x&&mask[i-1])||(x+1<width&&mask[i+1])||(y&&mask[i-width])||(y+1<height&&mask[i+width])))queue[tail++]=i;}
 const visit=(n,label)=>{if(!labels[n]){labels[n]=label;queue[tail++]=n;}};
 while(head<tail){const i=queue[head++],x=i%width,y=Math.floor(i/width),label=labels[i];if(x)visit(i-1,label);if(x+1<width)visit(i+1,label);if(y)visit(i-width,label);if(y+1<height)visit(i+width,label);}
 // A one-sample overlap stays inside the stroke and avoids two independently
 // antialiased neighbouring fills leaving a compositing seam.
 const overlap=n=>{if(mask[n]&&labels[n]===2)labels[n]=3;};
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*width+x;if(labels[i]!==1)continue;if(x)overlap(i-1);if(x+1<width)overlap(i+1);if(y)overlap(i-width);if(y+1<height)overlap(i+width);}
 const runs=[];let left=width,right=0,top=height,bottom=0;
 for(let y=0;y<height;y++){let x=0;while(x<width){while(x<width&&labels[y*width+x]!==1&&labels[y*width+x]!==3)x++;const a=x;while(x<width&&(labels[y*width+x]===1||labels[y*width+x]===3))x++;if(a<x){runs.push([y,a,x]);if(runs.length>100000)throw Error('填充区域过于复杂');left=Math.min(left,a);right=Math.max(right,x);top=Math.min(top,y);bottom=y+1;}}}
 return{left,top,width:right-left,height:bottom-top,runs:runs.map(([y,a,b])=>[y-top,a-left,b-left])};
}
const api={partitions,splice,flood,underpaint,cursorSize};if(typeof module==='object')module.exports=api;else root.quickgenInkRegions=api;
})(typeof window==='object'?window:globalThis);
