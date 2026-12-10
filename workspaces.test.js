'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const workspaces = require('./workspaces');
const { current, inWorkspace, outsideWorkspace } = require('./context');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-ws-'));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// The data/ of a docket-gits from before workspaces
function legacyData() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ workdir: '/work', repos: { 'acme/api': {} }, uiLang: 'ko', maxConcurrent: 2, consentVersion: 2, pollMinutes: 7 }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ prs: { 'acme/api#1': { status: 'reviewed' } }, mine: {} }));
  fs.writeFileSync(path.join(dir, 'plan-sync.json'), '{"a":{}}');
  fs.writeFileSync(path.join(dir, 'sprint-cache.json'), '{}');
  fs.mkdirSync(path.join(dir, 'logs'));
  fs.writeFileSync(path.join(dir, 'logs', 'run.log'), 'exit=0');
  fs.mkdirSync(path.join(dir, 'results'));
  fs.writeFileSync(path.join(dir, 'results', 'mine_acme_api_1.json'), '{}');
  fs.writeFileSync(path.join(dir, 'auth.json'), '{"user":"alice"}');
  return dir;
}

test('migrate: moves the settings and data of a docket-gits without workspaces into the default workspace, losing nothing', () => {
  const dir = legacyData();
  assert.equal(workspaces.migrate(dir), true);
  const ws = workspaces.dataOf(dir, 'default');
  // The workspace's settings keep everything but the PC-wide ones, which move to app.json
  assert.deepEqual(read(path.join(ws, 'config.json')), { workdir: '/work', repos: { 'acme/api': {} }, pollMinutes: 7 });
  assert.deepEqual(read(path.join(dir, 'app.json')), { uiLang: 'ko', maxConcurrent: 2, consentVersion: 2 });
  assert.deepEqual(read(path.join(ws, 'state.json')).prs, { 'acme/api#1': { status: 'reviewed' } });
  assert.equal(fs.readFileSync(path.join(ws, 'logs', 'run.log'), 'utf8'), 'exit=0');
  assert.ok(fs.existsSync(path.join(ws, 'results', 'mine_acme_api_1.json')));
  assert.deepEqual(read(path.join(ws, 'plan-sync.json')), { a: {} });
  // The sign-in stays PC-wide, where it was
  assert.deepEqual(read(path.join(dir, 'auth.json')), { user: 'alice' });
  for (const f of workspaces.MOVED) assert.ok(!fs.existsSync(path.join(dir, f)), f);
  assert.deepEqual(workspaces.list(dir), [{ id: 'default', name: 'Default' }]);
  // Once done, it never runs again
  assert.equal(workspaces.migrate(dir), false);
});

test('migrate: a start that stopped midway finishes the move, without overwriting what already moved', () => {
  const dir = legacyData();
  const ws = workspaces.dataOf(dir, 'default');
  // Stopped after moving config.json, before the rest and the list
  fs.mkdirSync(ws, { recursive: true });
  fs.renameSync(path.join(dir, 'config.json'), path.join(ws, 'config.json'));
  assert.equal(workspaces.migrate(dir), true);
  assert.equal(read(path.join(ws, 'config.json')).workdir, '/work');
  assert.equal(read(path.join(ws, 'config.json')).uiLang, undefined);
  assert.equal(read(path.join(dir, 'app.json')).uiLang, 'ko');
  assert.ok(fs.existsSync(path.join(ws, 'state.json')));
  assert.ok(fs.existsSync(path.join(ws, 'logs', 'run.log')));
});

test('migrate: a new install gets an empty default workspace', () => {
  const dir = tmp();
  assert.equal(workspaces.migrate(dir), true);
  assert.ok(fs.existsSync(workspaces.dataOf(dir, 'default')));
  assert.ok(!fs.existsSync(path.join(dir, 'app.json')));
  assert.deepEqual(workspaces.list(dir), [{ id: 'default', name: 'Default' }]);
});

test('create / rename: a new workspace may start with the settings of another, then they are independent', () => {
  const dir = legacyData();
  workspaces.migrate(dir);
  const fresh = workspaces.create(dir, { name: '  Personal  ' });
  assert.match(fresh.id, /^w[0-9a-f]{6}$/);
  assert.equal(fresh.name, 'Personal');
  // A new workspace shows review requests only from its own repositories, so nothing of another login's board leaks in
  assert.deepEqual(read(path.join(workspaces.dataOf(dir, fresh.id), 'config.json')), { registryAuth: [], setupMoved: true, reviewReposOnly: true });
  // ... but never its registry credentials
  const source = path.join(workspaces.dataOf(dir, 'default'), 'config.json');
  const withCreds = { ...read(source), registryAuth: [{ url: 'https://npm.example.com/', env: 'NPM_TOKEN', scheme: 'bearer' }] };
  fs.writeFileSync(source, JSON.stringify(withCreds));
  const copy = workspaces.create(dir, { name: 'Work', copyFrom: 'default' });
  const copied = path.join(workspaces.dataOf(dir, copy.id), 'config.json');
  const { registryAuth: _r, ...rest } = withCreds;
  assert.deepEqual(read(copied), { ...rest, registryAuth: [], setupMoved: true, reviewReposOnly: true });
  // The board, logs and results are not copied
  assert.deepEqual(fs.readdirSync(workspaces.dataOf(dir, copy.id)), ['config.json']);
  workspaces.rename(dir, copy.id, 'Company');
  assert.deepEqual(workspaces.list(dir).map((w) => w.name), ['Default', 'Personal', 'Company']);
  assert.throws(() => workspaces.create(dir, { name: '   ' }), /invalid name/);
  assert.throws(() => workspaces.create(dir, { name: 'x'.repeat(41) }), /invalid name/);
  assert.throws(() => workspaces.rename(dir, 'nope', 'A'), /not found/);
  // An unknown workspace to copy from gives an empty one
  const none = workspaces.create(dir, { name: 'Empty', copyFrom: '../default' });
  assert.deepEqual(read(path.join(workspaces.dataOf(dir, none.id), 'config.json')), { registryAuth: [], setupMoved: true, reviewReposOnly: true });
});

