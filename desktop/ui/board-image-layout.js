(function(root){'use strict';
 // CSS pixels are logical pixels. At 100%, map source pixels to physical pixels.
 function size(media,displayScale=1,dpr=1){let width=Number(media?.width),height=Number(media?.height);if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0){width=180;height=120;}const factor=displayScale/(Number.isFinite(dpr)&&dpr>0?dpr:1);return{width:width*factor,height:height*factor};}
 function clampZoom(value){return Math.max(.05,Math.min(4,value));}
 function arrange(items,measure,{x,y,columns=2,gap=18}){let rowY=y;for(let i=0;i<items.length;i+=columns){const row=items.slice(i,i+columns);let columnX=x,rowHeight=0;for(const item of row){const bounds=measure(item);item.x=columnX;item.y=rowY;columnX+=bounds.width+gap;rowHeight=Math.max(rowHeight,bounds.height);}rowY+=rowHeight+gap;}}
 function vacant(items,measure,candidate){const bounds=measure(candidate);let y=candidate.y;for(let n=0;n<=items.length;n++){const hit=items.find(item=>{const other=measure(item);return candidate.x<item.x+other.width+10&&candidate.x+bounds.width+10>item.x&&y<item.y+other.height+10&&y+bounds.height+10>item.y;});if(!hit)return{x:candidate.x,y};y=hit.y+measure(hit).height+18;}return{x:candidate.x,y};}
 const api={size,clampZoom,arrange,vacant};if(typeof module==='object')module.exports=api;else root.quickgenBoardImageLayout=api;
})(globalThis);
