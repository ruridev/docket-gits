'use strict';

// The setup step (setupstep.js): the skill a repository picks decides the command; the server runs it in the setup
// sandbox, through the setup proxy, with no registry credential in its environment
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const layers = require('./layers');
const { setupPlan, runSetupStep } = require('./setupstep');
const { setupEnvOf } = require('./workspace');

// A working directory with setup skills of the user's own: { name: [metadata lines] }
function userSkills(defs) {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-setup-'));
  for (const [name, meta] of Object.entries(defs)) {
    const dir = path.join(workdir, '.claude', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), ['---', `name: ${name}`, 'description: A setup skill', 'metadata:', ...meta.map((l) => `  ${l}`), '---', '', `# ${name}`].join('\n'));
  }
  return workdir;
}
const SHAPES = ['docket-gits-layer: step', 'docket-gits-input: worktree', 'docket-gits-output: setup-result'];

// A stand-in for the server's setup sandbox and runSetup, recording what would run and where
function harness() {
  const calls = { runs: [], leases: 0, released: 0, plans: [] };
  const sandboxOf = async () => ({ port: 4100, certFile: '/ca.pem', userconfig: '/npmrc', denyRead: ['/creds/pip.conf'], hide: ['ZZ_REG_TOKEN'],
    lease: () => (calls.leases++, { url: 'http://docket:secret@127.0.0.1:4100', release: () => calls.released++ }) });
  const run = async (cwd, command, o) => {
    calls.runs.push({ cwd, command, sandbox: o.sandbox });
    return { ok: !command.includes('fail'), output: `ran ${command}` };
  };
  return { calls, sandboxOf, run };
}

test('setup step: a skill of the user\'s that declares the step\'s shapes can be picked per repository; one that doesn\'t is refused', () => {
  const workdir = userSkills({ 'zz-setup-cmd': [...SHAPES, 'docket-gits-command: pnpm install --frozen-lockfile --ignore-scripts'], 'zz-setup-ai': SHAPES, 'zz-not-setup': ['docket-gits-layer: step', 'docket-gits-input: pull-request', 'docket-gits-output: findings'] });
  const cfg = { workdir, repos: { 'alice/api': { setup: 'npm ci', steps: { setup: 'zz-setup-cmd' } }, 'alice/web': { steps: { setup: 'zz-setup-ai' } }, 'alice/lib': { setup: 'npm ci' } } };
  assert.equal(layers.slotProblem(cfg, 'setup', 'zz-setup-cmd'), null);
  assert.equal(layers.slotProblem(cfg, 'setup', 'zz-setup-ai'), null);
  assert.equal(layers.slotProblem(cfg, 'setup', 'zz-not-setup').code, 'stepMismatch');
  assert.deepEqual(setupPlan(cfg, 'alice/api'), { ref: 'zz-setup-cmd', kind: 'command', command: 'pnpm install --frozen-lockfile --ignore-scripts' });
  assert.deepEqual(setupPlan(cfg, 'alice/web'), { ref: 'zz-setup-ai', kind: 'ai', command: '' });
  assert.deepEqual(setupPlan(cfg, 'alice/lib'), { ref: 'docket-gits:step-setup', kind: 'default', command: 'npm ci' });
});

