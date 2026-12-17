'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const jail = require('./jail');

test('profile: a run reaches its docket-act socket file and no other Unix socket', () => {
  const p = jail.profile({ sockets: [path.join(os.tmpdir(), 'act-1.sock')] });
  assert.match(p, /\(allow network-outbound \(remote unix-socket \(path-literal "[^"]*act-1\.sock"\)\)\)/);
  assert.match(p, /\(deny network-outbound\)/);
  assert.doesNotMatch(jail.profile({}), /unix-socket/);
});

test('profile: real paths, quoted; ~ is the home folder; only the listed ports', () => {
  const p = jail.profile({ denyRead: ['~/.ssh', '/tmp/a "b"\\c'], allowWrite: ['/tmp/w'], ports: [8080], home: '/Users/u' });
  assert.match(p, /\(deny file-read\* \(subpath "\/Users\/u\/\.ssh"\)/);
  assert.match(p, /\(subpath "[^"]*\/a \\"b\\"\\\\c"\)/);
  assert.match(p, /\(allow file-write\* \(subpath "\/dev"\) \(subpath "[^"]*\/tmp\/w"\)\)/);
  assert.match(p, /\(allow network-outbound \(remote ip "localhost:8080"\)\)/);
  assert.doesNotMatch(jail.profile({}), /allow network-outbound/);
  assert.match(jail.profile({ ports: '*' }), /\(remote ip "localhost:\*"\)/);
});

test('localPorts: any loopback port on macOS; on Linux the ports listening on loopback or every address', () => {
  assert.equal(jail.localPorts({ platform: 'darwin' }), '*');
  const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
  const files = {
    '/proc/net/tcp': `${head}   0: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 1\n   1: 00000000:0CEA 00000000:0000 0A 0 0 0 0 0 2\n   2: 0101A8C0:1F90 00000000:0000 0A 0 0 0 0 0 3\n   3: 0100007F:9C40 0100007F:1538 01 0 0 0 0 0 4\n`,
    '/proc/net/tcp6': `${head}   0: 00000000000000000000000001000000:18EB 00000000000000000000000000000000:0000 0A 0 0 0 0 0 5\n   1: 0000000000000000FFFF00000100007F:2382 00000000000000000000000000000000:0000 0A 0 0 0 0 0 6\n`,
  };
  // 5432 on 127.0.0.1, 3306 on every address, 6379 on ::1, 9090 on ::ffff:127.0.0.1; not 8080 on 192.168.1.1, not a connection
  assert.deepEqual(jail.localPorts({ platform: 'linux', read: (f) => files[f] }), [3306, 5432, 6379, 9090]);
  assert.deepEqual(jail.localPorts({ platform: 'linux', read: () => { throw new Error('no /proc'); } }), []);
});

test('mergePorts: ports put together once; any port if one list is any', () => {
  assert.deepEqual(jail.mergePorts([8080], [5432, 8080], []), [8080, 5432]);
  assert.equal(jail.mergePorts([8080], '*'), '*');
});

test('the sandbox: nothing it runs can start outside it (apps, documents, Apple events, launchd)', { skip: (process.platform !== 'darwin' || !jail.available()) && 'macOS only' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (cmd, args) => {
    const [c, a] = jail.wrap(cmd, args, { allowWrite: [dir] });
    return spawnSync(c, a, { encoding: 'utf8', timeout: 20000 });
  };
  const running = () => spawnSync('pgrep', ['-x', 'Calculator']).status === 0;
  const before = running();
  assert.notEqual(run('/usr/bin/open', ['-g', '-j', '-a', 'Calculator']).status, 0);
  if (!before) {
    const escaped = running();
    if (escaped) execFileSync('osascript', ['-e', 'quit app "Calculator"']);
    assert.equal(escaped, false, 'open started an app outside the sandbox');
  }
  assert.notEqual(run('/usr/bin/osascript', ['-e', 'tell application "Finder" to get name of startup disk']).status, 0);
  const plist = path.join(dir, 'x.plist');
  fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>dev.docket.jail-test</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array></dict></plist>`);
  const boot = run('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, plist]);
  spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/dev.docket.jail-test`]);
  assert.notEqual(boot.status, 0);

  // Preferences go through cfprefsd (a Terminal profile's CommandString would run unsandboxed), signals to others
  assert.notEqual(run('/usr/bin/defaults', ['write', 'dev.docket.jail-test', 'k', 'v']).status, 0);
  assert.notEqual(spawnSync('defaults', ['read', 'dev.docket.jail-test', 'k']).status, 0, 'the preference was written');
  const sleeper = require('node:child_process').spawn('sleep', ['30']);
  t.after(() => sleeper.kill());
  assert.notEqual(run('/bin/kill', ['-TERM', String(sleeper.pid)]).status, 0);
  assert.equal(sleeper.exitCode, null);
  // The pasteboard (a copied password; a command planted for pasting)
  assert.notEqual(run('/usr/bin/pbpaste', []).status, 0);
  // ... while its own processes it can still stop
  assert.equal(run('/bin/sh', ['-c', 'sleep 20 & kill $!']).status, 0);
});

const linuxOnly = { skip: (process.platform !== 'linux' || !jail.available()) && 'Linux with bubblewrap only' };

test('bwrapArgs: writable paths, read-only exceptions in them, then unreadable paths over both; missing ones left out', { skip: process.platform === 'win32' && 'POSIX paths' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = path.join(dir, 'w');
  fs.mkdirSync(path.join(w, 'secret'), { recursive: true });
  fs.writeFileSync(path.join(w, 'key'), 'k');
  fs.writeFileSync(path.join(w, 'ro'), 'r');
  const made = path.join(dir, 'later', 'w2');
  const a = jail.bwrapArgs({ allowWrite: [w, made], denyWrite: [path.join(w, 'ro'), path.join(dir, 'nope')], denyRead: [path.join(w, 'secret'), path.join(w, 'key'), path.join(dir, 'gone')] });
  const s = a.join(' ');
  assert.ok(s.startsWith('--unshare-all --die-with-parent --new-session --ro-bind / / --dev /dev --proc /proc'));
  assert.ok(fs.existsSync(made), 'a missing writable folder is made');
  const at = (x) => a.indexOf(x);
  assert.ok(at(`--bind`) < at(path.join(w, 'ro')) && s.includes(`--ro-bind ${path.join(w, 'ro')} ${path.join(w, 'ro')}`));
  assert.ok(s.includes(`--tmpfs ${path.join(w, 'secret')} --remount-ro ${path.join(w, 'secret')}`));
  assert.ok(s.includes(`--ro-bind /dev/null ${path.join(w, 'key')}`));
  assert.ok(a.lastIndexOf(path.join(w, 'ro')) < at(path.join(w, 'secret')), 'unreadable paths come last');
  assert.ok(!s.includes('nope') && !s.includes('gone'));
});

test('bwrapArgs: an unreadable path inside an unreadable folder is left out: the folder hides it, and nothing can be made in it', { skip: process.platform === 'win32' && 'POSIX paths' }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runs = path.join(dir, 'runs');
  const records = path.join(runs, 'app');
  fs.mkdirSync(records, { recursive: true });
  // The folder after the path in it, and before it: either way only the folder is hidden
  for (const denyRead of [[runs, records], [records, runs]]) {
    const s = jail.bwrapArgs({ denyRead }).join(' ');
    assert.ok(s.includes(`--tmpfs ${runs} --remount-ro ${runs}`), s);
    assert.ok(!s.includes(records), s);
  }
});

test('the Linux sandbox starts when an unreadable folder holds another unreadable path', linuxOnly, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runs = path.join(dir, 'runs');
  fs.mkdirSync(path.join(runs, 'app'), { recursive: true });
  const [cmd, args] = jail.wrap('/bin/sh', ['-c', `ls -A ${runs} | wc -l`], { denyRead: [runs, path.join(runs, 'app')], allowWrite: [] });
  const r = require('node:child_process').spawnSync(cmd, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '0');
});

test('the Linux sandbox: no reading denied paths, writing only where allowed, the network only through the listed ports', linuxOnly, async (t) => {
  const http = require('node:http');
  const net = require('node:net');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = path.join(dir, 'w');
  const secret = path.join(dir, 'secret');
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'token'), 'TOKEN');
  fs.writeFileSync(path.join(dir, 'key'), 'KEY');
  const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const allowed = http.createServer((q, s) => s.end('allowed'));
  const other = http.createServer((q, s) => s.end('other'));
  const [okPort, otherPort] = [await listen(allowed), await listen(other)];
  t.after(() => { allowed.close(); other.close(); });
  const probe = `
const fs = require('fs'), http = require('http'), net = require('net');
const r = {};
const tryIt = (k, f) => { try { f(); r[k] = 'ok'; } catch (e) { r[k] = e.code; } };
tryIt('readDir', () => fs.readFileSync(${JSON.stringify(path.join(secret, 'token'))}));
r.dirEntries = fs.readdirSync(${JSON.stringify(secret)}).length;
tryIt('readFile', () => fs.readFileSync(${JSON.stringify(path.join(dir, 'key'))}));
tryIt('writeOutside', () => fs.writeFileSync(${JSON.stringify(path.join(dir, 'outside.txt'))}, 'x'));
tryIt('writeDenied', () => fs.writeFileSync(${JSON.stringify(path.join(secret, 'planted'))}, 'x'));
tryIt('writeAllowed', () => fs.writeFileSync(${JSON.stringify(path.join(w, 'inside.txt'))}, 'x'));
const get = (port) => new Promise((res) => http.get({ host: '127.0.0.1', port, timeout: 3000 }, (x) => { let b = ''; x.on('data', (d) => b += d); x.on('end', () => res(b)); }).on('error', (e) => res(e.code)));
const tcp = (host, port) => new Promise((res) => { const c = net.connect({ host, port, timeout: 3000 }, () => { c.destroy(); res('ok'); }); c.on('error', (e) => res(e.code)); c.on('timeout', () => { c.destroy(); res('timeout'); }); });
(async () => {
  r.allowed = await get(${okPort});
  r.other = await get(${otherPort});
  r.internet = await tcp('1.1.1.1', 443);
  r.dns = await new Promise((res) => require('dns').lookup('example.com', (e) => res(e ? 'failed' : 'resolved')));
  console.log(JSON.stringify(r));
})();`;
  const [cmd, args] = jail.wrap(process.execPath, ['-e', probe], { denyRead: [secret, path.join(dir, 'key')], allowWrite: [w], ports: [okPort] });
  // Not spawnSync: the servers above are in this process and must answer while it runs
  const out = await new Promise((resolve) => {
    const child = require('node:child_process').spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout.trim().split('\n').pop());
  assert.deepEqual(r, { readDir: 'ENOENT', dirEntries: 0, readFile: 'EACCES', writeOutside: 'EROFS', writeDenied: 'EROFS', writeAllowed: 'ok',
    allowed: 'allowed', other: 'ECONNREFUSED', internet: 'ENETUNREACH', dns: 'failed' });
  assert.equal(fs.existsSync(path.join(dir, 'outside.txt')), false);
  assert.equal(fs.readFileSync(path.join(w, 'inside.txt'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(secret, 'token'), 'utf8'), 'TOKEN');
  // The bridge folder is gone once the command ends
  const tmp = fs.realpathSync(os.tmpdir());
  assert.equal(fs.readdirSync(tmp).some((f) => f.startsWith('dk-jail-') && fs.existsSync(path.join(tmp, f, `${okPort}.sock`))), false);
});

test('the Linux sandbox: other processes are out of sight and out of reach; its own exit code and processes', linuxOnly, async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (sh) => {
    const [c, a] = jail.wrap('/bin/sh', ['-c', sh], { allowWrite: [dir] });
    return spawnSync(c, a, { encoding: 'utf8', timeout: 20000 });
  };
  const sleeper = require('node:child_process').spawn('sleep', ['30']);
  t.after(() => sleeper.kill());
  const k = run(`kill -TERM ${sleeper.pid} 2>/dev/null; echo $?; test -e /proc/${sleeper.pid} && echo seen || echo unseen`);
  assert.equal(k.stdout.trim().split('\n').pop(), 'unseen');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sleeper.exitCode, null);
  assert.equal(sleeper.signalCode, null);
  // ... while its own processes it can still stop
  assert.equal(run('sleep 20 & kill $!').status, 0);
  assert.equal(run('exit 7').status, 7);
  // Nothing it starts outlives it
  run(`(sleep 2; touch ${dir}/late) & echo started`);
  await new Promise((r) => setTimeout(r, 2600));
  assert.equal(fs.existsSync(path.join(dir, 'late')), false);
});

test('the Linux sandbox: a server inside is reached through the inward Unix socket only', linuxOnly, async (t) => {
  const http = require('node:http');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-jail-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const socket = path.join(dir, 'in.sock');
  const server = `require('http').createServer((q, s) => s.end('inside ' + q.url)).listen(9323, '127.0.0.1', () => console.log('up')); process.stdin.on('end', () => process.exit(0)); process.stdin.resume();`;
  const [c, a] = jail.wrap(process.execPath, ['-e', server], { allowWrite: [dir], inward: [{ port: 9323, socket }] });
  const child = require('node:child_process').spawn(c, a, { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((r) => child.stdout.once('data', r));
  const body = await new Promise((res, rej) => http.get({ socketPath: socket, path: '/x' }, (x) => { let b = ''; x.on('data', (d) => b += d); x.on('end', () => res(b)); }).on('error', rej));
  assert.equal(body, 'inside /x');
  // Not on the host's loopback
  const host = await new Promise((res) => http.get({ host: '127.0.0.1', port: 9323, timeout: 2000 }, () => res('reached')).on('error', (e) => res(e.code)));
  assert.notEqual(host, 'reached');
  child.stdin.end();
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 0);
});

test('wrap: on Linux ~ is the home of the process that wraps, not the HOME the command gets', { skip: process.platform === 'darwin' && 'macOS writes the profile here' }, () => {
  const [, args] = jail.wrap('/bin/true', [], { denyRead: ['~/.ssh'], ports: [] });
  assert.equal(JSON.parse(args[2]).fence.home, os.homedir());
  assert.equal(JSON.parse(jail.wrap('/bin/true', [], { home: '/srv/u' })[1][2]).fence.home, '/srv/u');
});

test('wrap: on Linux the ports must be named', { skip: process.platform !== 'linux' && 'Linux only' }, () => {
  assert.throws(() => jail.wrap('/bin/true', [], { ports: '*' }), /name the ports/);
});
