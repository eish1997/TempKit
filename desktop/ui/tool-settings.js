'use strict';
window.quickgenToolSettings = {page(toolId) {
  return {title: '工具', mount: async ctx => {
    const list = document.createElement('div');
    list.className='tool-list';
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.qgtool';
    picker.hidden = true;
    const footer=document.createElement('footer'),actions=document.createElement('div'),details=document.createElement('div');
    footer.className='tool-actions';footer.setAttribute('role','group');footer.setAttribute('aria-label','工具操作');
    actions.className='tool-context-actions';details.className='tool-detail-scroll';
    const install=button('安装官方工具包','package-open',()=>picker.click());install.id='tool-install';
    const check=button('检查更新','refresh-cw',()=>refreshOnline());check.id='tool-check-updates';
    const retryRead=button('重新读取工具状态','refresh-cw');retryRead.hidden=true;
    const status=document.createElement('p'),onlineStatus=document.createElement('p');
    status.id='tool-operation-status';onlineStatus.className='tool-catalog-status';
    for(const el of [onlineStatus,status])el.setAttribute('role','status');
    details.append(list,onlineStatus,status);if(ctx.feedback)details.append(ctx.feedback);
    footer.append(actions,check,install,retryRead);
    if(ctx.closeButton)footer.append(ctx.closeButton);
    ctx.root.append(details,picker,footer);
    retryRead.onclick=()=>refresh().then(()=>{retryRead.hidden=true;install.disabled=false;}).catch(error=>ctx.fail(error));
    let state, refreshSequence=0, pollTimer;
    ctx.onDispose?.(()=>clearTimeout(pollTimer));
    async function addArke(record){
      if(changing)return;changing=true;
      try{await ctx.invoke('tools_add_arke',{expectedRevision:record.revision});recovered('arke');}
      catch(error){if(ctx.active())failed('arke',error);}
      finally{changing=false;if(ctx.active())await refresh().catch(readFailed);}
    }
    function readFailed(error){list.replaceChildren();actions.replaceChildren();check.disabled=true;install.disabled=true;retryRead.hidden=false;ctx.fail('工具状态未确认，请重新读取。'+String(error));}

    const errors=new Map();
    function failed(id,error){errors.set(id,error);ctx.fail(error);}
    function recovered(id){if(errors.has(id)){ctx.clearError?.(errors.get(id));errors.delete(id);}}
    let changing = false, openingBookmarks = false;
    async function refreshOnline(){
      if(changing)return;changing=true;check.disabled=true;onlineStatus.textContent='正在检查官方工具库…';
      try{await ctx.invoke('tools_refresh_catalog');recovered('catalog');}
      catch(error){if(ctx.active())failed('catalog',error);}
      finally{changing=false;if(ctx.active())await refresh().catch(readFailed);}
    }
    async function download(id,entry,record){
      if(changing)return;changing=true;
      status.textContent='正在下载安装…';
      const work=ctx.invoke('tools_download_install',{id,sha256:entry.sha256,expectedRevision:record.revision});
      refresh().catch(readFailed);
      try{
        const saved=await work;
        if(!record.installedVersion)await ctx.invoke('tools_set_enabled',{id,enabled:true,expectedRevision:saved.revision,clearRevision:null});
        if(ctx.active()){recovered(id);status.textContent=record.installedVersion?'已更新，可重新启用':'已安装并启用';}
      }catch(error){if(ctx.active()){status.textContent='操作结果需核对，以下为宿主最新状态。';failed(id,error);}}
      finally{changing=false;if(ctx.active())await refresh().catch(readFailed);}
    }
    async function setEnabled(id, enabled, clearRevision, expectedRevision) {
      if (changing) return;
      changing = true;
      try {
        await ctx.invoke('tools_set_enabled', {id, enabled, expectedRevision, clearRevision});
        recovered(id);
        status.textContent = '';
      } catch (error) { failed(id,error); }
      finally {
        changing = false;
        if (ctx.active()) {
          try { await refresh(); } catch (error) { readFailed(error); }
        }
      }
    }
    function button(text, icon, action) {
      const node = document.createElement('button');
      node.type = 'button';
      node.title=text;node.setAttribute('aria-label',text);
      node.innerHTML=window.quickgenIcons[icon];
      node.querySelector('svg').setAttribute('aria-hidden','true');
      node.onclick = action;
      return node;
    }
    async function change(id,command,args){
      if(changing)return;
      changing=true;
      try{await ctx.invoke(command,args);recovered(id);status.textContent='';}
      catch(error){failed(id,error);}
      finally{changing=false;if(ctx.active()){try{await refresh();}catch(error){readFailed(error);}}}
    }
    async function refresh() {
      const sequence=++refreshSequence;
      const fresh=await ctx.invoke('tools_read');
      if(!ctx.active()||sequence!==refreshSequence)return;
      state=fresh;retryRead.hidden=true;
      clearTimeout(pollTimer);
      const progress=state.externalProgress?.arke;
      const preparing=['downloading','verifying'].includes(progress?.phase);
      const online=state.online, operation=online?.progress;
      const working=['checking','downloading','installing'].includes(operation?.phase);
      check.disabled=changing||working;
      install.hidden=state.catalog[toolId]?.kind==='external';
      check.hidden=onlineStatus.hidden=install.hidden;
      onlineStatus.textContent=online?.error || operation?.error || (working ? operation.phase==='checking'?'正在检查官方工具库…':operation.phase==='installing'?'正在校验安装…':'正在下载 · '+((operation.bytes||0)/1024).toFixed(0)+' KB' : online?.available?'已读取官方工具目录':'');
      if(preparing||changing||working)pollTimer=setTimeout(()=>{if(ctx.active())refresh().catch(readFailed);},800);
      list.replaceChildren();
      actions.replaceChildren();
      const id=toolId;
      const definition=state.catalog[id];
      const record = state.tools[id];
      const runtime=state.runtime?.[id];
      const row = document.createElement('div');
      row.dataset.tool = id;
      const detail = runtime?.error ? '加载失败 · '+runtime.error : record.removalPending ? '已停用 · 卸载未完成' : record.installedVersion ?
        record.installedVersion + (record.enabled ? ' · 已启用' : ' · 已停用') : '未安装';
      const summary=document.createElement('div');
      summary.className='tool-summary';summary.textContent=detail;
      row.append(summary);
      const entry=online?.entries?.find(item=>item.id===id);
      if(entry && definition.kind!=='external'){
        const description=document.createElement('p');description.className='tool-online-description';description.textContent=entry.description;row.append(description);
        const compare=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]-y[i];}return 0;};
        const newer=!record.installedVersion||compare(entry.version,record.installedVersion)>0;
        if(newer){
          const action=button(!entry.compatible?'需更新 TempKit':record.installedVersion?'更新至 '+entry.version:'下载安装','download',()=>download(id,entry,record));
          action.dataset.onlineInstall=id;action.className='tool-primary';
          action.disabled=!entry.compatible||changing||working||record.enabled||record.removalPending;
          actions.append(action);
          if(record.enabled){const hint=document.createElement('span');hint.className='tool-update-hint';hint.textContent='先停用并保存，再更新';row.append(hint);}
          if(!entry.compatible)description.textContent+=' · 需要 TempKit '+entry.minHostVersion+' 或兼容的新宿主';
        }
      }
      if(definition.kind==='companion'){
        const add=button(record.enabled?'打开桌面收藏':entry&&record.installedVersion?'启用':'添加桌面收藏',record.enabled?'external-link':entry&&record.installedVersion?'play':'plus',async()=>{
          if(openingBookmarks)return;
          openingBookmarks=true;add.disabled=true;
          try{
            if(record.enabled)await ctx.invoke('tools_launch_bookmarks');
            else if(entry && record.installedVersion)await ctx.invoke('tools_set_enabled',{id,enabled:true,expectedRevision:record.revision,clearRevision:null});
            else await ctx.invoke('tools_add_bookmarks',{expectedRevision:record.revision});
            recovered(id);
          }catch(error){failed(id,error);}
          finally{openingBookmarks=false;if(ctx.active())await refresh().catch(readFailed);}
        });
        add.className='tool-primary';add.disabled=openingBookmarks;
        if(record.installedVersion || !entry)actions.append(add);
        if(record.enabled){
          actions.append(button(record.entryVisible?'隐藏入口':'显示入口',record.entryVisible?'pin-off':'pin',()=>change(id,'tools_set_entry_visible',{id,visible:!record.entryVisible,expectedRevision:record.revision})));
          actions.append(button(entry?'停用':'移除入口',entry?'pause':'square-minus',()=>setEnabled(id,false,null,record.revision)));
        }
      }
      else if(definition.kind==='external'){
        summary.textContent=(preparing?
          (progress.phase==='verifying'?'正在校验…':'正在下载 · '+((progress.bytes||0)/1048576).toFixed(1)+' MB'):
          record.enabled?'已添加 · 更新由 Arke 管理':record.installedVersion?'已移除入口 · 程序与数据保留':'未添加');
        if(!preparing&&progress?.phase==='error'){
          const error=document.createElement('p');error.className='tool-download-error';error.textContent=progress.error;row.append(error);
        }
        const add=button(preparing?'正在准备…':record.enabled?'打开':progress?.phase==='error'?'重试添加':'添加 Arke',record.enabled?'external-link':'plus',()=>{
          if(record.enabled)return change(id,'tools_launch_arke',{});
          const work=addArke(record);refresh().catch(readFailed);return work;
        });
        add.className='tool-primary';add.id='tool-add-arke';add.disabled=preparing||changing;actions.append(add);
        if(record.enabled){
          actions.append(button(record.entryVisible?'隐藏入口':'显示入口',record.entryVisible?'pin-off':'pin',()=>change(id,'tools_set_entry_visible',{id,visible:!record.entryVisible,expectedRevision:record.revision})));
          actions.append(button('移除入口','square-minus',()=>setEnabled(id,false,null,record.revision)));
        }
      }
      else if(record.removalPending){
        actions.append(button('重试卸载','trash-2',()=>change(id,'tools_uninstall',{id,expectedRevision:record.revision})));
      }else if (record.installedVersion) {
        const controls = document.createElement('div');
        const toggle = button(record.enabled ? '停用' : '启用', record.enabled?'pause':'play', async () => {
          if (changing || toggle.disabled) return;
          toggle.disabled = true;
          if (!record.enabled) return setEnabled(id, true, null, record.revision);
          try {
            const fresh = await ctx.invoke('tools_read');
            if (fresh.tools[id].revision !== record.revision) { await refresh(); return; }
            if (id !== 'ink' || !fresh.inkDisable.hasMarks) return setEnabled(id, false, null, record.revision);
            status.textContent='停用将清除本次临时标注。';
            controls.replaceChildren(
              button('清除本次临时标注并停用','check', () => setEnabled(id, false, fresh.inkDisable.revision, record.revision)),
              button('取消','x', () => { status.textContent='';toggle.disabled = false; controls.replaceChildren(toggle); })
            );
          } catch (error) { toggle.disabled = false; ctx.fail(error); }
        });
        if(!record.enabled)toggle.className='tool-primary';
        toggle.id = 'tool-toggle-' + id;
        controls.append(toggle);
        actions.append(controls);
        const visible=button(record.entryVisible?'隐藏入口':'显示入口',record.entryVisible?'pin-off':'pin',()=>change(id,'tools_set_entry_visible',{id,visible:!record.entryVisible,expectedRevision:record.revision}));
        if(record.entryVisible)visible.title='隐藏入口（仍可使用快捷键）';
        actions.append(visible);
        if(runtime?.error&&record.enabled)actions.append(button('重试加载','refresh-cw',()=>setEnabled(id,true,null,record.revision)));
        if(!record.enabled){
          const remove=button('卸载','trash-2',()=>{status.textContent='卸载此工具后，已有内容会保留。';controls.replaceChildren(
            button('保留内容并卸载','check',()=>change(id,'tools_uninstall',{id,expectedRevision:record.revision})),
            button('取消','x',()=>{status.textContent='';refresh().catch(ctx.fail);})
          );});
          actions.append(remove);
        }
      }
      list.append(row);
    }
    picker.onchange = async () => {
      const file = picker.files[0];
      picker.value = '';
      if (!file || install.disabled) return;
      install.disabled = true;
      let requested;
      let stateKnown = true;
      try {
        if (file.size > 2 * 1024 * 1024) throw Error('工具包超出大小限制');
        status.textContent = '正在校验工具包…';
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        requested = await ctx.invoke('tools_inspect_package', {bytes});
        if(requested.id!==toolId)throw Error('所选安装包与当前工具不匹配');
        const expectedRevision = state.tools[requested.id].revision;
        status.textContent = '正在安装…';
        await ctx.invoke('tools_install_package', {bytes, expectedRevision});
        await refresh();
        status.textContent = '已安装' + state.catalog[requested.id].panel.label;
      } catch (error) {
        if (!ctx.active()) return;
        status.textContent = '';
        try { await refresh(); } catch (readError) {
          stateKnown = false;
          ctx.fail('工具状态未确认，请重新打开工具详情。' + String(readError));
          return;
        }
        if (requested && requested.id===toolId && state.tools[requested.id].installedVersion === requested.version) {
          status.textContent = '已核对安装状态：' + state.catalog[requested.id].panel.label + ' ' + requested.version;
        }
        ctx.fail(error);
      } finally {
        if (ctx.active()) install.disabled = !stateKnown;
      }
    };
    ctx.onToolChange?.(()=>{if(!changing)refresh().catch(readFailed);});
    await refresh().catch(readFailed);
  }};
}};
