function renderPresetParameters(binding,ability,row){
 const sizes=binding?.policy?.sizes||[],size=ability.imageParameters?.size||null;
 // A WxH option controls both axes. Only a selected resolution can transmit a ratio.
 const dims=value=>{const m=/^(\d+)x(\d+)$/.exec(value||'');return m&&+m[1]>0&&+m[2]>0?[+m[1],+m[2]]:null;};
 const tier=d=>Math.max(...d);
 const gcd=(a,b)=>b?gcd(b,a%b):a;
 const ratio=d=>d.map(n=>n/gcd(...d)).join(':');
 const wh=dims(size),family=wh?sizes.map(dims).filter(d=>d&&tier(d)===tier(wh)):[];
 const ratios=[...new Set(family.map(ratio))];
 const commonRatios=['1:1','16:9','9:16','4:3','3:4','3:2','2:3','21:9'];
 const adjustable=ratios.length>1;
 const aspectChoices=[adjustable?['跟随原图','follow']:['模型自动',null],
  ...[...new Set([...commonRatios,...ratios])].map(r=>[r,r,!adjustable||!ratios.includes(r)])];
 row('目标比例',aspectChoices,adjustable?(ability.panelAspect??ratio(wh)):null,adjustable?'aspect':null);
 const tierLabel=s=>({'1024x1024':'1K','2048x2048':'2K','4096x4096':'4K'})[s]||s.toUpperCase();
 const choices=[['模型默认',null]];
 for(const label of ['1K','2K','4K']){
  const match=sizes.find(s=>tierLabel(s)===label);
  choices.push([label,match||label,!match]);
 }
 for(const s of sizes){if(!choices.some(choice=>!choice[2]&&choice[1]===s))choices.push([s,s]);}
 row('尺寸',choices,size,sizes.length?'size':null);
 row('数量',[1,2,4,8,16].map(n=>[n+"×",n]),ability.outputCount||1,'outputCount');
}
