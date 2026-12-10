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
  assert.deepEqual(p, { local: [8080], remote: [], env: [], model: 'llama/qwen3', defaultModel: false, providers: ['llama'], override: false });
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
  // Hosts the user added in the settings: reached as well, and a provider docket-gits can't place reaches only those
  const own = u.plan({ config: { model: 'mystery/m' }, settings: { opencodeHosts: ['llm.corp.example:8443', 'bad host', 'gw.corp.example'] } });
  assert.equal(own.problem, undefined);
  assert.deepEqual(own.remote, [{ host: 'llm.corp.example', port: 8443 }, { host: 'gw.corp.example', port: 443 }]);
  assert.deepEqual(u.plan({ config: { model: 'anthropic/x' }, settings: { opencodeHosts: ['127.0.0.1:9000'] } }).local, [9000]);
  // The key an unknown provider takes is still known, for a run without the sandbox
  assert.deepEqual(u.plan({ config: { model: 'mystery/m', provider: { mystery: { env: ['MYSTERY_KEY'] } } } }).env, ['MYSTERY_KEY']);
  assert.match(u.plan({ config: {}, env: { OPENCODE_DISABLE_FREE_MODELS: '1' } }).problem, /names no model/);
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
  const h = home(t, { 'opencode.json': JSON.stringify({ model: 'openrouter/x/y', mcp: { servers: { 'tracker-mcp': { type: 'local', command: ['x'] } } }, plugin: ['my-plugin'] }) }, { openrouter: { type: 'api', key: 'SECRET-OR' } });
  const bin = path.join(h, 'bin', 'opencode.js');
  fs.mkdirSync(path.dirname(bin));
  fs.writeFileSync(bin, 'console.log(process.argv.includes("--help") ? "  --format json\\n  --file" : "1.99.0")\n');
  assert.equal(u.findBin(bin), bin);
  assert.equal(u.findBin(path.join(h, 'none')), null);
  const d = await u.describe({ opencodeBin: bin }, { PATH: '' }, h);
  assert.deepEqual({ ...d, bin: undefined }, { bin: undefined, found: true, version: '1.99.0', checked: u.CHECKED, verified: false, files: ['~/.config/opencode/opencode.json'], errors: [],
    model: 'openrouter/x/y', defaultModel: false, override: false, providers: ['openrouter'], local: [], remote: ['openrouter.ai'],
    mcp: ['tracker-mcp'], plugins: ['my-plugin'], noTitle: true, problem: null });
  assert.ok(!JSON.stringify(d).includes('SECRET'));
  const ok = path.join(h, 'bin', 'checked.js');
  fs.writeFileSync(ok, `console.log(process.argv.includes("--help") ? "  --format json" : "opencode ${u.CHECKED[0]}")\n`);
  assert.equal((await u.describe({ opencodeBin: ok }, { PATH: '' }, h)).verified, true);
  assert.equal((await u.describe({}, { PATH: '' }, h)).found, false);
});

test('skillDirs: the config folder\'s skills, ~/.agents/skills and the config\'s skills.paths', () => {
  const h = path.join(os.tmpdir(), 'docket-ocuser-none');
  assert.deepEqual(u.skillDirs({ skills: { paths: ['~/more', 'rel'] } }, {}, h), [path.join(h, '.config', 'opencode', 'skills'), path.join(h, '.agents', 'skills'), path.join(h, 'more'), path.join(h, '.config', 'opencode', 'rel')]);
});

test('parseRunHelp and capabilityProblem: what a version of opencode run offers, and a refusal the user can act on', () => {
  const oldHelp = 'Options:\n      --command   the command to run\n      --format    [choices: "default", "json"]\n  -f, --file  files\n      --title  title\n      --auto';
  const newHelp = 'FLAGS\n  --format choice  (choices: default, json)\n  --file, -f string\n  --title string\n  --auto\nGLOBAL FLAGS\n  --standalone  Run with a private server instead of the background service\n  --server string';
  assert.deepEqual(u.parseRunHelp(oldHelp), { format: true, standalone: false, server: false, command: true, title: true, file: true, auto: true });
  assert.deepEqual(u.parseRunHelp(newHelp), { format: true, standalone: true, server: true, command: false, title: true, file: true, auto: true });
  assert.equal(u.capabilityProblem(u.parseRunHelp(oldHelp), '1.19.6'), null);
  assert.equal(u.capabilityProblem(u.parseRunHelp(newHelp), '2.5.1'), null);
  assert.match(u.capabilityProblem(u.parseRunHelp('--title'), '0.9.0'), /^OpenCode 0\.9\.0 lacks `opencode run --format json`/);
  assert.match(u.capabilityProblem(u.parseRunHelp(newHelp.replace(/--standalone.*\n/, '')), '3.0.0'), /background service/);
  // Without the OS sandbox (runmode.js) a background service has no fence to get around: it runs
  assert.equal(u.capabilityProblem(u.parseRunHelp(newHelp.replace(/--standalone.*\n/, '')), '3.0.0', { fence: false }), null);
  assert.match(u.capabilityProblem(u.parseRunHelp('--title'), '0.9.0', { fence: false }), /lacks `opencode run --format json`/);
  assert.match(u.capabilityProblem(null, null), /did not answer/);
});

test('plan: with no model in the config, OpenCode picks its own default: a run may reach any provider it could pick', () => {
  const p = u.plan({ config: { mcp: { servers: {} } }, auth: { anthropic: 'api' }, env: {} });
  assert.equal(p.model, null);
  assert.equal(p.defaultModel, true);
  assert.deepEqual(p.providers.sort(), ['anthropic', 'opencode']);
  assert.deepEqual(p.remote.map((r) => r.host).sort(), ['api.anthropic.com', 'opencode.ai']);
  // Free models off and nothing signed in: nothing to pin, refused
  assert.match(u.plan({ config: {}, env: { OPENCODE_DISABLE_FREE_MODELS: '1' } }).problem, /names no model/);
});

test('findBin: OpenCode Desktop\'s bundled CLI when there is no opencode on PATH; MCP servers and plugins in either config shape', (t) => {
  const h = tmp(t, 'docket-ocdesk-');
  const cli = path.join(h, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, '');
  assert.equal(u.findBin('', { PATH: '', LOCALAPPDATA: h }, h, 'win32'), cli);
  // The default name, as saved settings hold it, finds it too
  assert.equal(u.findBin('opencode', { PATH: '', LOCALAPPDATA: h }, h, 'win32'), cli);
  // Another name the user set is not replaced by it
  assert.equal(u.findBin('opencode-dev', { PATH: '', LOCALAPPDATA: h }, h, 'win32'), null);
  // A path the user set that isn't there is not replaced by another
  assert.equal(u.findBin(path.join(h, 'none.exe'), { PATH: '', LOCALAPPDATA: h }, h, 'win32'), null);
  assert.equal(u.desktopBins({}, '/home/a', 'darwin')[0], '/Applications/OpenCode.app/Contents/Resources/opencode-cli');
  assert.deepEqual(Object.keys(u.mcpServers({ mcp: { servers: { a: { type: 'local' } } } }).servers), ['a']);
  assert.equal(u.mcpServers({ mcp: { servers: { a: {} } } }).nested, true);
  assert.deepEqual(Object.keys(u.mcpServers({ mcp: { b: { type: 'remote' } } }).servers), ['b']);
  assert.deepEqual(u.pluginsOf({ plugin: ['x', 'file:///y.js'], plugins: [{ name: 'z' }] }), ['x', 'file:///y.js', 'z']);
});
