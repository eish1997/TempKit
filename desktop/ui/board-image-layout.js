(function(root){'use strict';
 function size(media,displayScale=1){const width=Number(media?.width),height=Number(media?.height),ratio=width>0&&height>0?height/width:2/3;return{width:180*displayScale,height:180*ratio*displayScale};}
 function arrange(items,measure,{x,y,columns=2,gap=18}){let rowY=y;for(let i=0;i<items.length;i+=columns){const row=items.slice(i,i+columns);let columnX=x,rowHeight=0;for(const item of row){const bounds=measure(item);item.x=columnX;item.y=rowY;columnX+=bounds.width+gap;rowHeight=Math.max(rowHeight,bounds.height);}rowY+=rowHeight+gap;}}
 function vacant(items,measure,candidate){const bounds=measure(candidate);let y=candidate.y;for(let n=0;n<=items.length;n++){const hit=items.find(item=>{const other=measure(item);return candidate.x<item.x+other.width+10&&candidate.x+bounds.width+10>item.x&&y<item.y+other.height+10&&y+bounds.height+10>item.y;});if(!hit)return{x:candidate.x,y};y=hit.y+measure(hit).height+18;}return{x:candidate.x,y};}
 const api={size,arrange,vacant};if(typeof module==='object')module.exports=api;else root.quickgenBoardImageLayout=api;
})(globalThis);