test('homeOf / otherHomes: the default workspace keeps the old folder; a run never reads the others\' clones and worktrees', () => {
  const home = path.join(os.tmpdir(), 'home');
  assert.equal(workspaces.homeOf(home, 'default'), home);
  assert.equal(workspaces.homeOf(home, 'wabc123'), path.join(home, 'workspaces', 'wabc123'));
  const ids = ['default', 'wabc123', 'wdef456'];
  assert.deepEqual(workspaces.otherHomes(home, ids, 'default', 4649), [path.join(home, 'workspaces', 'wabc123'), path.join(home, 'workspaces', 'wdef456')]);
  const ofOther = workspaces.otherHomes(home, ids, 'wabc123', 4649);
  for (const p of ['repos', 'worktrees', 'cache', 'gitconfig', 'gh-4649']) assert.ok(ofOther.includes(path.join(home, p)), p);
  assert.ok(ofOther.includes(path.join(home, 'workspaces', 'wdef456')));
  // Its own folder is never denied, even though it is under the default workspace's
  assert.ok(!ofOther.some((p) => path.join(home, 'workspaces', 'wabc123').startsWith(p)));
});

test('context: the workspace follows awaits, timers and callbacks of what was started in it', async () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const seen = [];
  await Promise.all([a, b].map((w) => inWorkspace(w, async () => {
    await new Promise((r) => setTimeout(r, w === a ? 20 : 5));
    seen.push(current().id);
    await new Promise((r) => require('node:child_process').execFile(process.execPath, ['-e', ''], () => { seen.push(current().id); r(); }));
  })));
  assert.deepEqual(seen.sort(), ['a', 'a', 'b', 'b']);
  assert.equal(current(), null);
  inWorkspace(a, () => outsideWorkspace(() => assert.equal(current(), null)));
});

test('ghEnvNow: gh and git get the token of the workspace they work for, and never fall back to another login', async () => {
  const { ghEnvNow } = require('./workspace');
  const saved = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'server-env-token';
  try {
    const work = { id: 'work', home: path.join(os.tmpdir(), 'w'), token: async () => 'token-work' };
    const broken = { id: 'me', home: path.join(os.tmpdir(), 'm'), token: async () => { throw new Error('gh is not logged in as bob'); } };
    const [a, b] = await Promise.all([inWorkspace(work, ghEnvNow), inWorkspace(broken, ghEnvNow)]);
    assert.equal(a.GH_TOKEN, 'token-work');
    assert.equal(a.GITHUB_TOKEN, undefined);
    // No token: gh is pointed at an empty config, so it has no account to use at all
    assert.equal(b.GH_TOKEN, undefined);
    assert.equal(b.GITHUB_TOKEN, undefined);
    assert.equal(b.GH_CONFIG_DIR, path.join(broken.home, 'gh-none'));
  } finally {
    if (saved === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved;
  }
});

test('tokenSource: a workspace names an environment variable holding its token; only the name is saved', async () => {
  const { tokenSource } = require('./hosting');
  process.env.DOCKET_TEST_WORK_TOKEN = ' t0ken \n';
  try {
    assert.equal(await tokenSource({ env: 'DOCKET_TEST_WORK_TOKEN' })(), 't0ken');
    await assert.rejects(tokenSource({ env: 'DOCKET_TEST_MISSING' })(), /DOCKET_TEST_MISSING is empty/);
  } finally {
    delete process.env.DOCKET_TEST_WORK_TOKEN;
  }
});

test('deniedPaths: runs can\'t read the other workspaces\' folders or any file a workspace reads registry credentials from', () => {
  const { deniedPaths } = require('./workspace');
  const w = { otherHomes: ['/home/u/.docket-gits/workspaces/wabc123'], registryFiles: ['/home/u/work.npmrc'] };
  const denied = inWorkspace(w, () => deniedPaths('/data'));
  for (const p of ['/data', '/home/u/.docket-gits/workspaces/wabc123', '/home/u/work.npmrc', '~/.npmrc', '~/.config/gh']) assert.ok(denied.includes(p), p);
});
