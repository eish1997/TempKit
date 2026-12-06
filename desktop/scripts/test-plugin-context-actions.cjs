'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
module.exports=async function({board,webview,until,root,candidate}){
 const directory=path.dirname(candidate),checks=[];
 const check=text=>{checks.push(text);console.log(text);};
 await board.evaluate("document.querySelector('#settings').click()");
 const settings=await webview('manager');
 const call=(page,name,args={})=>page.evaluate('window.__TAURI__.core.invoke('+JSON.stringify(name)+','+JSON.stringify(args)+')');
 const state=()=>call(settings,'tools_read');
 const host=async(id,command,args={})=>call(board,command,{...args,toolGeneration:(await state()).runtime[id].generation});
 const right=id=>board.evaluate("document.querySelector('#"+id+"-entry').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
 const notes=()=>host('notes','notes_list');
 const record=async id=>(await state()).tools[id];
 async function enabled(id,value){
  await call(settings,'tools_set_enabled',{id,enabled:value,expectedRevision:(await record(id)).revision,clearRevision:null});
  await until(()=>board.evaluate("document.querySelector('#"+id+"-entry').hidden==="+(!value)),'entry '+id+' '+value);
 }
 async function install(id,file,replace){
  const r=await record(id);
  const bytes=[...fs.readFileSync(file)];
  replace=replace && r.installedVersion===JSON.parse(Buffer.from(bytes).toString('utf8')).version;
  await call(settings,replace?'tools_replace_local_build':'tools_install_package',{bytes,expectedRevision:r.revision,...(replace?{expectedSha256:r.installedSha256}:{})});
  await enabled(id,true);
 }
 const pkg=id=>path.join(directory,'packages',fs.readdirSync(path.join(directory,'packages')).find(f=>f.startsWith(id+'-')&&f.endsWith('.qgtool')));
 const fault=sql=>{
  assert(fs.existsSync(path.join(root,'quickgen-isolated-v1')));
  execFileSync('python',['-c','import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2]); db.commit()',path.join(root,'resource-store','metadata.sqlite'),sql]);
 };
 try{
  await install('notes',path.resolve(__dirname,'../evidence/tool-plugins/p5-packages/isolated-panel-packages/notes-1.0.4-8a31cd9a6b39.qgtool'),false);
  await right('notes');await until(async()=>(await notes()).length===1,'legacy right-click');
  let editor=await webview('note');
  const write=async(text)=>{await until(()=>editor.evaluate("!!document.querySelector('.ProseMirror[contenteditable=true]')"),'editable');await editor.evaluate("document.querySelector('.ProseMirror').focus()");await editor.send('Input.insertText',{text});};
  await write('保留旧正文');
  await until(async()=>(await notes()).some(n=>n.text.includes('保留旧正文')),'saved old note');
  await enabled('notes',false);editor.close();
  await install('notes',pkg('notes'),true);assert.equal((await notes())[0].text,'保留旧正文');
  check('旧包右键创建一次，旧正文经停用与新包启用保留');
  await right('notes');await until(async()=>(await notes()).length===2,'new right-click');
  const rows=await notes(),created=rows.find(n=>!n.text);
  await host('notes','note_open',{id:created.id});
  editor=await webview('note',created.id);
  fault("CREATE TRIGGER context_write_fault BEFORE UPDATE ON notes BEGIN SELECT RAISE(FAIL,'isolated context write failure'); END");
  try{
   await write('故障草稿');
   await until(()=>editor.evaluate("document.querySelector('#status').textContent.includes('isolated context write failure')"),'visible save failure');
   await assert.rejects(enabled('notes',false));
   assert((await record('notes')).enabled);
   assert(await editor.evaluate("document.querySelector('.ProseMirror').textContent.includes('故障草稿')"));
  }finally{fault('DROP TRIGGER context_write_fault');}
  await enabled('notes',false);editor.close();
  await right('notes');await enabled('notes',true);
  const restored=await notes();assert.equal(restored.length,2);assert(restored.some(n=>n.id===created.id&&n.text.includes('故障草稿')));assert(restored.some(n=>n.text==='保留旧正文'));
  check('新包右键只新建一次；写入失败保留草稿，阻止停用；恢复后保存并重启用，停用期间右键无效');
  const oldInk=path.resolve(__dirname,'../src-tauri/tests/fixtures/ink-local-build-1.0.7.qgtool');
  await install('ink',oldInk,false);
  let surface;
  const snap=()=>call(surface,'ink_snapshot');
  async function stroke(){
   await board.evaluate("document.querySelector('#ink-entry').click()");
   await until(async()=>(await host('ink','ink_snapshot')).session.active,'active ink');
   const ink=surface=await webview('ink');
   await until(()=>ink.evaluate("typeof document.querySelector('#ink')?.onpointerdown==='function' && !!document.querySelector('#ink').style.getPropertyValue('--ink-pencil-cursor')"),'ink controls ready');
   await ink.send('Page.bringToFront',{});
   await until(()=>ink.evaluate("document.elementFromPoint(120,120)?.id==='ink'"),'visible ink canvas');
   await ink.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:120,y:120,buttons:0});
   for(const [type,x] of [['mousePressed',120],['mouseMoved',150],['mouseReleased',180]]){
    await ink.send('Input.dispatchMouseEvent',{type,x,y:120,button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1});
   }
   await until(async()=>(await snap()).session.objects.length===1,'one stroke');
  }
  await stroke();await right('ink');await until(async()=>!(await snap()).session.objects.length,'legacy clear');
  surface.close();await enabled('ink',false);await install('ink',pkg('ink'),true);
  await stroke();await right('ink');
  await until(()=>board.evaluate("document.querySelector('#hint-text').textContent.includes('清空本次全部画笔标注')"),'new confirmation');
  await board.screenshot('ink-context-confirm');
  await board.evaluate("document.querySelector('#hint-close').click()");
  assert.equal((await snap()).session.objects.length,1);
  await right('ink');await board.evaluate("document.querySelector('#hint-action').click()");
  await until(async()=>!(await snap()).session.objects.length,'confirmed clear');
  surface.close();await enabled('ink',false);await right('ink');await enabled('ink',true);
  check('同一宿主旧画笔直接清空，新包取消保留笔迹，确认后清空；停用及重新启用成功');
  fs.writeFileSync(path.join(root,'panel-actions-proof.json'),JSON.stringify({checks,tools:(await state()).tools},null,2));
 }finally{settings.close();}
};
