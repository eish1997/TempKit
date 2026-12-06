(function(root){'use strict';
function create(strokes,p,viewScale,chosen){
 if(!strokes.length)return null;
 let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
 for(const c of strokes)for(const q of c.points){const pad=c.style.width/2+4;left=Math.min(left,q.x-pad);top=Math.min(top,q.y-pad);right=Math.max(right,q.x+pad);bottom=Math.max(bottom,q.y+pad);}
 const scale=Math.min(4*Math.max(1,viewScale),4096/(right-left),4096/(bottom-top),Math.sqrt(8000000/((right-left)*(bottom-top))));
 if(scale<.125)throw Error('笔迹范围过大，请缩小范围后填充');
 const raster=document.createElement('canvas');raster.width=Math.ceil((right-left)*scale);raster.height=Math.ceil((bottom-top)*scale);
 const c=raster.getContext('2d',{willReadFrequently:true});c.scale(scale,scale);c.translate(-left,-top);c.lineCap='round';c.lineJoin='round';c.strokeStyle='#000';
 for(const item of strokes){c.lineWidth=item.style.width;c.beginPath();if(item.points.length===1){const q=item.points[0];c.arc(q.x,q.y,item.style.width/2,0,Math.PI*2);c.fill();}else{item.points.forEach((q,i)=>i?c.lineTo(q.x,q.y):c.moveTo(q.x,q.y));c.stroke();}}
 const rgba=c.getImageData(0,0,raster.width,raster.height).data,mask=new Uint8Array(raster.width*raster.height);for(let i=0;i<mask.length;i++)mask[i]=rgba[i*4+3]>=16?1:0;
 const closed=root.quickgenInkRegions.flood(mask,raster.width,raster.height,(p.x-left)*scale,(p.y-top)*scale);if(!closed)return null;
 const area=root.quickgenInkRegions.underpaint(mask,raster.width,raster.height,closed);
 const {runs,width,height}=area;return{type:'fill',x:left+area.left/scale,y:top+area.top/scale,pixel_size:1/scale,width,height,runs,style:chosen};
}
root.quickgenInkFill={create};
})(window);
