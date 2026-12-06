'use strict';
window.quickgenSettingsPages={
 categories(){return [
  ['updates',window.quickgenUpdateSettings.page()],
  ['tools',window.quickgenToolSettings.page()],
  ['shortcuts',window.quickgenShortcutSettings.page()],
  ['connections',this.connections()],
  ['storage',this.storage()]
 ];},
 legacy(title,module,backId){return {title,mount:async ctx=>{
  await module.mount(ctx.root,ctx.invoke,ctx.fail,{navigation:true,onDispose:ctx.onDispose});
  if(!ctx.active())return;
  const back=ctx.root.querySelector('#'+backId);if(back)back.hidden=true;
 }};},
 connections(){return window.quickgenConnectionPages.list();},
 budget(){return this.legacy('调用额度',window.quickgenImageBudget,'budget-back');},
 storage(){return {title:'存储与恢复',mount:async ctx=>{
  const storage=document.createElement('div'),backup=document.createElement('section');
  ctx.root.classList.add('storage-overview');ctx.root.append(storage,backup);
  await Promise.all([
   window.quickgenImageStorage.mount(storage,ctx.invoke,ctx.fail,{overview:true,onDispose:ctx.onDispose}),
   this.mountRecovery({...ctx,root:backup})
  ]);
 }};},
 async mountRecovery(ctx){
  const button=document.createElement('button'),status=document.createElement('p'),open=document.createElement('button');button.textContent='保存完整恢复副本';open.textContent='打开恢复目录';open.hidden=true;status.setAttribute('role','status');ctx.root.append(button,status,open);
  let directory=null;button.disabled=true;
  const refresh=document.createElement('button');refresh.textContent='刷新状态';ctx.root.append(refresh);
  const read=async()=>{refresh.disabled=true;try{const state=await ctx.invoke('manager_recovery_status');button.disabled=state.pending;refresh.hidden=!state.pending;status.textContent=state.pending?'恢复副本正在生成；稍后刷新查看。':state.last?.error?'上次恢复副本失败：'+state.last.error:state.last?.result?.directory?'上次恢复副本已验证并保存。':'';directory=state.last?.result?.directory||null;open.hidden=!directory;}catch(error){refresh.hidden=false;ctx.fail(error);}finally{refresh.disabled=false;}};
  refresh.hidden=true;refresh.onclick=read;
  button.onclick=async()=>{if(button.disabled)return;button.disabled=true;refresh.hidden=true;status.textContent='正在保存恢复副本…';try{const result=await ctx.invoke('manager_recovery_request',{requestId:crypto.randomUUID()});if(!result?.directory)throw Error('未收到已验证的恢复目录');directory=result.directory;status.textContent='恢复副本已验证并保存。';open.hidden=false;}catch(error){ctx.fail(error);status.textContent='请刷新以核对保存结果。';refresh.hidden=false;}};
  open.onclick=()=>{if(directory)ctx.invoke('board_recovery_open',{directory}).catch(ctx.fail);};
  await read();
 }

};
