'use strict';
window.quickgenShortcutSettings=(()=>{
 const labels={note:'唤回便签并输入',board:'打开 / 收起画板',ink:'打开 / 关闭画笔',gray:'暗灰背景',white:'白色背景',black:'黑色背景',preview:'透明预览 / 恢复背景'};
 function format(b){return [b.modifiers&2?'Ctrl':null,b.modifiers&1?'Alt':null,b.modifiers&4?'Shift':null,b.key===192?'·':b.key>=112?'F'+(b.key-111):String.fromCharCode(b.key)].filter(Boolean).join(' + ');}
 function capture(e){const key=e.code==='Backquote'?192:/^Key[A-Z]$/.test(e.code)?e.code.charCodeAt(3):/^Digit[0-9]$/.test(e.code)?e.code.charCodeAt(5):/^F([1-9]|1[0-2])$/.test(e.code)?111+Number(e.code.slice(1)):0;const modifiers=(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.shiftKey?4:0);return key&&modifiers&&!e.metaKey?{key,modifiers}:null;}
 return {format,capture,page:()=>({title:'快捷键',mount:async ctx=>{
  ctx.onDispose(()=>ctx.invoke('shortcuts_capture',{active:false}).catch(()=>{}));
  let baseline=null,draft=null,defaults=null,busy=false,uncertain=false,nativeKeysEnabled=true;const rows=[];
  const status=document.createElement('p');status.setAttribute('role','status');
  const form=document.createElement('div');ctx.root.append(form,status);
  for(const [action,label] of Object.entries(labels)){
   const row=document.createElement('label'),text=document.createElement('span'),input=document.createElement('input');text.textContent=label+(Object.keys(labels).indexOf(action)<3?' · 全局':' · 画板打开时');input.readOnly=true;input.onfocus=()=>ctx.invoke('shortcuts_capture',{active:true}).catch(ctx.fail);input.onblur=()=>ctx.invoke('shortcuts_capture',{active:false}).catch(ctx.fail);input.setAttribute('aria-label',label);input.placeholder='点击后按快捷键';
   input.onkeydown=e=>{if(e.key==='Tab')return;e.preventDefault();e.stopPropagation();if(busy||uncertain||!draft)return;const value=capture(e);if(!value){status.textContent='请按修饰键与字母、数字、F1–F12 或 · 的组合。';return}draft[action]=value;input.value=format(value);status.textContent='尚未保存';};row.append(text,input);form.append(row);rows.push([action,input]);
  }
  const save=document.createElement('button'),reset=document.createElement('button'),reload=document.createElement('button');save.textContent='保存快捷键';reset.textContent='恢复默认';reload.textContent='重新读取';ctx.root.append(save,reset,reload);
  const lock=()=>{save.disabled=reset.disabled=busy||uncertain||!draft;reload.disabled=busy;for(const [,input]of rows)input.disabled=busy||uncertain||!draft;};
  const paint=()=>{for(const [action,input]of rows)input.value=format(draft[action]);lock();};
  const read=async()=>{busy=true;lock();try{const state=await ctx.invoke('shortcuts_read');if(!ctx.active())return;baseline=state.bindings;draft=structuredClone(baseline);defaults=state.defaults;nativeKeysEnabled=state.nativeKeysEnabled!==false;uncertain=false;status.textContent=state.errors.length?state.errors.join('\n'):(nativeKeysEnabled?'点击组合后直接按新快捷键；保存后生效。':'当前隔离窗口未启用全局快捷键。可运行包内的「试用全局快捷键.cmd」。');paint();}catch(e){status.textContent='读取失败：'+String(e);uncertain=true;}finally{busy=false;lock();}};
  reload.onclick=read;reset.onclick=()=>{draft=structuredClone(defaults);paint();status.textContent='默认组合尚未保存';};
  save.onclick=async()=>{if(busy||uncertain||!draft)return;busy=true;lock();try{const saved=await ctx.invoke('shortcuts_save',{value:draft,expected:baseline});if(!ctx.active())return;baseline=saved;draft=structuredClone(saved);status.textContent=nativeKeysEnabled?'已保存并生效':'已保存。当前隔离窗口未启用全局快捷键。';paint();}catch(e){status.textContent=String(e)+'；请重新读取核对当前状态。';uncertain=true;}finally{busy=false;lock();}};
  const help=document.createElement('p');help.textContent='便签优先唤回最近使用的已打开窗口。透明预览空白可穿透，图片可拖动，滚轮缩放单图；再次切换恢复原背景。\n画板：Ctrl + 拖动取出原图；中键或空格 + 拖动平移；Shift 框选；Esc 退出。\n画笔：1–9、0 切换十种颜色（输入文字时保留数字）；右键擦除，中键移动上一笔 / 文字，Ctrl + Z 撤销。便签编辑保留 Ctrl + B、Ctrl + Z / Y 等常用编辑快捷键。';help.style.whiteSpace='pre-line';ctx.root.append(help);await read();
 }})};
})();
