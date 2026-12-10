'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startHostProxy } = require('./hostproxy');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// CONNECT host through the proxy: the status, and the socket when it was let through
function connect(proxyPort, target) {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    s.once('data', (d) => resolve({ status: Number(String(d).split(' ')[1]), socket: s }));
    s.on('error', reject);
  });
}

test('startHostProxy: a *.name host lets the names under it through on its port, and nothing else', async (t) => {
  const refused = [];
  const proxy = await startHostProxy([{ host: '*.registry.example', port: 443 }], { log: (l) => refused.push(l) });
  t.after(() => proxy.close());
  for (const target of ['registry.example:443', 'evilregistry.example:443', 'npm.registry.example:80', 'npm.registry.example.evil.example:443']) {
    const no = await connect(proxy.port, target);
    assert.equal(no.status, 403, target);
    no.socket.destroy();
  }
  assert.equal(refused.length, 4);
  assert.ok(refused.every((l) => l.endsWith('not an allowed host')), refused.join('\n'));
});

test('startHostProxy: only the allowed host:port pairs, as a tunnel or forwarded; anything else refused before any lookup', async (t) => {
  const echo = net.createServer((s) => s.pipe(s));
  const echoPort = await listen(echo);
  const web = http.createServer((req, res) => res.end(`hello ${req.url}`));
  const webPort = await listen(web);
  const refused = [];
  const proxy = await startHostProxy([{ host: '127.0.0.1', port: echoPort }, { host: '127.0.0.1', port: webPort }], { log: (l) => refused.push(l) });
  t.after(async () => {
    await proxy.close();
    echo.close();
    web.close();
  });
  const ok = await connect(proxy.port, `127.0.0.1:${echoPort}`);
  assert.equal(ok.status, 200);
  const back = new Promise((resolve) => ok.socket.once('data', (d) => resolve(String(d))));
  ok.socket.write('ping');
  assert.equal(await back, 'ping');
  ok.socket.destroy();
  for (const target of [`127.0.0.1:${proxy.port}`, 'evil.example.com:443', `localhost:${echoPort}`]) {
    const no = await connect(proxy.port, target);
    assert.equal(no.status, 403, target);
    no.socket.destroy();
  }
  const get = (url) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: proxy.port, path: url }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }));
  assert.deepEqual(await get(`http://127.0.0.1:${webPort}/v1/models`), { status: 200, body: 'hello /v1/models' });
  assert.equal((await get('http://evil.example.com/x')).status, 403);
  assert.equal(refused.length, 4);
  assert.ok(refused.every((l) => l.startsWith('refused')));
});
