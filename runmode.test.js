'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { modeOf, stepOf, changeError } = require('./runmode');
const { DEFAULT_CONFIG } = require('./defaults');
const { claudeArgs, sanitizeConfig, actSettingsOf } = require('./server');
const { runSetup } = require('./workspace');
const { runHermes } = require('./hermes');
const { handle } = require('./act');
const workspaces = require('./workspaces');

const settingsOf = (args) => JSON.parse(args[args.indexOf('--settings') + 1]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-mode-'));
const ws = () => ({ cwd: tmp() });

test('run mode: a workspace is in safe mode unless the user chose easy', () => {
  assert.equal(DEFAULT_CONFIG.runMode, 'safe');
  for (const sandbox of [true, false]) {
    assert.equal(modeOf(DEFAULT_CONFIG, sandbox), 'safe');
    assert.equal(modeOf({}, sandbox), 'safe');
    assert.equal(modeOf({ runMode: 'something' }, sandbox), 'safe');
  }
});

test('run mode: safe without a sandbox stops the steps that need it, with the reason; a run without tools still runs', () => {
  assert.deepEqual(stepOf(DEFAULT_CONFIG, { sandbox: false }), { blocked: 'sandboxNeeded' });
  assert.deepEqual(stepOf(DEFAULT_CONFIG, { sandbox: false, toolless: true }), { fence: false });
  // With the sandbox, every step runs inside it
  assert.deepEqual(stepOf(DEFAULT_CONFIG, { sandbox: true }), { fence: true });
  assert.deepEqual(stepOf(DEFAULT_CONFIG, { sandbox: true, toolless: true }), { fence: true });
});

test('run mode: easy runs every step without the fence where there is no sandbox', () => {
  const easy = { ...DEFAULT_CONFIG, runMode: 'easy' };
  assert.equal(modeOf(easy, false), 'easy');
  assert.deepEqual(stepOf(easy, { sandbox: false }), { fence: false });
  assert.deepEqual(stepOf(easy, { sandbox: false, toolless: true }), { fence: false });
  // Claude's sandbox is off, and the rest of the run is as in safe mode: the same tool rules and limits
  const apply = claudeArgs('apply', ws(), { ...easy, runMaxTurns: 5 }, '', null, null, false);
  assert.deepEqual(settingsOf(apply).sandbox, { enabled: false });
  const fenced = claudeArgs('apply', ws(), { ...DEFAULT_CONFIG, runMaxTurns: 5 }, '', null, null, true);
  assert.equal(settingsOf(fenced).sandbox.enabled, true);
  assert.equal(settingsOf(fenced).sandbox.failIfUnavailable, true);
  const rest = (args) => args.filter((a, i) => a !== '--settings' && args[i - 1] !== '--settings');
  assert.deepEqual(rest(apply), rest(fenced));
  assert.ok(apply.join(' ').includes('WebFetch'));
});

test('run mode: where the sandbox works, the mode is not offered and safe always applies', () => {
  const easy = { ...DEFAULT_CONFIG, runMode: 'easy' };
  assert.equal(modeOf(easy, true), 'safe');
  assert.deepEqual(stepOf(easy, { sandbox: true }), { fence: true });
});

test('run mode: turning easy mode on needs the confirmation; turning it off or keeping it does not', () => {
  assert.equal(changeError({ runMode: 'safe' }, { runMode: 'easy' }), 'easyNeedsConfirm');
  assert.equal(changeError({ runMode: 'safe' }, { runMode: 'easy', runModeConfirm: 'yes' }), 'easyNeedsConfirm');
  assert.equal(changeError({ runMode: 'safe' }, { runMode: 'easy', runModeConfirm: true }), null);
  assert.equal(changeError({ runMode: 'easy' }, { runMode: 'easy' }), null);
  assert.equal(changeError({ runMode: 'easy' }, { runMode: 'safe' }), null);
  assert.equal(changeError({ runMode: 'safe' }, { model: 'opus' }), null);
  assert.equal(changeError({ runMode: 'safe' }, { runMode: 'open' }), 'runModeInvalid');
  // Only the two modes are kept; the confirmation itself is never saved
  assert.deepEqual(sanitizeConfig({ runMode: 'easy', runModeConfirm: true }), { runMode: 'easy' });
  assert.deepEqual(sanitizeConfig({ runMode: 'open' }), {});
});

test('run mode: a workspace copied from one in easy mode starts in safe mode', () => {
  const data = tmp();
  const first = workspaces.create(data, { name: 'Mine' });
  workspaces.writeJson(path.join(workspaces.dataOf(data, first.id), 'config.json'), { runMode: 'easy', model: 'opus' });
  const copy = workspaces.create(data, { name: 'Copy', copyFrom: first.id });
  const saved = workspaces.readJson(path.join(workspaces.dataOf(data, copy.id), 'config.json'), null);
  assert.equal(saved.model, 'opus');
  assert.equal('runMode' in saved, false);
});

test('run mode: the setup command is skipped without a sandbox in safe mode, and runs unfenced in easy mode', async () => {
  const cwd = tmp();
  const home = tmp();
  const command = 'echo ok> marker.txt';
  assert.deepEqual(await runSetup(cwd, command, { home }), { ok: true, skipped: true });
  assert.equal(fs.existsSync(path.join(cwd, 'marker.txt')), false);
  assert.deepEqual(await runSetup(cwd, command, { home, unfenced: true }), { ok: true });
  assert.equal(fs.readFileSync(path.join(cwd, 'marker.txt'), 'utf8').trim(), 'ok');
  const failed = await runSetup(cwd, 'exit 3', { home, unfenced: true });
  assert.equal(failed.ok, false);
});

test('run mode: Hermes needs the sandbox unless the run is unfenced (easy mode)', { skip: require('./jail').available() && 'this machine has an OS sandbox' }, async () => {
  const fenced = await runHermes({ hermes: {}, prompt: 'x', ws: { cwd: tmp() } });
  assert.match(fenced.error, /only inside an OS sandbox/);
  // Unfenced it goes on to its own checks (here: no model server set), so nothing is started
  const easy = await runHermes({ hermes: {}, prompt: 'x', ws: { cwd: tmp() }, fence: false });
  assert.match(easy.error, /model server/);
});

test("run mode: docket-act's defense rules are the same in easy mode", async () => {
  const settings = actSettingsOf({ ...DEFAULT_CONFIG, runMode: 'easy', actMineAuto: true, actMineMax: 10 });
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

test('PUT /api/config: easy mode needs the confirmation; the board says which mode applies and marks the workspace', async () => {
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
    const put = (body) => fetch(`http://localhost:${port}/api/config`, { method: 'PUT', headers, body: JSON.stringify(body) });
    const board = () => fetch(`http://localhost:${port}/api/board`, { headers }).then((r) => r.json());
    let b = await board();
    const sandbox = b.run.sandbox;
    assert.equal(b.run.mode, 'safe');
    assert.equal(b.config.runMode, 'safe');
    const refused = await put({ runMode: 'easy' });
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error.code, 'easyNeedsConfirm');
    assert.equal((await board()).config.runMode, 'safe');
    assert.equal((await put({ runMode: 'easy', runModeConfirm: true })).status, 200);
    b = await board();
    assert.equal(b.config.runMode, 'easy');
    // Easy applies only where there is no sandbox; it is then marked on the workspace
    assert.equal(b.run.mode, sandbox ? 'safe' : 'easy');
    assert.equal(b.workspaces.find((w) => w.id === b.workspace.id).easy, !sandbox);
    assert.equal((await put({ runMode: 'safe' })).status, 200);
    b = await board();
    assert.equal(b.run.mode, 'safe');
    assert.equal(b.workspaces.some((w) => w.easy), false);
  } finally {
    child.kill();
  }
});
