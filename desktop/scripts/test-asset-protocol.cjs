'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
module.exports=async function({board,webview,until,root,candidate,restart}){
 await board.evaluate("document.querySelector('#library').click()");
 const manager=await webview('manager');
 const read=()=>manager.evaluate("window.__TAURI__.core.invoke('asset_directory')");
 const search=label=>manager.evaluate("(()=>{const el=document.querySelector('input[type=search]');el.value="+JSON.stringify(label)+";el.dispatchEvent(new Event('input'));return [...document.querySelectorAll('.library-card')].map(c=>c.id);})()");
 const proof=path.join(root,'asset-protocol.json');
 try{
  await until(()=>manager.evaluate("!!document.querySelector('#tool-notes')"),'library mounted');
  if(restart){const saved=JSON.parse(fs.readFileSync(proof));assert.deepEqual(await search('归档'),['card-'+saved.cardId]);assert.deepEqual(await search('已移除'),[]);return;}
  const client=spawn(path.join(path.dirname(candidate),'tempkit-mcp.exe'),['--client-state',path.join(path.dirname(root),'native-27163aca01024c0290bde62453d78fd7','isolated-client')],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  const lines=createInterface({input:client.stdout})[Symbol.asyncIterator]();
  let sequence=0;
  async function rpc(method,params){
   client.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++sequence,method,params})+'\n');
   const reply=JSON.parse((await lines.next()).value);assert(!reply.error);return reply.result;
  }
  try{
   await rpc('initialize',{protocolVersion:'2025-03-26'});
   const schema=(await rpc('tools/list',{})).tools.find(t=>t.name==='save_trial').inputSchema;
   assert.equal(schema.properties.tags.items.type,'string');assert(!schema.required.includes('tags'));
   await board.evaluate("window.__TAURI__.core.invoke('codex_pair_isolated',{pid:"+client.pid+"})");
   if(!await board.evaluate("!!document.querySelector('.outline-thumb')")){
    await board.chooseFile(path.resolve(__dirname,'../../design/asset-library/tag-preview.png'),'#files');
   }
   await until(()=>board.evaluate("!!document.querySelector('.outline-thumb')"),'isolated selection');
   await board.evaluate("document.querySelector('.outline-thumb').click()");
   const selected=await rpc('tools/call',{name:'board_selection',arguments:{}});
   assert(!selected.isError,selected.content[0].text);
   const args={operation:'archive',saveKey:'library-fixture',name:'协议验收',tags:['归档','已移除',' 归档 ']};
   async function save(args){
    const result=await rpc('tools/call',{name:'save_trial',arguments:args});
    assert(!result.isError,result.content[0].text);return JSON.parse(result.content[0].text);
   }
   assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'utf8'),'QuickGen isolated test data v1');
   const fault=path.join(root,'config.tmp');
   fs.mkdirSync(fault);
   try{
    const failed=await rpc('tools/call',{name:'save_trial',arguments:args});
    assert(failed.isError);assert(!(await read()).some(a=>a.name===args.name));
   }finally{fs.rmdirSync(fault);}
   const first=await save(args),id=first.receipt.cardId;
   await until(async()=>(await search('已移除')).includes('card-'+id),'Agent tag searchable');
   await manager.evaluate("window.__TAURI__.core.invoke('asset_edit_tag',"+JSON.stringify({kind:'preset',id,previous:'已移除',value:''})+")");
   assert.deepEqual(await save(args),first);
   const rows=(await read()).filter(a=>a.id===id);assert.equal(rows.length,1);assert.deepEqual(rows[0].tags,['归档']);
   const oldArgs={operation:'archive',saveKey:'legacy',name:'旧调用'};
   const legacy=await save(oldArgs);assert(legacy.present);
   const legacyCard=(await read()).find(a=>a.id===legacy.receipt.cardId);
   await manager.evaluate("window.__TAURI__.core.invoke('preset_edit',"+JSON.stringify({edit:{action:'deletePreset',expected:legacyCard.card,target:1}})+")");
   const absent=await save({...oldArgs,tags:['不应复活']});assert(!absent.present);assert.deepEqual(absent.receipt,legacy.receipt);
   assert(!(await read()).some(a=>a.id===legacy.receipt.cardId));
   fs.writeFileSync(proof,JSON.stringify({cardId:id,sourceTask:first.receipt.sourceTask,legacy:true,replay:true,writeRetried:true,deletedCardReplay:absent,schema:schema.properties.tags},null,2));
  }finally{const done=once(client,'exit');client.stdin.end();await done;}
 }finally{manager.close();}
};
