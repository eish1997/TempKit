'use strict';
// One diagnostic-only comparison in an isolated empty scene. The caller checks
// the listening browser belongs to the newly launched test process.
const assert = require('node:assert/strict');

async function main() {
  const port = Number(process.argv[2]);
  const action = process.argv[3];
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
  assert(['reduce', 'restore'].includes(action));
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const ink = pages.filter(page => {
    const url = new URL(page.url);
    return page.type === 'page' && url.hostname === 'qgtool.localhost' &&
      /^\/ink-[^/]+\/ink\.html$/.test(url.pathname);
  });
  assert(ink.length > 0, 'Expected at least one independent ink window');
  const windows = [];
  for (const page of ink) windows.push(await probeCanvas(page, port, action));
  console.log(JSON.stringify({ windows }));
}

async function probeCanvas(page, port, action) {
  const url = new URL(page.webSocketDebuggerUrl);
  assert(['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port);
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  try {
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Renderer inspection timed out')), 7000);
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error || message.result.exceptionDetails) reject(Error('Renderer comparison failed'));
        else resolve(message.result.result.value);
      };
    });
    const expression = `(async () => {
      const snapshot = await window.__TAURI__.core.invoke('ink_snapshot');
      if (!snapshot.session.active || snapshot.session.objects.length) throw Error('Expected active empty scene');
      const canvas = document.querySelector('#ink');
      const size = () => [canvas.width, canvas.height];
      const inputArea = () => [canvas.clientWidth, canvas.clientHeight];
      const before = size(), inputBefore = inputArea();
      if (${JSON.stringify(action)} === 'reduce') {
        canvas.width = 1;
        canvas.height = 1;
      } else {
        window.dispatchEvent(new Event('resize'));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return { before, after: size(), inputBefore, inputAfter: inputArea(), monitor: snapshot.screen.key, devicePixelRatio };
    })()`;
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    const result = await response;
    assert.deepEqual(result.inputBefore, result.inputAfter);
    const [full, small] = action === 'reduce' ? [result.before, result.after] : [result.after, result.before];
    assert(full[0] > 100 && full[1] > 100);
    assert.deepEqual(small, [1, 1]);
    return result;
  } finally {
    socket.close();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