test('setup step: whichever skill, its command runs in the setup sandbox through the proxy; an AI skill only gives the command', async () => {
  const workdir = userSkills({ 'zz-setup-cmd': [...SHAPES, 'docket-gits-command: make deps'], 'zz-setup-ai': SHAPES });
  const cfg = { workdir, repos: { 'alice/api': { setup: 'npm ci', steps: { setup: 'zz-setup-cmd' } }, 'alice/web': { steps: { setup: 'zz-setup-ai' } }, 'alice/lib': { setup: 'npm ci' } } };
  const ws = { cwd: '/wt' };
  for (const [repo, command, planned] of [['alice/lib', 'npm ci', false], ['alice/api', 'make deps', false], ['alice/web', 'pip install -r requirements.txt', true]]) {
    const h = harness();
    const plan = async (ref) => (h.calls.plans.push(ref), { ok: true, command: 'pip install -r requirements.txt' });
    const out = await runSetupStep({ cfg, repo, ws, sandboxOf: h.sandboxOf, run: h.run, plan });
    assert.deepEqual(out, { ok: true, output: `ran ${command}` }, repo);
    assert.equal(h.calls.runs.length, 1);
    const [r] = h.calls.runs;
    assert.equal(r.command, command);
    assert.equal(r.cwd, '/wt');
    // In the setup sandbox, with its own lease of the proxy, released when it ends
    assert.equal(r.sandbox.proxy, 'http://docket:secret@127.0.0.1:4100');
    assert.deepEqual(r.sandbox.hide, ['ZZ_REG_TOKEN']);
    assert.deepEqual([h.calls.leases, h.calls.released], [1, 1]);
    // Only the AI skill asks an AI, and only for the command
    assert.deepEqual(h.calls.plans, planned ? ['zz-setup-ai'] : []);
  }
  // A failing command, or an AI that gives none: the step fails with why
  const h = harness();
  const failing = { ...cfg, repos: { 'alice/lib': { setup: 'fail now' } } };
  assert.deepEqual(await runSetupStep({ cfg: failing, repo: 'alice/lib', ws, sandboxOf: h.sandboxOf, run: h.run, plan: null }), { ok: false, output: 'ran fail now' });
  const none = await runSetupStep({ cfg, repo: 'alice/web', ws, sandboxOf: h.sandboxOf, run: h.run, plan: async () => ({ ok: false, error: 'no <docket-setup> block with a command' }) });
  assert.equal(none.ok, false);
  assert.match(none.output, /zz-setup-ai gave no command/);
  // Asked to run fenced where there is no OS sandbox, nothing runs and no AI is asked
  const quiet = harness();
  let asked = false;
  assert.deepEqual(await runSetupStep({ cfg, repo: 'alice/web', ws, available: false, sandboxOf: quiet.sandboxOf, run: quiet.run, plan: async () => { asked = true; return { ok: true, command: 'x' }; } }), { ok: true, output: '', skipped: true });
  assert.equal(asked, false);
  assert.equal(quiet.calls.runs.length, 0);
  // A picked skill that is gone stops the step before anything runs
  const gone = await runSetupStep({ cfg: { workdir, repos: { 'alice/x': { steps: { setup: 'zz-gone' } } } }, repo: 'alice/x', ws, sandboxOf: quiet.sandboxOf, run: quiet.run, plan: null });
  assert.equal(gone.ok, false);
  assert.match(gone.output, /zz-gone/);
});

test('setup step: the command\'s environment has no registry credential the workspace lists, even when the run env sets it', () => {
  const sandbox = { proxy: 'http://docket:secret@127.0.0.1:4100', certFile: '/ca.pem', userconfig: '/npmrc', hide: ['ZZ_REG_TOKEN', 'NPM_TOKEN'] };
  const env = setupEnvOf({ env: { PATH: '/usr/bin', HOME: '/home/u', NPM_TOKEN: 'server-secret' }, extra: { ZZ_REG_TOKEN: 'registry-secret', DB_URL: 'postgres://localhost/test' }, home: '/home/u/.docket-gits', tmp: '/tmp/setup', sandbox });
  assert.ok(!('ZZ_REG_TOKEN' in env) && !('NPM_TOKEN' in env));
  assert.doesNotMatch(JSON.stringify(env), /registry-secret|server-secret/);
  assert.equal(env.DB_URL, 'postgres://localhost/test');
  // Every request goes to the setup proxy, trusting only its authority
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'npm_config_https_proxy']) assert.equal(env[k], sandbox.proxy, k);
  assert.equal(env.NODE_EXTRA_CA_CERTS, '/ca.pem');
  assert.equal(env.NO_PROXY, '');
});
