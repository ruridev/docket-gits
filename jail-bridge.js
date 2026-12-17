'use strict';

// The ports of jail.js's Linux sandbox. That sandbox has a network namespace of its own: its 127.0.0.1 is not the
// host's, and nothing else is reachable. This script carries the ports it may reach across, over Unix sockets in a
// folder both sides see:
//   node jail-bridge.js outside <spec> <cmd> [args...]   (jail.wrap's command, outside the sandbox)
//     listens on <dir>/<port>.sock for each allowed port and connects each connection to the host's 127.0.0.1:<port>,
//     then runs bwrap with this script inside it, and ends as bwrap ends
//   node jail-bridge.js inside <bridge> <cmd> [args...]  (the sandbox's first process)
//     listens on the sandbox's 127.0.0.1:<port> and connects each connection to <dir>/<port>.sock; for each inward
//     { port, socket } it listens on socket and connects to the sandbox's 127.0.0.1:<port>. Then runs cmd and ends
//     with its exit code (or signal)

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Pipe two sockets both ways; when either side ends, close both
function splice(a, b) {
  const done = () => { a.destroy(); b.destroy(); };
  for (const s of [a, b]) for (const ev of ['end', 'close', 'error']) s.on(ev, done);
  a.pipe(b);
  b.pipe(a);
}

// A server at listenAt (a port on 127.0.0.1, or a socket path) whose connections go to connectTo (the same kinds)
function forward(listenAt, connectTo) {
  const server = net.createServer((sock) => splice(sock, net.connect(connectTo)));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenAt, () => resolve(server));
  });
}

// Runs cmd with stdio passed through, forwards the usual stop signals to it, and ends as it ends
function runAndEnd(cmd, args, cleanup = () => {}) {
  const child = spawn(cmd, args, { stdio: 'inherit' });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  child.on('error', (e) => {
    process.stderr.write(`${cmd}: ${e.message}\n`);
    cleanup();
    process.exit(127);
  });
  child.on('exit', (code, signal) => {
    cleanup();
    process.exit(code ?? 128 + (os.constants.signals[signal] || 0));
  });
}

async function outside([specJson, cmd, ...args]) {
  const spec = JSON.parse(specJson);
  // A folder only this user can enter (Unix sockets are reachable by whoever can reach the path)
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dk-jail-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    for (const port of spec.ports) await forward(path.join(dir, `${port}.sock`), { host: '127.0.0.1', port });
  } catch (e) {
    cleanup();
    throw e;
  }
  const jail = require('./jail');
  const fence = jail.bwrapArgs({ ...spec.fence, binds: [dir] });
  const bridge = JSON.stringify({ dir, ports: spec.ports, inward: spec.inward });
  runAndEnd(spec.bwrap, [...fence, '--', process.execPath, __filename, 'inside', bridge, cmd, ...args], cleanup);
}

async function inside([bridgeJson, cmd, ...args]) {
  const { dir, ports, inward } = JSON.parse(bridgeJson);
  for (const port of ports) await forward({ host: '127.0.0.1', port }, path.join(dir, `${port}.sock`));
  for (const { port, socket } of inward) {
    fs.rmSync(socket, { force: true });
    await forward(socket, { host: '127.0.0.1', port: Number(port) });
  }
  runAndEnd(cmd, args);
}

const [mode, ...rest] = process.argv.slice(2);
({ outside, inside })[mode](rest).catch((e) => {
  process.stderr.write(`jail-bridge ${mode}: ${e.message}\n`);
  process.exit(126);
});
