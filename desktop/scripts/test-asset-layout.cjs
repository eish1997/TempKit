'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
module.exports=async function({board,webview,until,root}){
 const invoke=(command,args)=>board.evaluate("window.__TAURI__.core.invoke("+JSON.stringify(command)+","+JSON.stringify(args||{})+")");
 const snapshot=async()=>(await invoke('tools_read')).online;
 const prior=await snapshot();
 assert.equal(prior.available,false);assert.equal(prior.progress.phase,'idle');
 await board.evaluate("if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click()");
 const toolbar=await board.evaluate("Array.from(document.querySelector('#panel header').children,e=>({id:e.id||e.localName,x:e.getBoundingClientRect().left,w:e.getBoundingClientRect().width}))");
 assert.deepEqual(toolbar.map(e=>e.id),['import','add-ability','library','span','theme','height','pin']);
 assert(toolbar[3].w>=8 && toolbar.every((e,i)=>!i||e.x>toolbar[i-1].x));
 const start=Date.now();
 await board.evaluate("document.querySelector('#library').click()");
 const manager=await webview('manager'),ev=manager.evaluate;
 const expectedCount=await ev("window.__TAURI__.core.invoke('asset_directory').then(rows=>rows.length)");
 assert(expectedCount>0);
 try{
  await until(()=>ev("document.querySelectorAll('.library-card').length==="+expectedCount),'offline local directory');
  const elapsed=Date.now()-start;
  if(['1','interactive'].includes(process.env.TEMPKIT_TEST_SYSTEM_IME)){
   await manager.click('#card-clay [aria-label=添加标签]');
   await until(()=>ev("document.activeElement?.classList.contains('tag-input')"),'tag editor focused');
   require('node:child_process').execFileSync('python',[path.join(__dirname,'test-asset-system-ime.py'),...process.argv.slice(2,6)],{stdio:'inherit',windowsHide:true});
   return;
  }
  const after=await snapshot();assert.deepEqual(after,prior);
  assert(!fs.existsSync(path.join(root,'tool-catalog.json')));
  const proof={elapsed,prior,after,window:await ev("({width:innerWidth,height:innerHeight,screenWidth:screen.width,screenHeight:screen.height})"),covers:[]};
  if(process.env.TEMPKIT_TEST_WEBVIEW_OFFLINE==='1'){
   await manager.send('Network.enable',{});
   await manager.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
   const check=async()=>ev("fetch('https://example.invalid/offline-control',{mode:'no-cors',cache:'no-store'}).then(()=>true,()=>false)");
   assert.equal(await ev('navigator.onLine'),false);
   assert.equal(await check(),false);
   const restartTime=Date.now();
   const originalDocument=await ev('performance.timeOrigin');
   await manager.send('Page.reload',{ignoreCache:true});
   await until(()=>ev("performance.timeOrigin!=="+originalDocument+" && document.readyState==='complete' && !navigator.onLine && document.querySelectorAll('.library-card').length==="+expectedCount),'local cards after offline reload');
   const reloadMs=Date.now()-restartTime;
   const query="document.querySelector('input[type=search]')";
   await ev("(()=>{const q="+query+";q.value=document.querySelector('#card-clay .asset-caption>span').textContent;q.dispatchEvent(new Event('input'))})()");
   await until(()=>ev("!!document.querySelector('#card-clay')&&document.querySelectorAll('.library-card').length<9"),'search local preset offline');
   await ev("(()=>{const q="+query+";q.value='';q.dispatchEvent(new Event('input'))})()");
   await until(()=>ev("document.querySelectorAll('.library-card').length==="+expectedCount),'restore all offline cards');
   assert.deepEqual(await snapshot(),prior);
   fs.writeFileSync(path.join(root,'webview-offline.json'),JSON.stringify({elapsed,reloadMs,navigatorOnline:await ev('navigator.onLine'),localCards:9,searched:'clay',hostDirectory:prior},null,2));
  }
  if(process.env.TEMPKIT_TEST_HOST_OFFLINE==='1'){
   await ev("void window.__TAURI__.core.invoke('tools_refresh_catalog').then(()=>window.catalogProbe={reachable:true},error=>window.catalogProbe={reachable:false,error:String(error)})");
   const deadline=Date.now()+90000;
   let probe;
   while(!probe && Date.now()<deadline){
    probe=await ev('window.catalogProbe||null');
    if(!probe)await new Promise(resolve=>setTimeout(resolve,250));
   }
   const online=await snapshot();
   const cards=await ev("document.querySelectorAll('.library-card').length");
   const cached=fs.existsSync(path.join(root,'tool-catalog.json'));
   fs.writeFileSync(path.join(root,'host-network-probe.json'),JSON.stringify({elapsed,prior,after,probe,online,cards,cached},null,2));
   assert.equal(probe?.reachable,false,'Host catalog must be unreachable');
   assert.match(probe.error,/连接工具库失败|无法连接官方工具库|工具下载中断|工具下载超时/);
   assert.equal(online.progress.phase,'error');
   assert.equal(cards,expectedCount);
   assert.equal(cached,false);
   const directory=await ev("window.__TAURI__.core.invoke('asset_directory')");
   const ink=directory.find(asset=>asset.kind==='tool'&&asset.id==='ink');
   assert.deepEqual(ink.tags,[]);
   assert.match(ink.description,/标注/);
   await manager.click('input[type=search]');
   await manager.send('Input.insertText',{text:'标注'});
   await until(()=>ev("document.querySelectorAll('.library-card').length===1 && !!document.querySelector('#tool-ink')"),'untagged ink found by purpose');
   await ev("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
   await ev("document.querySelector('#tool-ink .asset-caption').scrollIntoView({block:'end'})");
   await manager.screenshot('offline-tool-purpose');
   await ev("(()=>{const q=document.querySelector('input[type=search]');q.value='';q.dispatchEvent(new Event('input'))})()");
   await until(()=>ev("document.querySelectorAll('.library-card').length==="+expectedCount),'clear purpose query');
   await manager.click('#card-clay [aria-label=添加标签]');
   assert(await ev("document.activeElement.classList.contains('tag-input')"));
   await ev("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
   fs.writeFileSync(path.join(root,'offline-tool-purpose.json'),JSON.stringify({query:'标注',ink,matched:['tool-ink'],clearedCount:expectedCount,next:'opened clay tag editor'},null,2));
  }
  proof.edgePlacements=[];
  const position=await ev('[screenX,screenY]');
  for(const edge of ['left','right']){
   const workWidth=await board.evaluate('innerWidth');
   const rect={x:edge==='left'?0:workWidth-280,y:240,width:280,height:220};
   await invoke('board_view',{view:{open:true,passthrough:false,pinned:true,panel:rect,rects:[rect]}});
   const origin=await board.evaluate('screenX');
   const panel={left:origin+rect.x,right:origin+rect.x+rect.width};
   assert.deepEqual(await ev('[screenX,screenY]'),position);
   proof.edgePlacements.push({edge,panel,libraryX:await ev("screenX")});
  }
  await ev("document.querySelector('#card-clay').click()");
  await until(()=>ev("document.querySelector('.library-editor textarea') && document.querySelector('.library-editor').getBoundingClientRect().left>=document.querySelector('.asset-library').getBoundingClientRect().right-1"),'expanded editor');
  await until(()=>ev("document.querySelector('.preset-detail-fields')?.firstElementChild?.classList.contains('preset-preview')"),'preview first');
  const spacing=await ev("(()=>{const f=document.querySelector('.library-editor form').getBoundingClientRect(),p=document.querySelector('.library-editor .preset-preview').getBoundingClientRect(),d=document.querySelector('.library-editor').getBoundingClientRect(),g=document.querySelector('.library-grid').getBoundingClientRect();return {width:p.width,form:f.width,height:p.height,left:d.left-g.right,right:f.left-d.left}})()");
  assert(Math.abs(spacing.width-spacing.form)<2 && Math.abs(spacing.width/spacing.height-2)<0.02);
  assert(Math.abs(spacing.left-spacing.right)<=2 && spacing.left>=8,JSON.stringify(spacing));
  await manager.screenshot('library-preset-settings');
  const resize=(width,height)=>require('node:child_process').execFileSync('python',[path.join(__dirname,'test-asset-window-size.py'),process.argv[4],process.argv[5],String(width),String(height)],{windowsHide:true});
  resize(540,360);
  await until(()=>ev('innerWidth===540 && innerHeight===360'),'narrow details');
  const footerY=()=>ev("document.querySelector('.version-actions').getBoundingClientRect().bottom");
  const initialFooter=await footerY();
  assert(await ev("(()=>{const f=document.querySelector('.preset-detail-fields');f.scrollTop=f.scrollHeight;return f.scrollTop>0 && f.getBoundingClientRect().bottom<=document.querySelector('.version-actions').getBoundingClientRect().top})()"));
  assert.equal(await footerY(),initialFooter);
  assert(await ev("document.querySelector('.library-editor').getBoundingClientRect().bottom-document.querySelector('.version-actions').getBoundingClientRect().bottom<8"));
  await manager.screenshot('library-fixed-actions');
  resize(proof.window.width,proof.window.height);
  await until(()=>ev('innerWidth==='+proof.window.width),'restore detail width');

  assert(await ev("getComputedStyle(document.querySelector('.library-card.selected'),'::before').borderTopWidth==='2px'"));
  const model='.library-editor .version-model';
  await until(()=>ev("!!document.querySelector('.version-model option')"),'model choices');
  // Visual fixture only; the isolated profile has no configured gateway.
  await ev("(()=>{const m=document.querySelector('.version-model');if(m.length===1)for(const label of ['gemini-2.5-flash-image','gemini-3-pro-image','seedream-4-0'])m.add(new Option(label));})()");
  for(const theme of ['dark','light']){
   await invoke('save_config',{section:'theme',value:theme});
   await until(()=>ev("document.documentElement.dataset.theme==="+JSON.stringify(theme)),'menu theme');
   await manager.click(model);
   await until(()=>ev("document.querySelector('.version-model').matches(':open')"),'model menu expanded');
   assert(await ev("getComputedStyle(document.querySelector('.version-model'),'::picker(select)').appearance==='base-select'"));
   await manager.screenshot('model-menu-'+theme);
   for(const type of ['keyDown','keyUp'])await manager.send('Input.dispatchKeyEvent',{type,key:'Escape',windowsVirtualKeyCode:27});
   await until(()=>ev("!document.querySelector('.version-model').matches(':open')"),'model menu closed');
  }
  await ev("document.querySelector('#card-clay').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:120,clientY:130}))");
  assert.deepEqual(await ev("Array.from(document.querySelectorAll('.asset-menu button'),b=>b.textContent)"),['移出主面板','删除预设']);
  await manager.click('.asset-menu button:last-child');
  await until(()=>ev("!!document.querySelector('.draft-question')"),'delete confirmation');
  await manager.click('.draft-question button');
  await manager.click('.editor-close');
  await until(()=>ev("!document.querySelector('.library-editor')"),'browse dimensions restored');
  const nodes=async()=>(await invoke('scene_snapshot')).presetNodes||[];
  const before=(await nodes()).length; await ev("window.dragTrace=[];for(const t of ['pointerdown','pointermove','pointerup','lostpointercapture'])document.addEventListener(t,e=>dragTrace.push([t,e.clientX,e.target.tagName,e.target.closest('.library-card')?.id]),true)");
  const point=await manager.point('#card-clay img');
  const mouse=(type,x,y,buttons)=>manager.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',buttons,clickCount:type==='mouseMoved'?0:1});
  await mouse('mousePressed',point.x,point.y,1);
  await mouse('mouseMoved',point.x+12,point.y,1);
  await mouse('mouseReleased',point.x+12,point.y,0);
  assert.equal((await nodes()).length,before);
  await mouse('mousePressed',point.x,point.y,1);
  await mouse('mouseMoved',point.x+12,point.y,1);
  assert(await ev("!!document.querySelector('.library-drag-preview')"),'card lifted');
  const outside=await ev('innerWidth+16');
  // CDP discards mouse dispatch outside its target viewport. Deliver the captured boundary event to the same card.
  await ev("document.querySelector('#card-clay').dispatchEvent(new PointerEvent('pointermove',{pointerId:1,clientX:innerWidth+16,clientY:120,buttons:1,bubbles:true}))");
  try{await until(async()=>(await nodes()).length===before+1,'node placed upon crossing window edge');}catch(error){console.log(await ev("[dragTrace,document.querySelector('#error').textContent]"),await board.evaluate("document.querySelector('#notice').textContent"));throw error;}
  await mouse('mouseMoved',outside+8,point.y,1);
  await mouse('mouseReleased',outside+8,point.y,0);
  assert.equal((await nodes()).length,before+1);
  for(const [id,w,h] of [['portrait',100,400],['wide',1600,90],['square',150,150],['broken',0,0]]){
   const cover=w?await ev("(()=>{const c=document.createElement('canvas');c.width="+w+";c.height="+h+";const g=c.getContext('2d');g.fillStyle='#f5f7eb';g.fillRect(0,0,c.width,c.height);g.fillStyle='#87ada0';g.fillRect(0,0,c.width/3,c.height);return c.toDataURL();})()"):'data:image/png;base64,AQ==';
   await invoke('add_ability',{ability:{id,name:id,prompt:'几何验收',cover}});
  }
  await until(()=>ev("!!document.querySelector('#card-broken')"),'loaded fixtures');
  const cfg=await invoke('load_config');
  cfg.abilities.find(a=>a.id==='portrait').name='portrait 已改名';
  await invoke('save_config',{section:'abilities',value:cfg.abilities});
  await until(()=>ev("document.querySelector('#card-portrait .asset-caption>span').textContent==='portrait 已改名'"),'cross-window rename');
  await manager.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.25});
  await until(()=>ev("visualViewport.scale>1.2"),'zoom applied');
  assert(await ev("!!document.querySelector('#card-portrait button')"));
  await manager.screenshot('zoom125');
  await manager.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
  assert.deepEqual(await ev('[innerWidth,innerHeight]'),[proof.window.width,proof.window.height]);
  for(const width of [proof.window.width,540]){
   if(width===540){
    require('node:child_process').execFileSync('python',[path.join(__dirname,'test-asset-window-size.py'),process.argv[4],process.argv[5],'540','400'],{windowsHide:true});
    await until(()=>ev('innerWidth===540 && innerHeight===400'),'native narrow window');
   }
   for(const name of ['portrait','wide','square','broken']){
    await ev("(()=>{const q=document.querySelector('input[type=search]');q.value="+JSON.stringify(name)+";q.dispatchEvent(new Event('input'));})()");
    await until(()=>ev("document.querySelector('.library-card img').complete&&document.querySelector('.library-card').style.width!==''"),'cover measured');
    await ev("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    const result=await ev("(()=>{const card=document.querySelector('.library-card'),grid=card.parentNode.getBoundingClientRect(),r=card.getBoundingClientRect(),img=card.querySelector('img');const inside=el=>{const b=el.getBoundingClientRect();return b.top>=r.top&&b.bottom<=r.bottom&&b.left>=r.left&&b.right<=r.right};return {left:r.left-grid.left,right:grid.right-r.right,w:r.width,h:r.height,natural:[img.naturalWidth,img.naturalHeight],captionFits:inside(card.querySelector('.asset-caption')),pinFits:inside(card.querySelector('button'))}})()");
    assert(Math.abs(result.left)<=1&&Math.abs(result.right)<=1);
    if(name!=='broken'){
     const ratio=Math.max(0.5,Math.min(2.5,result.natural[0]/result.natural[1]));
     assert(Math.abs(result.h-result.w/ratio)<=1);
    }
    assert(result.captionFits&&result.pinFits,JSON.stringify({width,name,result}));
    proof.covers.push({width,name,...result});
    await ev("document.querySelector('.asset-caption').scrollIntoView({block:'center'})");
    await manager.screenshot('cover-'+width+'-'+name);
   }
   if(width===540){
    const query=()=>ev("(()=>{const q=document.querySelector('input[type=search]');q.value='square';q.dispatchEvent(new Event('input'))})()");
    await query();
    for(const value of ['中文边缘'.repeat(20),'素材','亮色背景','长标签换行测试']){
     await ev("window.__TAURI__.core.invoke('asset_edit_tag',"+JSON.stringify({kind:'preset',id:'square',previous:null,value})+")");
    }
    await until(()=>ev("document.querySelectorAll('#card-square .asset-tags button').length===5"),'wrapped labels');
    await ev("document.querySelector('#card-square [aria-label=添加标签]').click();document.activeElement.scrollIntoView({block:'end'})");
    for(const theme of ['dark','light']){
     await invoke('save_config',{section:'theme',value:theme});
     await until(()=>ev("document.documentElement.dataset.theme==="+JSON.stringify(theme)),'narrow theme');
     const focus=await ev("(()=>{const el=document.activeElement,r=el.getBoundingClientRect(),s=getComputedStyle(el);return {editor:el.className,offset:s.outlineOffset,outline:s.outlineWidth,corners:[[r.left+2,r.top+2],[r.right-2,r.top+2],[r.left+2,r.bottom-2],[r.right-2,r.bottom-2]].map(([x,y])=>document.elementFromPoint(x,y)===el)};})()");
     assert.equal(focus.editor,'tag-input');assert(focus.corners.every(Boolean));assert.equal(focus.offset,'-2px');
     await manager.screenshot('narrow-focus-'+theme);
    }
   }
  }
  fs.writeFileSync(path.join(root,'asset-layout.json'),JSON.stringify(proof,null,2));
 }finally{manager.close();}
};
