'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

module.exports=async function trials({root,sample,request,evaluate,cdp,until,child,first,real,paid=false}){
  const sources=Object.fromEntries(['A','B','C'].map(id=>[id,fs.readFileSync(path.join(path.dirname(sample),id+'.png'))]));
  const received=[];
  const seedream=!!process.env.TEMPKIT_G5_SEEDREAM;
  const chat=!!process.env.TEMPKIT_G5_CHAT;
  const model=process.env.TEMPKIT_G5_PRO?'gemini-3-pro-image':chat?'gemini-3.1-flash-image':seedream?'doubao-seedream-4-0-250828':'fixture-image';
  const sizeFor=quality=>chat?undefined:seedream?(quality==='first'?'1024x1024':'2048x2048'):'320x240';
  const server=http.createServer(async(req,res)=>{
    try{
      assert.equal(req.method,'POST');assert.equal(req.url,seedream?'/v1/images/generations':'/v1/images/edits');
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      if(seedream){
        assert.equal(req.headers['content-type'],'application/json');
        const body=JSON.parse(Buffer.concat(chunks));
        assert.equal(body.n,1);assert.equal(body.stream,false);assert.equal(body.sequential_image_generation,'disabled');
        assert.equal(body.response_format,'b64_json');assert(!('quality' in body));
        assert(body.image.startsWith('data:image/png;base64,'));
        received.push({input:digest(Buffer.from(body.image.slice('data:image/png;base64,'.length),'base64')),prompt:body.prompt,model:body.model,size:body.size,quality:null});
      }else{
      const form=await new Response(Buffer.concat(chunks),{headers:{'Content-Type':req.headers['content-type']}}).formData();
      const image=form.get('image');assert(image);
      received.push({input:digest(Buffer.from(await image.arrayBuffer())),prompt:form.get('prompt'),model:form.get('model'),size:form.get('size'),quality:form.get('quality')});
      }
      assert(received.length<=4);
      if(real && received.length===2)await importFile('B');
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({data:[{b64_json:sources[['B','C','A','B'][received.length-1]].toString('base64')}]}));
    }catch(error){res.writeHead(400);res.end('invalid fixture request');console.error(error.message);}
  });
  if(!paid){
    server.listen(Number(process.env.TEMPKIT_G5_FIXTURE_PORT),'127.0.0.1');
    await once(server,'listening');
  }
  const text=async(name,args)=>{
    const response=await request('tools/call',{name,arguments:args});
    if(response.isError)throw Error(response.content[0].text);
    return JSON.parse(response.content[0].text);
  };
  async function importFile(id){
    const doc=await cdp('DOM.getDocument',{});
    const field=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#files'});
    await cdp('DOM.setFileInputFiles',{nodeId:field.nodeId,files:[path.join(path.dirname(sample),id+'.png')]});
    const selector='.outline-thumb[aria-label="大纲：'+id+'.png"]';
    await until(()=>evaluate('!!document.querySelector('+JSON.stringify(selector)+')'));
    await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
    await until(()=>evaluate("window.__TAURI__.core.invoke('scene_snapshot').then(s=>s.items.some(i=>i.name==="+JSON.stringify(id+'.png')+"))"));
  }
  try{
    await evaluate("window.__TAURI__.core.invoke('save_config',{section:'abilities',value:[]})");
    const connection=paid?JSON.parse(fs.readFileSync(path.join(root,'paid-connection.json'),'utf8')):'local';
    assert((await text('trial_models',{})).some(m=>m.connection===connection&&m.model===model));
    let reference=first.reference;
    const rounds=[];
    let card;
    if(real){
      const prompts=paid?['Render this texture in blue ink','Render this texture in red chalk']:['指令一','指令二'];
      if(paid){
        const existing=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
        const recovering=!!process.env.TEMPKIT_G5_RECOVER;
        assert.equal(existing.length,recovering?1:0,'Unexpected paid store state; reconcile existing tasks');
        fs.writeFileSync(path.join(root,recovering?'server-run-resumed.json':'server-run-started.json'),JSON.stringify({time:new Date().toISOString(),model,maximumCNY:chat?10:2,priorReservedCNY:process.env.TEMPKIT_G5_PRO?2.8:chat?0.5:0}),{flag:'wx'});
        let running=true;
        const selectB=(async()=>{
          while(running){
            const tasks=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
            if(tasks.some(t=>t.state==='succeeded'&&t.request.parameters.prompt===prompts[1])){await importFile('B');return;}
            await delay(500);
          }
        })();
        try{await Promise.all([real().finally(()=>{running=false;}),selectB]);}finally{running=false;}
      }else{await real();}
      const config=await evaluate("window.__TAURI__.core.invoke('load_config')");
      const tasks=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
      for(const [,prompt,quality] of [[1,prompts[0],'first'],[2,prompts[1],'second'],[3,prompts[1],'second']]){
        const task=tasks.find(t=>!rounds.includes(t.id)&&t.request.parameters.prompt===prompt&&t.request.parameters.size===sizeFor(quality)&&t.request.parameters.quality===((seedream||chat)?undefined:quality));
        assert(task);rounds.push(task.id);
      }
      assert.equal(config.abilities.length,1);
      card={present:true,receipt:config.codexCardReceipts[config.abilities[0].id]};
      assert.equal(card.receipt.sourceTask,rounds[0]);
    }else{
    for(const [index,letter,prompt,quality] of [[1,'A','指令一','first'],[2,'A','指令二','second'],[3,'B','指令二','second']]){
      if(letter==='B'){await importFile(letter);reference=(await text('board_selection',{})).reference;}
      const operation='round-'+index;
      const args={operation,reference,spec:{connection:'local',model,size:sizeFor(quality),quality:seedream?undefined:quality,response_format:'b64_json',prompt}};
      const accepted=await text('start_trial',args);
      const repeated=await text('start_trial',args);assert.equal(accepted.taskId,repeated.taskId);
      const mismatch=await request('tools/call',{name:'start_trial',arguments:{...args,spec:{...args.spec,prompt:prompt+'改'}}});
      assert(mismatch.isError);
      await until(async()=>{
        const status=await text('trial_status',{operation});
        if(status.failure)throw Error(JSON.stringify(status.failure));
        return status.state==='succeeded';
      });
      await until(async()=>{
        const reply=await request('tools/call',{name:'trial_result',arguments:{operation}});
        if(reply.isError)return false;
        const data=Buffer.from(reply.content.find(i=>i.type==='image').data,'base64');
        assert.deepEqual(data,sources[['B','C','A'][index-1]]);
        return true;
      });
      rounds.push(accepted.taskId);
    }
    const save={operation:'round-1',saveKey:'save-first',name:'第一轮纹理'};
    card=await text('save_trial',save);assert.equal(card.receipt.sourceTask,rounds[0]);
    assert.deepEqual(await text('save_trial',save),card);
    }
    const closed=once(child,'exit');child.stdin.end();await closed;
    await importFile('C');
    const cardId=card.receipt.cardId;
    const cfg=await evaluate("window.__TAURI__.core.invoke('load_config')");
    assert.equal(cfg.abilities.length,1);assert.equal(cfg.abilities[0].id,cardId);
    const scene=await evaluate("window.__TAURI__.core.invoke('scene_snapshot')");
    const source=scene.items.find(item=>item.name==='C.png');
    const target='.ability[data-preset="'+cardId+'"]',origin='.outline-thumb[data-image="'+source.id+'"]';
    async function point(selector){
      return evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    }
    const a=await point(origin),b=await point(target);
    const mouse=(type,p,buttons)=>cdp('Input.dispatchMouseEvent',{type,...p,button:type==='mouseMoved'?'none':'left',buttons,clickCount:1});
    await mouse('mousePressed',a,1);
    for(let i=1;i<=12;i++){await mouse('mouseMoved',{x:a.x+(b.x-a.x)*i/12,y:a.y+(b.y-a.y)*i/12},1);await delay(15);}
    await mouse('mouseReleased',b,0);
    if(paid){
      for(let i=0;i<240;i++){
        const tasks=await evaluate("window.__TAURI__.core.invoke('task_snapshot')");
        const fourth=tasks.find(t=>!rounds.includes(t.id));
        if(fourth){
          assert.equal(tasks.length,4);
          assert.equal(fourth.request.preset_id,cardId);
          assert.deepEqual(fourth.request.parameters,tasks.find(t=>t.id===rounds[0]).request.parameters);
          assert.equal(fourth.request.inputs[0].resource_id,source.resourceId);
          assert(!fourth.failure,'Fourth task requires reconciliation');
          if(fourth.state==='succeeded'){
            await until(()=>evaluate("window.__TAURI__.core.invoke('scene_snapshot').then(s=>s.items.filter(i=>i.result).length===4)"));
            fs.writeFileSync(path.join(root,'server-trials.json'),JSON.stringify({rounds,card,fourth:fourth.id},null,2));return;
          }
        }
        await delay(1000);
      }
      throw Error('Fourth task timed out; reconcile without resubmitting');
    }
    await until(()=>received.length===4);
    const expected=[['A','指令一','first'],['A','指令二','second'],['B','指令二','second'],['C','指令一','first']];
    assert.deepEqual(received,expected.map(([id,prompt,quality])=>({input:digest(sources[id]),prompt,model,size:sizeFor(quality),quality:seedream?null:quality})));
    await until(()=>evaluate("window.__TAURI__.core.invoke('scene_snapshot').then(s=>s.items.filter(i=>i.result).length===4)"));
    fs.writeFileSync(path.join(root,'trial-evidence.json'),JSON.stringify({rounds,card,received},null,2));
  }finally{
    if(!paid){
      fs.writeFileSync(path.join(root,'fixture-requests.json'),JSON.stringify(received,null,2));
      server.close();
    }
  }
};
