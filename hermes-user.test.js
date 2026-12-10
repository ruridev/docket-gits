'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const u = require('./hermes-user');

// A config.yaml as Hermes writes it: comments, quoted and wrapped scalars, flow lists, a block scalar, a list of mappings
const CONFIG = `# Hermes config
model:
  default: local-llm
  provider: custom:local-(localhost:8080)
  base_url: http://localhost:8080/v1  # the llama-server
agent:
  max_turns: 150
  personalities:
    pirate: 'Arrr! Ye be talkin'' to Captain Hermes # not a comment'
    noir: "The rain hammered: \\"regrets\\""
    long: a plain scalar that ruamel
      wrapped onto the next line
    soul: |
      line one
      line two
  disabled_toolsets: [web, browser]
  empty: {}
plugins:
  enabled:
  - helper
  - google
gateway:
  platforms:
    discord:
      enabled: true
custom_providers:
  - name: Local (localhost:8080)
    base_url: http://localhost:8080/v1
    models:
      local-llm:
        context_length: 65536
mcp_servers:
  helper-tool:
    command: C:\\tools\\helper-mcp.exe
    enabled: true
_config_version: 57
telemetry:
  enabled: no
`;

test('readYaml: the block YAML Hermes writes, read without a YAML package', () => {
  const c = u.readYaml(CONFIG);
  assert.deepEqual(c.model, { default: 'local-llm', provider: 'custom:local-(localhost:8080)', base_url: 'http://localhost:8080/v1' });
  assert.equal(c.agent.max_turns, 150);
  assert.equal(c.agent.personalities.pirate, "Arrr! Ye be talkin' to Captain Hermes # not a comment");
  assert.equal(c.agent.personalities.noir, 'The rain hammered: "regrets"');
  assert.equal(c.agent.personalities.long, 'a plain scalar that ruamel wrapped onto the next line');
  assert.equal(c.agent.personalities.soul, 'line one\nline two');
  assert.deepEqual(c.agent.disabled_toolsets, ['web', 'browser']);
  assert.deepEqual(c.agent.empty, {});
  assert.deepEqual(c.plugins.enabled, ['helper', 'google']);
  assert.equal(c.custom_providers[0].name, 'Local (localhost:8080)');
  assert.equal(c.custom_providers[0].models['local-llm'].context_length, 65536);
  assert.equal(c.mcp_servers['helper-tool'].command, 'C:\\tools\\helper-mcp.exe');
  assert.equal(c.telemetry.enabled, false);
  assert.deepEqual(u.readYaml(''), {});
  // What it can't read, it says so instead of guessing
  assert.throws(() => u.readYaml('a: &x 1\nb: *x\n'), /anchors/);
  assert.throws(() => u.readYaml('a:\n  b: 1\n c: 2\n'), /line 3/);
});

test('runConfigText: the run\'s config is the user\'s without MCP servers and messaging platforms; the rest as written', () => {
  const out = u.runConfigText(CONFIG);
  const c = u.readYaml(out);
  assert.equal('mcp_servers' in c, false);
  assert.equal('gateway' in c, false);
  assert.deepEqual(Object.keys(c), ['model', 'agent', 'plugins', 'custom_providers', '_config_version', 'telemetry']);
  // Line by line: what stays is the user's text as it was
  for (const line of out.split('\n')) assert.ok(CONFIG.split('\n').includes(line), line);
  assert.equal(u.runConfigText('mcp_servers: {}\n# kept\nmodel: x\n'), '# kept\nmodel: x\n');
});

test('readDotenv: KEY=VALUE lines as Hermes reads its .env', () => {
  assert.deepEqual(u.readDotenv('# c\nA=1\nexport B="two words"\nC=\'x # y\'\nD=plain # note\nbad line\n'), { A: '1', B: 'two words', C: 'x # y', D: 'plain' });
});

test('plan: a model server on this PC is a local port; no key goes out that the provider does not take', () => {
  const p = u.plan({ config: u.readYaml(CONFIG), dotenv: { DISCORD_BOT_TOKEN: 'bot', OPENROUTER_API_KEY: 'or' }, env: {} });
  assert.deepEqual([p.model, p.provider, p.local, p.remote, p.keys, p.problem], ['local-llm', 'custom:local-(localhost:8080)', [8080], [], {}, null]);
  // custom:<name> found in custom_providers when the model section has no base_url
  const named = u.plan({ config: { model: { default: 'm', provider: 'custom:my-box' }, custom_providers: [{ name: 'My Box', base_url: 'https://llm.example.com:8443/v1', key_env: 'BOX_KEY' }] }, dotenv: { BOX_KEY: 'k', OTHER: 'o' }, env: {} });
  assert.deepEqual([named.local, named.remote, named.keys], [[], [{ host: 'llm.example.com', port: 8443 }], { BOX_KEY: 'k' }]);
  // A providers: entry by its key, with ${VAR} in it
  const keyed = u.plan({ config: { model: { provider: 'gw' }, providers: { gw: { base_url: '${GW_URL}', api_key: '${GW_KEY}' } } }, dotenv: { GW_URL: 'https://gw.example.com/v1', GW_KEY: 'g' }, env: {} });
  assert.deepEqual([keyed.remote, keyed.keys], [[{ host: 'gw.example.com', port: 443 }], { GW_URL: 'https://gw.example.com/v1', GW_KEY: 'g' }]);
});

