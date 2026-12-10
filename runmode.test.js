'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stepOf, claudeSandboxHere } = require('./runmode');
const { DEFAULT_CONFIG } = require('./defaults');
const { claudeArgs, sanitizeConfig, actSettingsOf } = require('./server');
const { runSetup } = require('./workspace');
const { runHermes } = require('./hermes');
const { handle } = require('./act');
const workspaces = require('./workspaces');

const settingsOf = (args) => JSON.parse(args[args.indexOf('--settings') + 1]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-mode-'));
const ws = () => ({ cwd: tmp() });

test('runs: inside the OS sandbox where there is one, and without it where there is none, whatever a workspace saved', () => {
  for (const cfg of [DEFAULT_CONFIG, {}, { runMode: 'safe' }, { runMode: 'easy' }]) {
    assert.deepEqual(stepOf(cfg, { sandbox: true }), { fence: true });
    assert.deepEqual(stepOf(cfg, { sandbox: false }), { fence: false });
  }
  assert.equal('runMode' in DEFAULT_CONFIG, false);
});

test('runs: Claude runs go without a fence where Claude Code\'s sandbox can\'t run (Linux without socat), instead of stopping', () => {
  assert.equal(claudeSandboxHere({ platform: 'linux', sandbox: true, has: (n) => n !== 'socat' }), false);
  assert.equal(claudeSandboxHere({ platform: 'linux', sandbox: true, has: () => true }), true);
  assert.equal(claudeSandboxHere({ platform: 'darwin', sandbox: true, has: () => false }), true);
  assert.equal(claudeSandboxHere({ platform: 'linux', sandbox: false, has: () => true }), false);
  // A Claude run follows Claude's sandbox; every other step follows the OS sandbox
  assert.deepEqual(stepOf({}, { agent: 'claude', sandbox: true, claude: false }), { fence: false });
  assert.deepEqual(stepOf({}, { agent: 'claude', sandbox: true, claude: true }), { fence: true });
  assert.deepEqual(stepOf({}, { agent: 'hermes', sandbox: true, claude: false }), { fence: true });
  assert.deepEqual(stepOf({}, { sandbox: true, claude: false }), { fence: true });
});

test('runs: without the sandbox only the fence is off; the tool rules and limits are the same', () => {
  const apply = claudeArgs('apply', ws(), { ...DEFAULT_CONFIG, runMaxTurns: 5 }, '', null, null, false);
  assert.deepEqual(settingsOf(apply).sandbox, { enabled: false });
  const fenced = claudeArgs('apply', ws(), { ...DEFAULT_CONFIG, runMaxTurns: 5 }, '', null, null, true);
  assert.equal(settingsOf(fenced).sandbox.enabled, true);
  assert.equal(settingsOf(fenced).sandbox.failIfUnavailable, true);
  const rest = (args) => args.filter((a, i) => a !== '--settings' && args[i - 1] !== '--settings');
  assert.deepEqual(rest(apply), rest(fenced));
  assert.ok(apply.join(' ').includes('WebFetch'));
});

test('runs: a run mode saved by an earlier version is dropped, never kept or sent', () => {
  assert.deepEqual(sanitizeConfig({ runMode: 'easy', runModeConfirm: true }), {});
  assert.deepEqual(sanitizeConfig({ runMode: 'safe', model: 'opus' }), { model: 'opus' });
  const data = tmp();
  const first = workspaces.create(data, { name: 'Mine' });
  workspaces.writeJson(path.join(workspaces.dataOf(data, first.id), 'config.json'), { runMode: 'easy', model: 'opus' });
  const copy = workspaces.create(data, { name: 'Copy', copyFrom: first.id });
  const saved = workspaces.readJson(path.join(workspaces.dataOf(data, copy.id), 'config.json'), null);
  assert.equal(saved.model, 'opus');
  assert.equal('runMode' in saved, false);
});

test('runs: the setup command is skipped only when asked to run fenced where there is no sandbox; unfenced it runs', async () => {
  const cwd = tmp();
  const home = tmp();
  const command = 'echo ok> marker.txt';
  if (!require('./jail').available()) {
    assert.deepEqual(await runSetup(cwd, command, { home }), { ok: true, skipped: true });
    assert.equal(fs.existsSync(path.join(cwd, 'marker.txt')), false);
  }
  assert.equal((await runSetup(cwd, command, { home, unfenced: true })).ok, true);
  assert.equal(fs.readFileSync(path.join(cwd, 'marker.txt'), 'utf8').trim(), 'ok');
  const failed = await runSetup(cwd, 'exit 3', { home, unfenced: true });
  assert.equal(failed.ok, false);
});

test('runs: Hermes asked to run fenced needs the sandbox; unfenced it goes on', { skip: require('./jail').available() && 'this machine has an OS sandbox' }, async () => {
  const fenced = await runHermes({ hermes: {}, prompt: 'x', ws: { cwd: tmp() } });
  assert.match(fenced.error, /only inside an OS sandbox/);
  // Unfenced it goes on to its own checks (here: no model server set), so nothing is started
  const unfenced = await runHermes({ hermes: {}, prompt: 'x', ws: { cwd: tmp() }, fence: false });
  assert.match(unfenced.error, /model server/);
});

test("runs: docket-act's defense rules are the same with or without the sandbox", async () => {
  const settings = actSettingsOf({ ...DEFAULT_CONFIG, actMineAuto: true, actMineMax: 10 });
  assert.equal('runMode' in settings, false);
  const calls = [];
  const queued = [];
  const deps = {
    hosting: { name: 'github', can: new Set(['comment', 'merge']), comment: async () => calls.push('comment'), merge: async () => calls.push('merge') },
    git: async () => '', settings: () => settings, mergeOpen: () => true, queue: (item) => queued.push(item), record: () => {},
  };
  const target = { repo: 'acme/api', number: 7, url: 'https://github.com/acme/api/pull/7', branch: 'feature', base: 'main', headSha: 'a'.repeat(40), author: 'bob', mine: false };
  // Writes to others' pull requests wait in the pending list; they are never merged
  assert.equal((await handle({ target, sent: 0, queued: [] }, { action: 'comment', body: 'x' }, deps)).status, 'queued');
  const merge = await handle({ target, sent: 0, queued: [] }, { action: 'merge' }, deps);
  assert.equal(merge.ok, false);
  assert.match(merge.error, /never merges/);
  assert.deepEqual(calls, []);
  assert.equal(queued.length, 1);
});

test('GET /api/board: says whether runs are sandboxed here; a run mode sent with the settings is ignored', async () => {
  const dir = tmp();
  const data = path.join(dir, 'data');
  const port = await new Promise((resolve) => { const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => { const { port: p } = srv.address(); srv.close(() => resolve(p)); }); });
  const child = require('node:child_process').spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { DOCKET_DATA: data, DOCKET_HOME: path.join(dir, 'home'), PORT: String(port), PATH: '' } });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => /docket-gits:/.test(d) && resolve());
      child.on('exit', (code) => reject(new Error(`server exited: ${code}`)));
    });
    const code = fs.readFileSync(path.join(data, 'setup-code'), 'utf8').trim();
    const signup = await fetch(`http://localhost:${port}/api/auth/setup`, { method: 'POST', headers: { 'X-Docket': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'alice', password: 'correct horse', code }) });
    const headers = { 'X-Docket': (await signup.json()).token, Cookie: signup.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
    const board = () => fetch(`http://localhost:${port}/api/board`, { headers }).then((r) => r.json());
    let b = await board();
    assert.equal(b.run.sandbox, require('./runmode').allFencedHere());
    assert.equal((await fetch(`http://localhost:${port}/api/config`, { method: 'PUT', headers, body: JSON.stringify({ runMode: 'easy', model: 'opus' }) })).status, 200);
    b = await board();
    assert.equal('runMode' in b.config, false);
    assert.equal(b.config.model, 'opus');
    assert.equal(b.workspaces.some((w) => 'easy' in w), false);
  } finally {
    child.kill();
  }
});
