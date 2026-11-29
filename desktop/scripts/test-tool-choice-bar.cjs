const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('../node_modules/jsdom');

test('declared palette accepts inert choices, dispatches by digit and releases all buttons',()=>{
  const dom=new JSDOM('<div id="row"></div>',{runScripts:'outside-only'});
  try {
    const w=dom.window, row=w.document.querySelector('#row'), actions=[], events=new w.AbortController();
    w.eval(fs.readFileSync(require.resolve('../ui/tool-choice-bar.js'),'utf8'));
    const options=[{field:'color',value:'#123456',key:'0',label:'<b>色</b>'},{field:'width',value:3,label:'中'}];
    const bar=w.quickgenChoiceBar(row,options,entry=>actions.push(entry),events.signal);
    bar.select({color:'#123456',width:6});
    const [color,width]=row.querySelectorAll('button');
    assert.equal(color.getAttribute('aria-pressed'),'true');assert.equal(width.getAttribute('aria-pressed'),'false');
    assert.equal(row.querySelector('b'),null);
    color.click();bar.key('0');width.click();assert.deepEqual(actions,[options[0],options[0],options[1]]);
    events.abort();color.click();bar.key('0');assert.equal(actions.length,3);assert.equal(row.childElementCount,0);
  } finally {dom.window.close();}
});
