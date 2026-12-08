'use strict';

const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { relayPorts, startRelays } = require('./relay');

const listen = (server, port, host) => new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));

test('relayPorts keeps valid ports only, once each', () => {
  assert.deepStrictEqual(relayPorts('8080, 11434,8080'), [8080, 11434]);
  assert.deepStrictEqual(relayPorts('0,70000,x,-1,1.5'), []);
  assert.deepStrictEqual(relayPorts(undefined), []);
});

test('startRelays starts nothing when unset', () => {
  assert.deepStrictEqual(startRelays(''), []);
});

// The "host" is an echo server on the same port at 127.0.0.2 (macOS has no 127.0.0.2 without an alias)
test('a relay passes bytes both ways to the same port on the host', { skip: process.platform === 'darwin' }, async () => {
  const upstream = net.createServer((s) => s.pipe(s));
  await listen(upstream, 0, '127.0.0.2');
  const { port } = upstream.address();
  const [relay] = startRelays(String(port), '127.0.0.2');
  await new Promise((resolve) => relay.once('listening', resolve));
  const reply = await new Promise((resolve, reject) => {
    let got = '';
    const c = net.connect(port, '127.0.0.1', () => c.write('ping'));
    c.on('data', (d) => {
      got += d;
      c.end();
    });
    c.on('close', () => resolve(got));
    c.on('error', reject);
  });
  relay.close();
  upstream.close();
  assert.strictEqual(reply, 'ping');
});
