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
    const color=row.querySelector('button'),width=row.querySelector('input');
    assert.equal(color.getAttribute('aria-pressed'),'true');assert.equal(width.value,'6');
    assert.equal(row.querySelector('b'),null);
    color.click();bar.key('0');width.value='32';width.dispatchEvent(new w.Event('input'));assert.equal(actions.length,2);width.dispatchEvent(new w.Event('change'));assert.equal(actions[2].value,32);assert.equal(actions[2].field,'width');
    width.dispatchEvent(new w.MouseEvent('pointerdown',{button:0}));width.value='15';width.dispatchEvent(new w.Event('input'));bar.select({color:'#123456',width:8});assert.equal(width.value,'15');width.dispatchEvent(new w.Event('pointercancel'));assert.equal(width.value,'8');
    bar.select({color:'#123456',width:9});assert.equal(width.value,'9');assert.equal(width.getAttribute('aria-valuetext'),'9 像素');
    events.abort();color.click();bar.key('0');assert.equal(actions.length,3);assert.equal(row.childElementCount,0);
  } finally {dom.window.close();}
});
