(function(root){'use strict';
 const palette=[['#ed6957','珊瑚红'],['#f4c85b','暖黄'],['#79bd91','草绿'],['#70aee4','天蓝'],['#b099db','淡紫'],['#faf6e9','米白'],['#484744','墨灰'],['#ed9857','橙色'],['#e887b4','粉色'],['#55c6c2','青色']];
 function index(event){if(event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return -1;if(!/^[0-9]$/.test(event.key))return -1;return (Number(event.key)+9)%10;}
 function bind({active,blocked=()=>false,change,onError}){let tail=Promise.resolve();const listener=event=>{const chosen=index(event);if(chosen<0||!active()||blocked())return;event.preventDefault();tail=tail.then(async()=>{if(active()&&!blocked())await change(chosen);}).catch(onError);};root.addEventListener('keydown',listener);return{idle:()=>tail,dispose:()=>root.removeEventListener('keydown',listener)};}
 root.quickgenInkColors={palette,widths:[[2,'细笔画'],[3,'中笔画'],[6,'粗笔画']],index,bind};
})(window);
