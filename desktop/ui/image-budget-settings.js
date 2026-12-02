'use strict';
window.quickgenImageBudget={async mount(content,invoke,fail,options={}){
 content.innerHTML='<p id="budget-status" role="status">正在读取调用额度…</p><p>这是 TempKit 本地调用限额，不是 New API 余额或实际账单。按已核验的单次费用上限预留。模型费用尚未核验时不会发送请求；重试保存结果不会再次预留额度。</p><form><label>调用总额度（人民币元）<input name="amount" inputmode="decimal" required maxlength="20" placeholder="例如：2.00"></label><p>一经设置，当前版本不支持修改。保存额度本身不会调用模型。</p><div class="actions"><button type="button" id="budget-back">返回连接</button><button type="submit">保存总额度</button></div></form>';
 const form=content.querySelector('form'),status=content.querySelector('#budget-status'),button=form.querySelector('[type=submit]');let alive=true,busy=false,loaded=false,saved=false;
 const controls=()=>{button.disabled=busy||!loaded||saved;form.elements.amount.disabled=busy||!loaded||saved;};
 const yuan=value=>(value/1000000).toFixed(6).replace(/0+$/,'').replace(/\.$/,'');
 const paint=value=>{saved=value.limit_micros!==null;loaded=true;status.textContent=saved?'总额度 ¥'+yuan(value.limit_micros)+'，已预留 ¥'+yuan(value.reserved_micros)+'，可用 ¥'+yuan(Math.max(0,value.limit_micros-value.reserved_micros))+'。模型费用核验仍由宿主检查。':'尚未设置调用总额度，真实模型任务不会发送。';form.hidden=saved;if(saved)form.elements.amount.value=yuan(value.limit_micros);controls();};
 if(options.onDispose)options.onDispose(()=>{alive=false;});if(options.navigation)content.querySelector('#budget-back').hidden=true;
 content.querySelector('#budget-back').onclick=()=>{alive=false;window.quickgenGatewaySettings.mount(content,invoke,fail).catch(fail);};
 form.onsubmit=async event=>{
  event.preventDefault();if(!alive||button.disabled)return;
  const value=form.elements.amount.value.trim();
  if(!/^\d{1,7}(\.\d{1,6})?$/.test(value)){fail('请输入正数金额，最多六位小数。');return;}
  const [whole,fraction='']=value.split('.'),limitMicros=Number(whole)*1000000+Number(fraction.padEnd(6,'0'));
  if(!Number.isSafeInteger(limitMicros)||limitMicros<=0||limitMicros>1000000000000){fail('额度须大于 0 且不超过 100 万元。');return;}
  busy=true;controls();try{const result=await invoke('image_budget',{limitMicros});if(alive)paint(result);}catch(error){if(alive)fail(error);}finally{if(alive){busy=false;controls();}}
 };
 const section=document.createElement('fieldset'),legend=document.createElement('legend'),summary=document.createElement('p'),refresh=document.createElement('button'),confirm=document.createElement('button');
 legend.textContent='模型单次费用';refresh.textContent='查看待核验建议';confirm.textContent='确认采用这份规则';
 refresh.type=confirm.type='button';confirm.hidden=true;section.append(legend,summary,refresh,confirm);content.append(section);
 let proposal=null;
 async function readProposal(){
  proposal=null;confirm.hidden=true;
  try{
   const suggestion=await invoke('codex_cost_proposal');if(!alive)return;
   const rule=suggestion?.rule;
   if(!rule){summary.textContent='请让已连接的 Codex 根据网关费率提交单次费用建议，再查看建议。';return;}
   const s=rule.scope;
   summary.style.whiteSpace='pre-line';
   summary.textContent=['模型 '+suggestion.model,'连接 '+rule.capability.connection_id,'能力版本 '+rule.capability.revision,'单次预留 ¥'+yuan(rule.ceiling_micros),'依据：'+rule.evidence,'图片上限 '+s.max_input_width+' × '+s.max_input_height+' 像素、'+s.max_input_bytes+' 字节；提示词上限 '+s.max_prompt_bytes+' 字节','尺寸 '+(s.size||'模型默认')+'，质量 '+(s.quality||'模型默认'),'有效期至 '+new Date(rule.expires_at_s*1000).toLocaleString()].join('\n');
   proposal=rule;confirm.hidden=false;
  }catch(error){if(alive)fail(error);}
 }
 refresh.onclick=readProposal;confirm.onclick=async()=>{
  if(!proposal||confirm.disabled)return;
  confirm.disabled=refresh.disabled=true;
  try{await invoke('confirm_cost_rule',{rule:proposal});if(alive){summary.textContent='已保存，可回到 Codex 重新发起试跑。';confirm.hidden=true;}}
  catch(error){if(alive)fail(error);}finally{refresh.disabled=confirm.disabled=false;}
 };
 if(options.navigation)await readProposal();
 controls();try{const result=await invoke('image_budget',{});if(alive)paint(result);}catch(error){if(alive){status.textContent='额度读取失败，请返回后重试。';fail(error);}}
}};
