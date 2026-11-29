'use strict';
window.addEventListener('message',function connect(e){
 if(e.source!==parent||e.data!=='quickgen-panel-connect'||e.ports.length!==1)return;
 window.removeEventListener('message',connect);
 const port=e.ports[0],pending=new Map(),entry=document.getElementById('entry');
 let next=0;
 const tool=quickgenInkTools.mount({entry,row:document.getElementById('ink-tools'),
  invoke(method,args){return new Promise((resolve,reject)=>{const seq=++next;pending.set(seq,{resolve,reject});port.postMessage({seq,method,args});});},
  onToggle(){},onChange(){port.postMessage({event:'state',active:entry.getAttribute('aria-pressed')==='true',title:entry.title,label:entry.getAttribute('aria-label')});},
  onSaved(){port.postMessage({event:'saved'});},onError(error){port.postMessage({event:'error',text:String(error)});}
 });
 port.onmessage=async({data})=>{
  if(data.reply){const work=pending.get(data.reply);if(!work)return;pending.delete(data.reply);data.error?work.reject(Error(data.error)):work.resolve(data.value);return;}
  try{
   switch(data.method){
    case 'set':await tool.set(data.args);break;
    case 'load':await tool.load();break;
    case 'clear':await tool.clear();break;
    case 'consume':tool.consume(data.args);break;
    case 'key':window.dispatchEvent(new KeyboardEvent('keydown',{key:data.args,cancelable:true}));break;
    case 'theme':for(const [name,value]of Object.entries(data.args))document.documentElement.style.setProperty(name,value);break;
    default:throw Error('无效的画笔面板动作');
   }
   port.postMessage({reply:data.seq,value:tool.active});
  }catch(error){port.postMessage({reply:data.seq,error:String(error)});}
 };
 document.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();port.postMessage({event:'close'});}});
 port.postMessage({event:'ready'});
});
