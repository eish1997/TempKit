'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function until(read) {
  for (let i = 0; i < 100; i++) {
    const result = await read();
    if (result) return result;
    await delay(150);
  }
  throw Error('WebView readiness timeout');
}

async function run(root, port, adapter, sample, cli) {
  assert.equal(fs.readFileSync(path.join(root,'quickgen-isolated-v1'),'utf8'),'QuickGen isolated test data v1');
  const target = await until(async () => {
    const list = await (await fetch('http://127.0.0.1:'+Number(port)+'/json/list')).json();
    return list.find(t=>t.url.endsWith('/board.html') && new URL(t.url).hostname==='tauri.localhost');
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws,'open');
  let seq = 0;
  async function cdp(method, params) {
    const id = ++seq;
    const result = new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.removeEventListener('message',receive);reject(Error('CDP timeout '+method));},8000);
      function receive(event) {
        const msg=JSON.parse(event.data);
        if(msg.id!==id)return;
        clearTimeout(timer);
        ws.removeEventListener('message',receive);
        if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
      }
      ws.addEventListener('message',receive);
    });
    ws.send(JSON.stringify({id,method,params}));
    return result;
  }
  async function evaluate(expression) {
    const reply=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  }
  const paid=!!process.env.TEMPKIT_G5_SERVER;
  const testingTrials=!!process.env.TEMPKIT_G5_FIXTURE_PORT||paid;
  const child=spawn(adapter,testingTrials?['--client-state',path.join(root,'isolated-client')]:[],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout});
  const responses=lines[Symbol.asyncIterator]();
  async function request(method,params) {
    const id=++seq;
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    const received=await responses.next();
    assert(!received.done);
    const reply=JSON.parse(received.value);
    assert.equal(reply.id,id);
    assert(!reply.error,JSON.stringify(reply.error));
    return reply.result;
  }
  try {
    await request('initialize',{protocolVersion:'2025-03-26'});
    await until(()=>evaluate("typeof document.querySelector('#files')?.onchange==='function' && !document.body.inert && document.readyState==='complete'"));
    await until(()=>evaluate("window.__TAURI__.core.invoke('storage_status').then(s=>!!s.scene)"));
    if(process.env.TEMPKIT_G5_REOPEN){
      const live=fs.existsSync(path.join(root,'server-trials.json'));
      const evidence=JSON.parse(fs.readFileSync(path.join(root,live?'server-trials.json':'trial-evidence.json'),'utf8'));
      const snapshot=await evaluate("Promise.all(['load_config','scene_snapshot','task_snapshot','codex_connections'].map(c=>window.__TAURI__.core.invoke(c)))");
      const [cfg,scene,tasks,pairs]=snapshot;
      assert.equal(cfg.abilities.length,1);assert.equal(cfg.abilities[0].id,evidence.card.receipt.cardId);
      const first=live?tasks.find(t=>t.id===evidence.rounds[0]).request.parameters:evidence.received[0];
      assert.equal(cfg.abilities[0].prompt,first.prompt);
      assert.equal(cfg.abilities[0].imageParameters.size,first.size);
      assert.equal(cfg.abilities[0].imageParameters.quality??null,first.quality??null);
      assert.equal(tasks.length,4);assert(tasks.every(t=>t.state==='succeeded'));
      assert.equal(scene.items.filter(i=>i.result).length,4);assert.deepEqual(pairs.pids,[]);
      console.log('Restart recovered selected first card, four completed tasks and four results, with zero paired clients');return;
    }
    await evaluate("window.__TAURI__.core.invoke('codex_pair_isolated',{pid:"+child.pid+"})");
    if(process.env.TEMPKIT_G5_HANDOFF){
      const call=(name,args)=>request('tools/call',{name,arguments:args});
      const bytes=fs.readFileSync(sample);
      const placed=await call('put_board_image',{name:'handoff.png',image:'data:image/png;base64,'+bytes.toString('base64')});
      assert(!placed.isError,JSON.stringify(placed));
      const read=await call('board_selection',{});
      assert.equal(read.content.find(b=>b.type==='image').data,bytes.toString('base64'));
      const models=JSON.parse((await call('trial_models',{})).content[0].text);
      const version=models[0].versions[0];
      const rule={schema_version:1,capability:version.binding,ceiling_micros:2,expires_at_s:Math.floor(Date.now()/1000)+900,evidence:'Offline fixture price evidence',scope:{size:version.sizes[0],quality:version.qualities[0],max_prompt_bytes:1024,max_input_width:320,max_input_height:240,max_input_bytes:100000}};
      assert(!(await call('propose_cost_rule',{rule})).isError);
      await evaluate("window.__TAURI__.core.invoke('open_manager',{mode:'settings'}).then(()=>window.__TAURI__.core.invoke('show_manager'))");
      const manager=await until(async()=>(await (await fetch('http://127.0.0.1:'+Number(port)+'/json/list')).json()).find(t=>t.url.includes('manager.html')));
      const panel=new WebSocket(manager.webSocketDebuggerUrl);await once(panel,'open');
      async function inspect(expression){const incoming=once(panel,'message');panel.send(JSON.stringify({id:++seq,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));const [msg]=await incoming;return JSON.parse(msg.data).result?.result?.value;}
      try{
        await until(()=>inspect("!!document.querySelector('#settings-budget')"));
        await inspect("document.querySelector('#settings-budget').click()");
        await until(()=>inspect("document.body.textContent.includes('Offline fixture price evidence')"));
        await inspect("[...document.querySelectorAll('button')].find(b=>b.textContent==='确认采用这份规则').click()");
        await until(()=>inspect("document.body.textContent.includes('已保存，可回到 Codex')"));
      }finally{panel.close();}
      assert.deepEqual(await evaluate("window.__TAURI__.core.invoke('task_snapshot')"),[]);
      console.log('MCP image placement and byte readback, scoped fee proposal and UI confirmation passed; no generation tasks.');return;
    }
    if(paid && process.env.TEMPKIT_G5_RECOVER){
      const tasks=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
      assert.equal(tasks.length,1);const task=tasks[0];
      assert.equal(task.request.parameters.prompt,'Render this texture in blue ink');
      if(task.state!=='succeeded'){
        await evaluate("window.__TAURI__.core.invoke('image_retry_save',"+JSON.stringify({id:task.id,attempt:task.attempt,eventVersion:task.event_version})+")");
        await until(()=>evaluate("window.__TAURI__.core.invoke('task_snapshot').then(ts=>ts.length===1&&ts[0].state==='succeeded')"));
      }
      await evaluate("document.querySelector('.outline-thumb[aria-label=\"大纲：A.png\"]').click()");
      return await require('./g5-fixture-trials.cjs')({root,sample,request,evaluate,cdp,until,child,first:{},paid,real:()=>recognize(cli,root,adapter,child.pid,evaluate,sample,true)});
    }
    const args={name:'board_selection',arguments:{}};
    const empty=await request('tools/call',args);
    if(process.env.TEMPKIT_G5_MISMATCH){
      assert.equal(empty.isError,true);
      assert.match(empty.content[0].text,/协议不兼容/);
      console.log('Mismatched host and adapter returned an explicit protocol error');return;
    }
    assert.match(empty.content[0].text,/先在画板选择/);
    const doc=await cdp('DOM.getDocument',{});
    const field=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#files'});
    await cdp('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[path.resolve(sample)]});
    await until(()=>evaluate("document.querySelector('.outline-thumb')!==null"));
    await evaluate("document.querySelector('.outline-thumb').click()");
    const result=await request('tools/call',args);
    assert(!result.isError,result.content[0].text);
    const image=result.content.find(i=>i.type==='image');
    assert.equal(image.mimeType,'image/png');
    const actual=Buffer.from(image.data,'base64');
    assert.deepEqual(actual,fs.readFileSync(sample));
    fs.writeFileSync(path.join(root,'returned-image.png'),actual);
    const evidence={adapterPid:child.pid,source:JSON.parse(result.content[0].text),sha256:crypto.createHash('sha256').update(actual).digest('hex'),checks:['empty selection','selected original bytes']};
    if(evidence.source.reference){
      const read=reference=>request('tools/call',{name:'read_board_image',arguments:{reference}});
      const denied=await read('selection-unknown');
      assert.equal(denied.isError,true);
      await until(()=>evaluate("window.__TAURI__.core.invoke('scene_snapshot').then(s=>s.items.length===1)"));
      const replay=await read(evidence.source.reference);
      assert.equal(replay.content.find(i=>i.type==='image')?.data,image.data);
      evidence.checks.push('unknown reference rejected','issued reference returns same bytes');
    }
    fs.writeFileSync(path.join(root,'selection-evidence.json'),JSON.stringify(evidence,null,2));
    console.log(JSON.stringify(evidence));
    if(process.env.TEMPKIT_G5_FAULTS)await require('./test-g5-faults.cjs')({root,sample,adapter,request,evaluate,until,child,first:evidence.source});
    else if(testingTrials)await require('./g5-fixture-trials.cjs')({root,sample,request,evaluate,cdp,until,child,first:evidence.source,real:cli?()=>recognize(cli,root,adapter,child.pid,evaluate,sample,true):null,paid});
    if(cli && !testingTrials) await recognize(cli,root,adapter,child.pid,evaluate,sample);
    if(!testingTrials && !cli && evidence.source.reference){
      const zlib=require('node:zlib');
      function chunk(name,data){
        const type=Buffer.from(name),frame=Buffer.alloc(data.length+12);
        frame.writeUInt32BE(data.length,0);type.copy(frame,4);data.copy(frame,8);
        frame.writeUInt32BE(zlib.crc32(frame.subarray(4,-4)),frame.length-4);return frame;
      }
      const width=900,height=600,header=Buffer.alloc(13);
      header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
      const pixels=crypto.randomBytes((width*3+1)*height);
      for(let y=0;y<height;y++)pixels[y*(width*3+1)]=0;
      const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
      assert(png.length>1048576);
      const filename=path.join(root,'large.png');fs.writeFileSync(filename,png);
      await cdp('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[filename]});
      await until(()=>evaluate("document.querySelectorAll('.outline-thumb').length===2"));
      await evaluate("document.querySelector('.outline-thumb[aria-label*=large]').click()");
      const preview=await request('tools/call',args);
      const source=JSON.parse(preview.content[0].text);
      assert.equal(source.preview,true);assert.equal(source.media.width,900);
      assert.equal(source.previewWidth,480);assert.equal(source.previewHeight,320);
      assert(Buffer.from(preview.content[1].data,'base64').length<=1048576);
      const old=await request('tools/call',{name:'read_board_image',arguments:{reference:evidence.source.reference}});
      assert.equal(old.content[1].data,image.data);
      if(process.env.TEMPKIT_G5_MULTI){
        await evaluate("if(document.body.classList.contains('desktop-mode'))document.querySelector('#canvas-mode').click();document.querySelector('#fit').click()");
        await delay(350);
        const corners=await evaluate(`(()=>{
          const r=[...document.querySelectorAll('.board-image figure')].map(el=>el.getBoundingClientRect());
          const left=Math.max(1,Math.min(...r.map(b=>b.left))-5),top=Math.max(1,Math.min(...r.map(b=>b.top))-5);
          const right=Math.min(innerWidth-2,Math.max(...r.map(b=>b.right))+5),bottom=Math.min(innerHeight-2,Math.max(...r.map(b=>b.bottom))+5);
          for(const pair of [[[left,top],[right,bottom]],[[right,bottom],[left,top]],[[right,top],[left,bottom]],[[left,bottom],[right,top]]]){
            const hit=document.elementFromPoint(...pair[0]);
            if(hit?.closest('#canvas')&&!hit.closest('.board-image,.generation-job'))return pair;
          }
          throw Error('Could not locate empty canvas corner');
        })()`);
        for(const [type,point,buttons] of [['mousePressed',corners[0],1],['mouseMoved',corners[1],1],['mouseReleased',corners[1],0]]){
          await cdp('Input.dispatchMouseEvent',{type,x:point[0],y:point[1],buttons,button:type==='mouseMoved'?'none':'left',clickCount:1});
        }
        const multi=JSON.parse((await request('tools/call',args)).content[0].text);
        assert.equal(multi.count,2);assert.deepEqual(multi.items.map(i=>i.name),['A.png','large.png']);
        assert.deepEqual(multi.items.map(i=>[i.width,i.height]),[[320,240],[900,600]]);
        evidence.checks.push('native canvas marquee returns ordered image names and dimensions');
      }
      if(process.env.TEMPKIT_G5_EXPIRY){
        const waitStarted=Date.now();
        await delay(301000);
        const expired=await request('tools/call',{name:'read_board_image',arguments:{reference:evidence.source.reference}});
        assert(expired.isError);assert.match(expired.content[0].text,/过期/);
        evidence.checks.push('expired original grant after '+(Date.now()-waitStarted)+' ms');
        const fresh=await request('tools/call',args);assert(!fresh.isError);
      }
      await evaluate("window.__TAURI__.core.invoke('codex_disconnect',{pid:"+child.pid+"})");
      const disconnected=await request('tools/call',args);
      assert.equal(disconnected.isError,true);
      evidence.checks.push('large preview with source dimensions','original reference after selection changed','revoked client denied');
      fs.writeFileSync(path.join(root,'selection-evidence.json'),JSON.stringify(evidence,null,2));
    }
  } finally {
    child.stdin.end();
    ws.close();
  }
}

async function recognize(cli,root,adapter,previousPid,evaluate,sample,trials=false) {
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'tempkit-recognition-'));
  const answer=path.join(root,process.env.TEMPKIT_G5_RECOVER?'codex-recovered-recognition.txt':'codex-recognition.txt');
  const firstSettings=process.env.TEMPKIT_G5_SEEDREAM?'omit quality, size 1024x1024':'quality first, size 320x240';
  const secondSettings=process.env.TEMPKIT_G5_SEEDREAM?'size 2048x2048':'quality second';
  const fixtureModel=process.env.TEMPKIT_G5_SEEDREAM?'doubao-seedream-4-0-250828':'fixture-image';
  const chat=!!process.env.TEMPKIT_G5_CHAT;
  const prompt=process.env.TEMPKIT_G5_SERVER?
    `Use only TempKit MCP in this isolated acceptance. Use connection ${JSON.parse(fs.readFileSync(path.join(root,'paid-connection.json'),'utf8'))} and ${process.env.TEMPKIT_G5_PRO?'gemini-3-pro-image':chat?'gemini-3.1-flash-image':'doubao-seedream-4-0-250828'}. Each generation uses one selected original image. ${chat?'Omit size, quality, and response_format in every call.':'Use response_format b64_json and omit quality.'} On any error, unknown acceptance, failure or unavailable result, immediately end without further start_trial calls. Get the selected A.png. Submit round-1 exactly once, prompt exactly "Render this texture in blue ink"${chat?'':', size 1024x1024'}. Poll trial_status until success, then retrieve trial_result and visually describe it. Only after success, submit round-2 once with the same original A reference, prompt exactly "Render this texture in red chalk"${chat?'':', size 2048x2048'}. Check success, retrieve and visually inspect the second result. The operator will now select B.png: wait until board_selection identifies B.png. Submit round-3 once with B using the exact round-2 configuration. On success save round-1 as 第一轮纹理 with saveKey save-first. Summarize what you saw. Do not send any fourth submission or retry a failed submission.`:
    trials?
    `Use only the TempKit MCP tools in this isolated test conversation. I authorize exactly three test generations on the local fixture only. Get the selected A image. Confirm ${fixtureModel} on connection local is listed. Run round-1 with A, prompt exactly 指令一, ${firstSettings}, response_format b64_json. Retrieve and visually examine the resulting image. Run round-2 using the same original A reference, prompt exactly 指令二, ${secondSettings}, other parameters unchanged. Retrieve and examine that result. The test operator will have selected B by this point. Read the current board selection and verify B.png, then run round-3 with B and all round-2 settings. Wait for successful completion. Save round-1 (the first round) as 第一轮纹理 with saveKey save-first. Describe the images you actually saw for round-1 and round-2 and the quadrant of the green square in each, in English. No shell, file, or other tools. If result placement is pending, re-query that operation; never submit an extra generation.`:
    'Use only the TempKit board_selection MCP tool. Examine the returned image pixels. Respond with the texture or main shape and the quadrant of the bright green square (top-left, top-right, bottom-left, bottom-right). If no image is returned, report the error. Do not inspect files or use any other tools.';
  const model=process.env.TEMPKIT_TEST_CODEX_MODEL;
  const native=cli.toLowerCase().endsWith('.exe');
  const allowed=trials?['board_selection','trial_models','start_trial','trial_status','trial_result','save_trial']:['board_selection'];
  const selectionApproval=['-c','mcp_servers.tempkit.enabled_tools='+JSON.stringify(allowed),...allowed.flatMap(name=>['-c','mcp_servers.tempkit.tools.'+name+'.approval_mode="approve"'])];
  if(trials)selectionApproval.push('-c','mcp_servers.tempkit.args='+JSON.stringify(['--client-state',path.join(root,'codex-acceptance-client')]));
  const instructions=process.env.TEMPKIT_G5_RECOVER?prompt.replace(/Submit round-1 exactly once,[^.]*\./,'Round-1 already exists for this client. Query round-1 and retrieve its saved result. Never call start_trial for round-1.'):prompt;
  const client=spawn(native?cli:process.execPath,[...(native?[]:[cli]),'exec','--json',...(model?['--model',model]:[]),'--ephemeral','--skip-git-repo-check','--sandbox','read-only','-c','mcp_servers.tempkit.command='+JSON.stringify(adapter),...selectionApproval,'-o',answer,instructions],{cwd,stdio:['ignore','pipe','pipe'],windowsHide:true});
  const calls=[];
  createInterface({input:client.stdout}).on('line',line=>{
    try{const {item}=JSON.parse(line);if(item?.type==='mcp_tool_call')calls.push({server:item.server,tool:item.tool,status:item.status});}catch{}
  });
  const diagnostics=new Set();
  client.stderr.on('data',chunk=>{
    const message=chunk.toString();
    for(const pattern of [/\b(?:401|403|429|500|502|503|504)\b/g,/unauthorized|not logged in|authentication|timed out|reconnecting|stream disconnected|connection refused|error sending request|usage limit|unsupported model|model_not_found/gi]){
      for(const match of message.matchAll(pattern))diagnostics.add(match[0].toLowerCase());
    }
  });
  const done=once(client,'exit');
  const command="$p=Get-Process -Name tempkit-mcp -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TEMPKIT_TEST_ADAPTER -and $_.Id -ne [int]$env:TEMPKIT_PREVIOUS_PID }; if (@($p).Count -eq 1) { $p.Id }";
  const {execFileSync}=require('node:child_process');
  let pid;
  for(let attempt=0;attempt<60 && client.exitCode===null;attempt++){
    const id=execFileSync('powershell.exe',['-NoProfile','-Command',command],{encoding:'utf8',windowsHide:true,env:{...process.env,TEMPKIT_TEST_ADAPTER:adapter,TEMPKIT_PREVIOUS_PID:String(previousPid)}}).trim();
    if(/^\d+$/.test(id)){pid=Number(id);break;}
    await delay(200);
  }
  if(pid)await evaluate("window.__TAURI__.core.invoke('codex_pair_isolated',{pid:"+pid+"})");
  const [code]=await done;
  fs.writeFileSync(path.join(root,process.env.TEMPKIT_G5_RECOVER?'codex-recovered-client-status.json':'codex-client-status.json'),JSON.stringify({code,pairedPid:pid,calls,diagnostics:[...diagnostics]}));
  assert.equal(code,0,'Codex CLI exit: '+[...diagnostics].join(', '));
  assert(pid,'Codex adapter process missing');
  const response=fs.readFileSync(answer,'utf8');
  if(trials){
    if(process.env.TEMPKIT_G5_SERVER){assert(calls.some(c=>c.tool==='save_trial'&&c.status==='completed'),'Real Codex stopped before saving; reconcile before any retry');return;}
    assert(calls.filter(c=>c.tool==='trial_result' && c.status==='completed').length>=2);
    assert(calls.some(c=>c.tool==='save_trial' && c.status==='completed'));
    assert(/brick/i.test(response) && /circle|disk|disc/i.test(response),'Both returned images must be recognized');
    console.log('Codex inspected results and saved a round.');return;
  }
  const expected=JSON.parse(fs.readFileSync(path.join(path.dirname(sample),'expected.json'),'utf8').replace(/^\uFEFF/,'')).find(v=>v.sample===path.basename(sample,'.png'));
  assert(response.toLowerCase().includes(expected.markerQuadrant),'Marker mismatch');
  assert(/wood/i.test(response),'Expected wood texture');
  console.log('Codex recognized texture and random marker: '+response);
}
run(...process.argv.slice(2)).catch(error=>{
  const root=process.argv[2];
  if(fs.existsSync(path.join(root,'quickgen-isolated-v1')))fs.writeFileSync(path.join(root,'acceptance-error.txt'),String(error.stack||error).slice(0,3000));
  console.error(error);process.exitCode=1;
});
