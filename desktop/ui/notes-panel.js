'use strict';
window.addEventListener('message',function connect(e){
 if(e.source!==parent||e.data!=='quickgen-panel-connect'||e.ports.length!==1)return;
 window.removeEventListener('message',connect);
 const port=e.ports[0],pending=new Map();let next=0;
 function request(method,args){return new Promise((resolve,reject)=>{const seq=++next;pending.set(seq,{resolve,reject});port.postMessage({seq,method,args});});}
 const view=quickgenNotesOverview.mount({layer:document.getElementById('overview'),
  onError:error=>port.postMessage({event:'error',text:String(error)}),
  onToggle:note=>request('resident',{id:note.id,resident:!note.resident})});
 port.onmessage=async({data})=>{
  if(data.reply){const work=pending.get(data.reply);if(!work)return;pending.delete(data.reply);data.error?work.reject(Error(data.error)):work.resolve(data.value);return;}
  try{
   if(data.method==='render'){if(data.args.reset)view.reset();view.render(data.args.notes);}
   else if(data.method==='cancel')view.cancel();
   else throw Error('无效的总览动作');
   port.postMessage({reply:data.seq,value:document.querySelectorAll('.note-tile').length});
  }catch(error){port.postMessage({reply:data.seq,error:String(error)});}
 };
 document.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();port.postMessage({event:'close'});}});
 port.postMessage({event:'ready'});
});
