'use strict';
window.quickgenToolSettings = {page() {
  return {title: '工具', mount: async ctx => {
    const list = document.createElement('div');
    list.className='tool-list';
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.qgtool';
    picker.hidden = true;
    const install = document.createElement('button');
    install.id = 'tool-install';
    install.type = 'button';
    install.className = 'settings-entry';
    install.textContent = '安装官方工具包';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    ctx.root.append(list, install, picker, status);
    const retryRead=document.createElement('button');
    retryRead.type='button';retryRead.textContent='重新读取工具状态';retryRead.hidden=true;
    ctx.root.append(retryRead);
    retryRead.onclick=()=>refresh().then(()=>{retryRead.hidden=true;install.disabled=false;}).catch(error=>ctx.fail(error));
    let state, refreshSequence=0, pollTimer;
    ctx.onDispose?.(()=>clearTimeout(pollTimer));
    async function addArke(record){
      if(changing)return;changing=true;
      try{await ctx.invoke('tools_add_arke',{expectedRevision:record.revision});recovered('arke');}
      catch(error){if(ctx.active())failed('arke',error);}
      finally{changing=false;if(ctx.active())await refresh().catch(readFailed);}
    }
    function readFailed(error){list.replaceChildren();install.disabled=true;retryRead.hidden=false;ctx.fail('工具状态未确认，请重新读取。'+String(error));}

    const errors=new Map();
    function failed(id,error){errors.set(id,error);ctx.fail(error);}
    function recovered(id){if(errors.has(id)){ctx.clearError?.(errors.get(id));errors.delete(id);}}
    let changing = false;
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
    function button(text, action) {
      const node = document.createElement('button');
      node.type = 'button';
      node.textContent = text;
      node.onclick = action;
      return node;
    }
    async function change(id,command,args){
      if(changing)return;
      changing=true;
      try{await ctx.invoke(command,args);recovered(id);}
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
      if(preparing||changing)pollTimer=setTimeout(()=>{if(ctx.active())refresh().catch(readFailed);},800);
      list.replaceChildren();
      const order=Object.keys(state.catalog).sort((a,b)=>state.tools[a].order-state.tools[b].order);
      let dragging=null;
      function move(id,target){
        if(!order.includes(id)||!order.includes(target)||id===target)return;
        const next=order.slice();next.splice(next.indexOf(id),1);next.splice(order.indexOf(target),0,id);
        return change(id,'tools_order',{order:next,revisions:next.map(key=>state.tools[key].revision)});
      }
      for (const [index,id] of order.entries()) {
        const definition=state.catalog[id];
        const record = state.tools[id];
        const runtime=state.runtime?.[id];
        const row = document.createElement('div');
        row.dataset.tool = id;
        row.draggable=true;
        row.ondragstart=e=>{dragging=id;e.dataTransfer.setData('text/plain',id);};
        row.ondragover=e=>{if(dragging)e.preventDefault();};
        row.ondrop=e=>{if(dragging){e.preventDefault();move(dragging,id);dragging=null;}};
        row.ondragend=()=>{dragging=null;};
        const label = document.createElement('strong');
        label.textContent = definition.panel.label;
        const detail = runtime?.error ? '加载失败 · '+runtime.error : record.removalPending ? '已停用 · 卸载未完成' : record.installedVersion ?
          record.installedVersion + (record.enabled ? ' · 已启用' : ' · 已停用') : '未安装';
        const summary=document.createElement('div');
        summary.className='tool-summary';summary.append(label,document.createTextNode('　'+detail));
        row.append(summary);
        if(definition.kind==='external'){
          summary.replaceChildren(label,document.createTextNode('　'+(preparing?
            (progress.phase==='verifying'?'正在校验…':'正在下载 · '+((progress.bytes||0)/1048576).toFixed(1)+' MB'):
            record.enabled?'已添加 · 更新由 Arke 管理':record.installedVersion?'已移除入口 · 程序与数据保留':'未添加')));
          if(!preparing&&progress?.phase==='error'){
            const error=document.createElement('p');error.className='tool-download-error';error.textContent=progress.error;row.append(error);
          }
          const add=button(preparing?'正在准备…':record.enabled?'打开':progress?.phase==='error'?'重试添加':'添加 Arke',()=>{
            if(record.enabled)return change(id,'tools_launch_arke',{});
            const work=addArke(record);refresh().catch(readFailed);return work;
          });
          add.id='tool-add-arke';add.disabled=preparing||changing;row.append(add);
          if(record.enabled){
            row.append(button(record.entryVisible?'隐藏入口':'显示入口',()=>change(id,'tools_set_entry_visible',{id,visible:!record.entryVisible,expectedRevision:record.revision})));
            row.append(button('移除入口',()=>setEnabled(id,false,null,record.revision)));
          }
          if(index>0)row.append(button('上移',()=>move(id,order[index-1])));
          if(index+1<order.length)row.append(button('下移',()=>move(id,order[index+1])));
          list.append(row);continue;
        }
        if(record.removalPending){
          row.append(button('重试卸载',()=>change(id,'tools_uninstall',{id,expectedRevision:record.revision})));
        }else if (record.installedVersion) {
          const controls = document.createElement('div');
          const toggle = button(record.enabled ? '停用' : '启用', async () => {
            if (changing || toggle.disabled) return;
            toggle.disabled = true;
            if (!record.enabled) return setEnabled(id, true, null, record.revision);
            try {
              const fresh = await ctx.invoke('tools_read');
              if (fresh.tools[id].revision !== record.revision) { await refresh(); return; }
              if (id !== 'ink' || !fresh.inkDisable.hasMarks) return setEnabled(id, false, null, record.revision);
              controls.replaceChildren(
                button('清除本次临时标注并停用', () => setEnabled(id, false, fresh.inkDisable.revision, record.revision)),
                button('取消', () => { toggle.disabled = false; controls.replaceChildren(toggle); })
              );
            } catch (error) { toggle.disabled = false; ctx.fail(error); }
          });
          toggle.id = 'tool-toggle-' + id;
          controls.append(toggle);
          row.append(controls);
          const visible=button(record.entryVisible?'隐藏入口':'显示入口',()=>change(id,'tools_set_entry_visible',{id,visible:!record.entryVisible,expectedRevision:record.revision}));
          visible.title='隐藏入口后仍可使用快捷键';
          row.append(visible);
          if(runtime?.error&&record.enabled)row.append(button('重试加载',()=>setEnabled(id,true,null,record.revision)));
          if(!record.enabled){
            const remove=button('卸载',()=>controls.replaceChildren(
              button('保留内容并卸载',()=>change(id,'tools_uninstall',{id,expectedRevision:record.revision})),
              button('取消',()=>refresh().catch(ctx.fail))
            ));
            row.append(remove);
          }
        }
        if(index>0)row.append(button('上移',()=>move(id,order[index-1])));
        if(index+1<order.length)row.append(button('下移',()=>move(id,order[index+1])));
        list.append(row);
      }
    }
    install.onclick = () => picker.click();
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
          ctx.fail('工具状态未确认，请重新打开工具设置。' + String(readError));
          return;
        }
        if (requested && state.tools[requested.id].installedVersion === requested.version) {
          status.textContent = '已核对安装状态：' + state.catalog[requested.id].panel.label + ' ' + requested.version;
        }
        ctx.fail(error);
      } finally {
        if (ctx.active()) install.disabled = !stateKnown;
      }
    };
    await refresh().catch(readFailed);
  }};
}};
