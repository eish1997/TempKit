'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');

module.exports=async function faults({root,sample,adapter,request,evaluate,until,child,first}){
  const calls=[],checks=[];
  const invoke=(name,args)=>request('tools/call',{name,arguments:args});
  const spec={connection:'local',model:'fixture-image',size:'320x240',quality:'first',response_format:'b64_json',prompt:'故障演练'};
  const args={operation:'archive',reference:first.reference,spec};
  const server=http.createServer(async(req,res)=>{
    for await(const chunk of req){void chunk;}
    calls.push(req.url);
    if(calls.length===2){req.socket.destroy();return;}
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:[{b64_json:fs.readFileSync(sample).toString('base64')}]}));
  });
  function archiveFault(enabled){
    assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'utf8'),'QuickGen isolated test data v1');
    const ddl=enabled?"CREATE TRIGGER g5_archive_fault BEFORE INSERT ON pending_task_outputs BEGIN SELECT RAISE(ABORT,'isolated pending output fault'); END":"DROP TRIGGER g5_archive_fault";
    execFileSync('python',['-c','import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2]); db.commit(); db.close()',path.join(root,'resource-store/metadata.sqlite'),ddl],{windowsHide:true});
  }
  async function paired(state){
    const proc=spawn(adapter,['--client-state',path.join(root,state)],{stdio:['pipe','pipe','inherit'],windowsHide:true});
    const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
    let id=0;
    async function rpc(method,params){
      proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
      const line=await lines.next();assert(!line.done);
      return JSON.parse(line.value).result;
    }
    await rpc('initialize',{protocolVersion:'2025-03-26'});
    await evaluate("window.__TAURI__.core.invoke('codex_pair_isolated',{pid:"+proc.pid+"})");
    return {
      call:(name,args)=>rpc('tools/call',{name,arguments:args}),
      async loseReply(name,args){
        const done=once(proc,'exit');
        proc.stdout.destroy();
        proc.stdin.end(JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args}})+'\n');
        await done;
      },
      async close(){if(proc.exitCode!==null||proc.signalCode!==null)return;const done=once(proc,'exit');proc.stdin.end();await done;}
    };
  }
  const state=async(call,operation)=>JSON.parse((await call('trial_status',{operation})).content[0].text);
  const clients=[];
  try{
    server.listen(Number(process.env.TEMPKIT_G5_FIXTURE_PORT),'127.0.0.1');await once(server,'listening');
    const invalid=await invoke('start_trial',{...args,spec:{...spec,prompt:'🎨'.repeat(2001)}});
    assert(invalid.isError);assert.equal(calls.length,0);
    const unpriced=await invoke('start_trial',{...args,operation:'no-price',spec:{...spec,quality:'no-rate'}});
    assert(unpriced.isError);assert.equal(calls.length,0);checks.push('invalid prompt and missing fee zero sends');
    archiveFault(true);
    // The real caller loses its stdout stream before the host returns a task ID.
    const closed=once(child,'exit');
    child.stdout.destroy();
    child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:100001,method:'tools/call',params:{name:'start_trial',arguments:args}})+'\n');
    await closed;
    await until(()=>calls.length===1);
    const stranger=await paired('other-client');clients.push(stranger);
    assert((await stranger.call('trial_status',{operation:'archive'})).isError);
    assert((await stranger.call('read_board_image',{reference:first.reference})).isError);
    const resumed=await paired('isolated-client');clients.push(resumed);
    await until(async()=>(await state(resumed.call,'archive')).state==='save_pending');
    const replay=await resumed.call('start_trial',args);
    assert.equal(JSON.parse(replay.content[0].text).taskId,(await state(resumed.call,'archive')).taskId);
    assert.equal(calls.length,1);checks.push('client restart without input grant, same task; foreign client denied');
    archiveFault(false);
    const retry=await resumed.call('retry_trial_save',{operation:'archive'});assert(!retry.isError,retry.content[0].text);
    await until(async()=>(await state(resumed.call,'archive')).state==='succeeded');
    assert.equal(calls.length,1);checks.push('archive retry with no extra generation');
    const selected=JSON.parse((await resumed.call('board_selection',{})).content[0].text);
    const unknown={...args,reference:selected.reference,operation:'lost-after-send'};
    await resumed.call('start_trial',unknown);
    await until(async()=>(await state(resumed.call,unknown.operation)).state==='acceptance_unknown');
    await resumed.call('start_trial',unknown);assert.equal(calls.length,2);
    checks.push('post-send disconnect stays unknown on replay');
    const exhausted=await resumed.call('start_trial',{...unknown,operation:'no-budget'});
    assert(exhausted.isError);assert.match(exhausted.content[0].text,/额度不足/);
    assert.equal(calls.length,2);checks.push('exhausted budget rejects new operation before dispatch');
    const record=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
    assert.equal(record.filter(t=>t.request.preset_id==='tempkit-codex-trial').length,2);
    const save={operation:'archive',saveKey:'lost-card-receipt',name:'存卡回执测试'};
    const readConfig=()=>evaluate("window.__TAURI__.core.invoke('load_config')");
    const before=await readConfig();
    const temporary=path.join(root,'config.tmp');
    fs.mkdirSync(temporary);
    try{
      const failed=await resumed.call('save_trial',save);
      assert(failed.isError);
      assert.deepEqual((await readConfig()).abilities,before.abilities);
    }finally{fs.rmdirSync(temporary);}
    await resumed.loseReply('save_trial',save);
    const committed=await readConfig();
    const created=committed.abilities.filter(c=>!before.abilities.some(old=>old.id===c.id));
    assert.equal(created.length,1);
    const receipt=committed.codexCardReceipts[created[0].id];
    assert.equal(receipt.sourceTask,record.find(t=>t.state==='succeeded').id);
    const recovered=await paired('isolated-client');clients.push(recovered);
    async function replayCard(){
      const reply=await recovered.call('save_trial',save);
      assert(!reply.isError,reply.content[0].text);return JSON.parse(reply.content[0].text);
    }
    assert.deepEqual(await replayCard(),{present:true,receipt});
    await evaluate("window.__TAURI__.core.invoke('save_config',{section:'abilities',value:"+JSON.stringify(before.abilities)+"})");
    assert.deepEqual(await replayCard(),{present:false,receipt});
    assert.deepEqual((await readConfig()).abilities,before.abilities);
    assert.equal(calls.length,2);
    checks.push('card config write failed cleanly; lost save reply survived adapter restart; deleted card stayed deleted on replay');
  }finally{
    for(const c of clients)await c.close();
    server.close();
    fs.writeFileSync(path.join(root,'fault-evidence.json'),JSON.stringify({checks,calls},null,2));
  }
};
