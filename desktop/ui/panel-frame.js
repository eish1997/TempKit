'use strict';
window.quickgenPanelFrame=async function(container,id,generation,handle,event){
 const frame=document.createElement('iframe'),channel=new MessageChannel(),pending=new Map();
 frame.title=id==='notes'?'便签总览':'画笔设置';
 frame.setAttribute('sandbox','allow-scripts');
 frame.style.cssText='width:100%;height:100%;border:0;background:transparent;display:block';
 const port=channel.port1;let next=0,closed=false,ready,fail;
 const started=new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
 const timer=setTimeout(()=>fail(Error('工具面板加载超时')),8000);
 function close(){
  if(closed)return;closed=true;clearTimeout(timer);port.close();frame.remove();
  for(const work of pending.values()){clearTimeout(work.timer);work.reject(Error('工具面板已关闭'));}pending.clear();
 }
 port.onmessage=async({data})=>{
  if(closed)return;
  if(data.event==='ready'){clearTimeout(timer);ready();return;}
  if(data.event){event(data);return;}
  if(data.reply){const work=pending.get(data.reply);if(!work)return;clearTimeout(work.timer);pending.delete(data.reply);data.error?work.reject(Error(data.error)):work.resolve(data.value);return;}
  try{const value=await handle(data.method,data.args);if(!closed)port.postMessage({reply:data.seq,value});}
  catch(error){if(!closed)port.postMessage({reply:data.seq,error:String(error)});}
 };
 frame.onload=()=>frame.contentWindow.postMessage('quickgen-panel-connect','*',[channel.port2]);
 frame.onerror=()=>fail(Error('工具面板加载失败'));
 frame.src='http://qgpanel.localhost/'+id+'/'+generation+'/'+id+'-panel.html';
 container.append(frame);
 try{await started;}catch(error){close();throw error;}
 return {close,call(method,args){return new Promise((resolve,reject)=>{
  if(closed){reject(Error('工具面板已关闭'));return;}
  const seq=++next;
  const timer=setTimeout(()=>{pending.delete(seq);reject(Error('工具动作回执未确认'));},20000);
  pending.set(seq,{resolve,reject,timer});port.postMessage({seq,method,args});
 });}};
};