test('plan: a built-in provider reaches its hosts with its key (.env before the environment), or the address its *_BASE_URL gives', () => {
  const p = u.plan({ config: { model: { default: 'anthropic/claude', provider: 'openrouter' } }, dotenv: { OPENROUTER_API_KEY: 'dotenv' }, env: { OPENROUTER_API_KEY: 'env', GITHUB_TOKEN: 'gh' } });
  assert.deepEqual([p.remote, p.keys], [[{ host: 'openrouter.ai', port: 443 }], { OPENROUTER_API_KEY: 'dotenv' }]);
  const moved = u.plan({ config: { model: { provider: 'anthropic' } }, dotenv: { ANTHROPIC_API_KEY: 'a', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000' }, env: {} });
  assert.deepEqual([moved.local, moved.remote], [[4000], []]);
  assert.deepEqual(Object.keys(moved.keys).sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']);
  // A step's own model goes as -m; the provider stays the config's
  assert.equal(u.plan({ config: { model: { default: 'a', provider: 'openrouter' } }, stepModel: 'b' }).model, 'b');
});

test('plan: where a run connects can\'t be told: refused, unless the user added hosts; auxiliary tasks count, a fallback does not', () => {
  const auto = u.plan({ config: { model: { default: 'x' } }, dotenv: { OPENAI_API_KEY: 'o', DISCORD_BOT_TOKEN: 'bot' }, env: {} });
  assert.match(auto.problem, /provider: auto/);
  // Without the sandbox such a run still goes: it gets the keys Hermes may pick a provider from, never others
  assert.deepEqual(auto.keys, { OPENAI_API_KEY: 'o' });
  assert.match(u.plan({ config: { model: { provider: 'mystery' } } }).problem, /"mystery"/);
  const added = u.plan({ config: { model: { default: 'x' } }, settings: { hermesHosts: ['llm.corp.example:8443', 'bad host'] } });
  assert.deepEqual([added.problem, added.remote], [null, [{ host: 'llm.corp.example', port: 8443 }]]);
  const aux = u.plan({ config: { model: { provider: 'openrouter' }, auxiliary: { vision: { provider: 'gemini' }, compression: { provider: 'auto' }, title_generation: { provider: 'mystery', enabled: false } } } });
  assert.deepEqual(aux.remote.map((r) => r.host), ['openrouter.ai', 'generativelanguage.googleapis.com']);
  assert.match(u.plan({ config: { model: { provider: 'openrouter' }, auxiliary: { vision: { provider: 'mystery' } } } }).problem, /"mystery"/);
  const fallback = u.plan({ config: { model: { provider: 'openrouter' }, fallback_model: { provider: 'mystery' }, fallback_providers: [{ provider: 'deepseek' }] } });
  assert.deepEqual([fallback.problem, fallback.remote.map((r) => r.host)], [null, ['openrouter.ai', 'api.deepseek.com']]);
  assert.match(u.plan({ config: { model: { base_url: 'file:///x' } } }).problem, /can't be pinned/);
});

test('plan: the override kept from older settings is a model server on this PC and its model', () => {
  const p = u.plan({ config: u.readYaml(CONFIG), settings: { hermesBaseUrl: 'http://127.0.0.1:9000', hermesModel: 'qwen' } });
  assert.deepEqual([p.override, p.model, p.provider, p.local, p.remote, p.problem], [true, 'qwen', 'custom', [9000], [], null]);
  assert.match(u.plan({ settings: { hermesBaseUrl: 'http://10.0.0.2:9000', hermesModel: 'q' } }).problem, /not an address on this PC/);
});

test('migrateOld: older settings that name what the user\'s Hermes uses are dropped, others kept as an override', () => {
  const config = u.readYaml(CONFIG);
  assert.deepEqual(u.migrateOld({ hermesBaseUrl: 'http://127.0.0.1:8080', hermesModel: 'local-llm', agent: 'hermes' }, { config }), { saved: { agent: 'hermes', hermesMoved: 'dropped' }, moved: 'dropped' });
  assert.equal(u.migrateOld({ hermesBaseUrl: 'http://127.0.0.1:8080', hermesModel: 'other' }, { config }).moved, 'kept');
  assert.equal(u.migrateOld({ hermesBaseUrl: 'http://127.0.0.1:8080', hermesModel: 'local-llm' }, { config: {} }).moved, 'kept');
  assert.deepEqual(u.migrateOld({ hermesModel: 'x' }, { config }), { saved: { hermesMoved: 'dropped' }, moved: 'dropped' });
  assert.deepEqual(u.migrateOld({ agent: 'hermes' }, { config }), { saved: { agent: 'hermes' }, moved: null });
});

// A user's Hermes home with its install, config, keys and other things a run must not read
function userHome(t, config = CONFIG) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-user-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'hermes');
  for (const d of ['plugins/p', 'hermes-agent', 'bin', 'sessions', 'memories', 'skills', 'cron']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.yaml'), config);
  fs.writeFileSync(path.join(home, '.env'), 'DISCORD_BOT_TOKEN=bot-secret\nOPENROUTER_API_KEY=or-secret\n');
  fs.writeFileSync(path.join(home, 'auth.json'), '{"providers":{}}');
  fs.writeFileSync(path.join(home, 'state.db'), '');
  return { dir, home };
}

test('hiddenUserHermes: everything of the user\'s Hermes home but its credentials, plugins and the install', (t) => {
  const { home } = userHome(t);
  fs.mkdirSync(path.join(home, 'venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'venv', 'bin', 'hermes'), '');
  const hidden = u.hiddenUserHermes(home, path.join(home, 'venv', 'bin', 'hermes')).map((p) => path.basename(p)).sort();
  assert.deepEqual(hidden, ['.env', 'config.yaml', 'cron', 'memories', 'sessions', 'skills', 'state.db']);
  assert.ok(u.hiddenUserHermes(home).some((p) => path.basename(p) === 'venv'));
  assert.deepEqual(u.hiddenUserHermes(path.join(home, 'missing')), []);
});

test('describe: what the settings show of the user\'s Hermes; never a key, the home as ~', (t) => {
  const { dir, home } = userHome(t, 'model:\n  default: m\n  provider: openrouter\nmcp_servers:\n  a:\n    command: x\nplugins:\n  enabled: [p]\n');
  const d = u.describe({ hermesHome: home, hermesBin: path.join(home, 'bin') }, {}, dir, true);
  assert.equal(d.file, '~/hermes/config.yaml');
  assert.deepEqual([d.model, d.provider, d.remote, d.local, d.mcp, d.plugins, d.problem], ['m', 'openrouter', ['openrouter.ai'], [], ['a'], ['p'], null]);
  assert.ok(!JSON.stringify(d).includes('secret'));
  // The sandbox's refusal is shown only where runs are fenced
  fs.writeFileSync(path.join(home, 'config.yaml'), 'model:\n  default: m\n');
  assert.match(u.describe({ hermesHome: home }, {}, dir, true).problem, /provider: auto/);
  assert.equal(u.describe({ hermesHome: home }, {}, dir, false).problem, null);
  // A config that can't be read is said so
  fs.writeFileSync(path.join(home, 'config.yaml'), 'a: &x 1\n');
  assert.match(u.describe({ hermesHome: home }, {}, dir, true).problem, /can't be read here/);
});

test('hermesHome: the setting, else Hermes\' own rule: HERMES_HOME, else %LOCALAPPDATA%\\hermes on Windows, ~/.hermes elsewhere', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-home-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const local = path.join(home, 'Local');
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.equal(u.hermesHome('~/my-hermes', { HERMES_HOME: '/srv/h' }, home, platform), path.join(home, 'my-hermes'));
    assert.equal(u.hermesHome('', { HERMES_HOME: path.join(home, 'h'), LOCALAPPDATA: local }, home, platform), path.join(home, 'h'));
  }
  // Whether a folder exists doesn't matter: a ~/.hermes holding only logs doesn't win on Windows
  fs.mkdirSync(path.join(home, '.hermes'));
  assert.equal(u.hermesHome('', { LOCALAPPDATA: local }, home, 'win32'), path.join(local, 'hermes'));
  assert.equal(u.hermesHome('', { LOCALAPPDATA: ' ' }, home, 'win32'), path.join(home, 'AppData', 'Local', 'hermes'));
  assert.equal(u.hermesHome('', { LOCALAPPDATA: local, HERMES_HOME: ' ' }, home, 'linux'), path.join(home, '.hermes'));
  assert.equal(u.hermesHome('', {}, path.join(home, 'none'), 'darwin'), path.join(home, 'none', '.hermes'));
  // A setting that isn't a usable path is not used
  assert.equal(u.hermesHome('relative', {}, home, 'linux'), path.join(home, '.hermes'));
});
