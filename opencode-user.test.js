'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const u = require('./opencode-user');

const tmp = (t, prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// A home with the user's OpenCode config files (name: text) and credentials
function home(t, files = {}, auth = null) {
  const h = tmp(t, 'docket-ocuser-');
  const dir = path.join(h, '.config', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  if (auth) {
    fs.mkdirSync(path.join(h, '.local', 'share', 'opencode'), { recursive: true });
    fs.writeFileSync(path.join(h, '.local', 'share', 'opencode', 'auth.json'), JSON.stringify(auth));
  }
  return h;
}

test('parseJsonc: comments and trailing commas, and // inside strings kept', () => {
  assert.deepEqual(u.parseJsonc('{\n // a comment\n "url": "https://x.example/v1", /* more */ "list": [1, 2,],\n}'), { url: 'https://x.example/v1', list: [1, 2] });
  assert.deepEqual(u.parseJsonc('{"a": "say \\"//\\" here"}'), { a: 'say "//" here' });
});

test('userConfig: the global config as OpenCode merges it, OPENCODE_CONFIG last; a file that can\'t be parsed is named', (t) => {
  const h = home(t, { 'config.json': '{"model":"a/one","share":"auto"}', 'opencode.jsonc': '// mine\n{"model":"b/two",}' });
  const extra = path.join(h, 'extra.json');
  fs.writeFileSync(extra, '{"small_model":"b/small"}');
  const r = u.userConfig({ OPENCODE_CONFIG: extra }, h);
  assert.deepEqual(r.config, { model: 'b/two', share: 'auto', small_model: 'b/small' });
  assert.equal(r.files.length, 3);
  const bad = home(t, { 'opencode.json': '{ nope' });
  assert.deepEqual(u.userConfig({}, bad).errors, [path.join(bad, '.config', 'opencode', 'opencode.json')]);
});

test('plan: a model server on this PC is reached on its port as it is, with no proxy and no key', () => {
  const p = u.plan({ config: { model: 'llama/qwen3', provider: { llama: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:8080/v1' } } } } });
  assert.deepEqual(p, { local: [8080], remote: [], env: [], model: 'llama/qwen3', override: false });
});

test('plan: a cloud provider: its API host only, and the env variable it takes its key from', () => {
  const p = u.plan({ config: { model: 'anthropic/claude-x' } });
  assert.deepEqual(p.remote, [{ host: 'api.anthropic.com', port: 443 }]);
  assert.deepEqual(p.local, []);
  assert.deepEqual(p.env, ['ANTHROPIC_API_KEY']);
  // Signed in with an account: the host that renews the sign-in too
  assert.deepEqual(u.plan({ config: { model: 'anthropic/claude-x' }, auth: { anthropic: 'oauth' } }).remote.map((r) => r.host), ['api.anthropic.com', 'console.anthropic.com']);
  // OpenRouter's model ids have slashes of their own; the small model's provider is reached too
  const r = u.plan({ config: { model: 'openrouter/meta/llama-4', small_model: 'groq/llama-small' } });
  assert.deepEqual(r.remote.map((x) => x.host), ['openrouter.ai', 'api.groq.com']);
  assert.deepEqual(r.env, ['OPENROUTER_API_KEY', 'GROQ_API_KEY']);
});

test('plan: an address in the config wins, with {env:} filled in; one read from a file, or none for an unknown provider, is refused', () => {
  const custom = u.plan({ config: { model: 'corp/m', provider: { corp: { options: { baseURL: '{env:CORP_URL}', apiKey: '{env:CORP_KEY}' } } } }, env: { CORP_URL: 'https://llm.corp.example:8443/v1' } });
  assert.deepEqual(custom.remote, [{ host: 'llm.corp.example', port: 8443 }]);
  assert.deepEqual(custom.env, ['CORP_URL', 'CORP_KEY']);
  assert.deepEqual(u.plan({ config: { model: 'openai/gpt', provider: { openai: { options: { baseURL: 'https://proxy.example/v1' } } } } }).remote, [{ host: 'proxy.example', port: 443 }]);
  assert.match(u.plan({ config: { model: 'corp/m', provider: { corp: { options: { baseURL: '{file:~/url.txt}' } } } } }).problem, /read from a file/);
  assert.match(u.plan({ config: { model: 'mystery/m' } }).problem, /provider "mystery"/);
  assert.match(u.plan({ config: {} }).problem, /names no model/);
  assert.match(u.plan({ config: { model: 'no-slash' } }).problem, /provider\/model/);
  assert.deepEqual(u.plan({ config: { model: 'azure/gpt', provider: { azure: { options: { resourceName: 'acme' } } } } }).remote, [{ host: 'acme.openai.azure.com', port: 443 }]);
  assert.match(u.plan({ config: { model: 'azure/gpt' } }).problem, /provider "azure"/);
});

test('plan: a step\'s own model, the override of older settings, and an organization\'s remote config', () => {
  assert.equal(u.plan({ config: { model: 'anthropic/a' }, stepModel: 'openai/b' }).remote[0].host, 'api.openai.com');
  const o = u.plan({ config: { model: 'anthropic/a' }, settings: { opencodeBaseUrl: 'http://127.0.0.1:8080', opencodeModel: 'qwen' } });
  assert.deepEqual({ model: o.model, override: o.override, local: o.local, remote: o.remote }, { model: 'docket/qwen', override: true, local: [8080], remote: [] });
  // A step's model of the form provider/model is the user's, even with the override kept
  assert.equal(u.plan({ config: { model: 'anthropic/a' }, settings: { opencodeBaseUrl: 'http://127.0.0.1:8080', opencodeModel: 'qwen' }, stepModel: 'anthropic/b' }).model, 'anthropic/b');
  const w = u.plan({ config: { model: 'anthropic/a' }, wellknown: [new URL('https://ai.corp.example')] });
  assert.deepEqual(w.remote.map((r) => r.host), ['api.anthropic.com', 'ai.corp.example']);
});

test('authKinds: the providers signed in to and how, never their keys', (t) => {
  const h = home(t, {}, { anthropic: { type: 'oauth', access: 'SECRET-A', refresh: 'SECRET-R' }, openrouter: { type: 'api', key: 'SECRET-K' }, 'https://ai.corp.example': { type: 'wellknown', key: 'K', token: 'SECRET-T' } });
  const kinds = u.authKinds({}, h);
  assert.deepEqual(kinds, { anthropic: 'oauth', openrouter: 'api', 'https://ai.corp.example': 'wellknown' });
  assert.ok(!JSON.stringify(kinds).includes('SECRET'));
  assert.deepEqual(u.wellknownHosts({}, h).map((x) => x.hostname), ['ai.corp.example']);
});

test('migrateOld: the old model server and model go when the user\'s OpenCode uses them already, else stay as an override', (t) => {
  const local = { config: { model: 'llama/qwen', provider: { llama: { options: { baseURL: 'http://localhost:8080/v1' } } } }, auth: {} };
  const old = { agent: 'opencode', opencodeBaseUrl: 'http://127.0.0.1:8080', opencodeModel: 'qwen' };
  assert.deepEqual(u.migrateOld(old, local), { saved: { agent: 'opencode', opencodeMoved: 'dropped' }, moved: 'dropped' });
  assert.deepEqual(u.migrateOld({ ...old, opencodeModel: 'other' }, local), { saved: { ...old, opencodeModel: 'other', opencodeMoved: 'kept' }, moved: 'kept' });
  assert.equal(u.migrateOld(old, { config: { model: 'anthropic/a' }, auth: {} }).moved, 'kept');
  assert.equal(u.migrateOld(old, { config: {}, auth: {} }).moved, 'kept');
  assert.deepEqual(u.migrateOld({ opencodeModel: 'qwen' }, local), { saved: { opencodeMoved: 'dropped' }, moved: 'dropped' });
  assert.deepEqual(u.migrateOld({ agent: 'claude' }, local), { saved: { agent: 'claude' }, moved: null });
});

test('findBin and describe: the opencode found, its version (unchecked ones flagged), its model and hosts; nothing of a key', async (t) => {
  const h = home(t, { 'opencode.json': JSON.stringify({ model: 'openrouter/x/y' }) }, { openrouter: { type: 'api', key: 'SECRET-OR' } });
  const bin = path.join(h, 'bin', 'opencode.js');
  fs.mkdirSync(path.dirname(bin));
  fs.writeFileSync(bin, 'console.log("1.99.0")\n');
  assert.equal(u.findBin(bin), bin);
  assert.equal(u.findBin(path.join(h, 'none')), null);
  const d = await u.describe({ opencodeBin: bin }, { PATH: '' }, h);
  assert.deepEqual({ ...d, bin: undefined }, { bin: undefined, found: true, version: '1.99.0', checked: u.CHECKED, verified: false, files: ['~/.config/opencode/opencode.json'], errors: [],
    model: 'openrouter/x/y', override: false, providers: ['openrouter'], local: [], remote: ['openrouter.ai'], problem: null });
  assert.ok(!JSON.stringify(d).includes('SECRET'));
  const ok = path.join(h, 'bin', 'checked.js');
  fs.writeFileSync(ok, `console.log("opencode ${u.CHECKED[0]}")\n`);
  assert.equal((await u.describe({ opencodeBin: ok }, { PATH: '' }, h)).verified, true);
  assert.equal((await u.describe({}, { PATH: '' }, h)).found, false);
});

test('skillDirs: the config folder\'s skills, ~/.agents/skills and the config\'s skills.paths', () => {
  const h = path.join(os.tmpdir(), 'docket-ocuser-none');
  assert.deepEqual(u.skillDirs({ skills: { paths: ['~/more', 'rel'] } }, {}, h), [path.join(h, '.config', 'opencode', 'skills'), path.join(h, '.agents', 'skills'), path.join(h, 'more'), path.join(h, '.config', 'opencode', 'rel')]);
});
