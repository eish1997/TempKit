const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('../node_modules/jsdom');

async function fixture({loseReply, loseRead}) {
  const dom = new JSDOM('<main></main>', {runScripts: 'outside-only'});
  const w = dom.window;
  w.eval(fs.readFileSync(require.resolve('../ui/icons.js'),'utf8'));
  w.eval(fs.readFileSync(require.resolve('../ui/tool-settings.js'), 'utf8'));
  const tools = {ink: {entryVisible: true, installedVersion: null, enabled: false, revision: 0}};
  let reads = 0;
  let installs = 0;
  const errors = [];
  const ctx = {root: w.document.querySelector('main'), active: () => true, fail: e => errors.push(String(e)),
    async invoke(command, args) {
      if (command === 'tools_read') {
        if (++reads > 1 && loseRead) throw Error('read unavailable');
        return {tools: structuredClone(tools), catalog: {ink: {panel: {label: '画笔'}}}};
      }
      if (command === 'tools_inspect_package') return {id: 'ink', version: '1.0.1'};
      assert.equal(command, 'tools_install_package');
      assert.equal(args.expectedRevision, 0);
      installs++;
      tools.ink.installedVersion = '1.0.1';
      tools.ink.revision++;
      if (loseReply) throw Error('reply unavailable');
      return tools.ink;
    }};
  await w.quickgenToolSettings.page('ink').mount(ctx);
  const input = ctx.root.querySelector('input');
  Object.defineProperty(input, 'files', {value: [{size: 1, arrayBuffer: async () => Uint8Array.of(1).buffer}]});
  await input.onchange();
  return {dom, root: ctx.root, installs, errors};
}

test('lost install reply reads the committed record without resending', async () => {
  const {dom, root, installs} = await fixture({loseReply: true});
  try {
    assert.equal(installs, 1);
    assert.match(root.querySelector('[data-tool=ink]').textContent, /1\.0\.1 · 已停用/);
    assert.match(root.querySelector('#tool-operation-status').textContent, /已核对安装状态/);
  } finally { dom.window.close(); }
});

test('unknown install result with unreadable registry blocks another install on this page', async () => {
  const {dom, root, installs, errors} = await fixture({loseReply: true, loseRead: true});
  try {
    assert.equal(installs, 1);
    assert.equal(root.querySelector('#tool-install').disabled, true);
    assert.match(errors.at(-1), /工具状态未确认/);
  } finally { dom.window.close(); }
});
