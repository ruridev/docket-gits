'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jail = require('./jail');
const { localBase, portOf, jsonIn, recordsDir, openRecord, streamResult, listSkills, skillOf, runHermes, userHermes, deniedForRun } = require('./hermes');
const { logLines } = require('./logs');
const { sanitizeConfig } = require('./server');

test('localBase: only a model server on this PC, without /v1, credentials or a query', () => {
  assert.equal(localBase('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080');
  assert.equal(localBase(' http://localhost:11434/ '), 'http://localhost:11434');
  assert.equal(localBase('http://[::1]:1234'), 'http://[::1]:1234');
  for (const bad of ['http://192.168.0.2:8080', 'http://example.com', 'http://u:p@127.0.0.1:8080', 'http://127.0.0.1:8080/?x=1', 'file:///etc/passwd', '', 'nonsense']) assert.equal(localBase(bad), null, bad);
  assert.equal(portOf('http://127.0.0.1:8080'), 8080);
  assert.equal(portOf('https://localhost'), 443);
});

test('jsonIn: the whole answer, or the last JSON object in it with the keys asked for', () => {
  assert.deepEqual(jsonIn('{"a":1}'), { a: 1 });
  assert.deepEqual(jsonIn('Here is code { x } and {"done":true,"summary":"s"}\nthen {"other":1}', ['done']), { done: true, summary: 's' });
  assert.deepEqual(jsonIn('text {"a":"}"} more'), { a: '}' });
  assert.equal(jsonIn('no json'), null);
});

// A Hermes skills folder: skills by category and directly, an archived one, one in a skill's support folder, a link
function hermesSkills(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const skill = (rel) => {
    fs.mkdirSync(path.join(dir, rel), { recursive: true });
    fs.writeFileSync(path.join(dir, rel, 'SKILL.md'), `---\nname: ${path.basename(rel)}\n---\n`);
  };
  for (const rel of ['software-development/be-review', 'plain', '.archive/old', 'plain/scripts/inner']) skill(rel);
  // A link is never followed, even to a folder that holds a skill
  try { fs.symlinkSync(path.join(dir, 'software-development'), path.join(dir, 'linked'), 'junction'); } catch { /* no links here */ }
  return dir;
}

test('skillOf: a run that starts with /skill gets that skill from the Hermes skills folder, nothing else', (t) => {
  const dir = hermesSkills(t);
  assert.deepEqual(skillOf('/be-review 12\n\n---', dir), { name: 'be-review', dir: path.join(dir, 'software-development', 'be-review') });
  assert.deepEqual(skillOf('/plain x', dir), { name: 'plain', dir: path.join(dir, 'plain') });
  for (const p of ['/missing 12', 'Please review', '/../../etc 1', '/old x', '/inner x', '/.archive x']) assert.equal(skillOf(p, dir), null, p);
  assert.equal(skillOf('/be-review 1', null), null);
  assert.equal(skillOf('/be-review 1', path.join(dir, 'missing')), null);
});

test('listSkills: the skills of a Hermes skills folder, without archived ones or a skill\'s own folders', (t) => {
  assert.deepEqual(listSkills(hermesSkills(t)), ['be-review', 'plain']);
  assert.deepEqual(listSkills(path.join(os.tmpdir(), 'docket-hermes-missing')), []);
});

test('recordsDir: runs/docket-gits in the Hermes home, or the folder set', () => {
  const home = path.join(os.tmpdir(), 'docket-hermes-none');
  assert.equal(recordsDir({ home: '~/h' }, {}, home), path.join(home, 'h', 'runs', 'docket-gits'));
  assert.equal(recordsDir({ home: '~/h', runs: '~/records' }, {}, home), path.join(home, 'records'));
  assert.equal(recordsDir({ runs: 'relative' }, { HERMES_HOME: path.join(home, 'x') }, home), path.join(home, 'x', 'runs', 'docket-gits'));
});

test('openRecord: one jsonl file per run, what was run first, then the events as they come; kept after it is closed', (t) => {
  const dir = path.join(fs.realpathSync(os.tmpdir()), `docket-hermes-records-${process.pid}`, 'runs', 'docket-gits');
  t.after(() => fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }));
  const now = new Date('2026-01-02T03:04:05.678Z');
  const a = openRecord(dir, { skills: ['sec'], model: 'qwen', prompt: '/sec look\n', meta: { kind: 'read', repo: 'acme/api', number: 7, log: 'x-review-1' } }, now);
  const b = openRecord(dir, { meta: { kind: 'compose' } }, now);
  assert.notEqual(a.file, b.file);
  assert.match(path.basename(a.file), /^2026-01-02T03-04-05-678Z-[0-9a-f]{6}\.jsonl$/);
  a.write('{"type":"system","subtype":"init"}\n{"type":"te');
  a.write('xt","text":"hi"}\n');
  a.close();
  b.close();
  const lines = fs.readFileSync(a.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // The first line has the shape every docket app writes; this app's own fields are in meta
  assert.deepEqual(lines[0], { type: 'docket-run', v: 1, app: 'docket-gits', agent: 'hermes', skills: ['sec'], model: 'qwen', prompt: '/sec look\n',
    startedAt: '2026-01-02T03:04:05.678Z', meta: { kind: 'read', repo: 'acme/api', number: 7, log: 'x-review-1' } });
  assert.deepEqual(lines.slice(1).map((e) => e.type), ['system', 'text']);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(a.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
});

const STREAM = [
  { type: 'system', subtype: 'init', model: 'm', session_id: '' },
  { type: 'text', text: 'Looking ' },
  { type: 'text', text: 'at it.' },
  { type: 'tool_use', name: 'terminal', input: { command: 'git diff' } },
  { type: 'tool_result', name: 'terminal', output: 'diff', duration_ms: 3, is_error: false },
  { type: 'text', text: '{"done":true}' },
  { type: 'result', session_id: 's', exit_code: 0, text: 'Looking at it.{"done":true}', tokens: { input: 1, output: 2 } },
].map((e) => JSON.stringify(e)).join('\n');

test('streamResult: the answer is the result event\'s text, else the text events joined', () => {
  assert.deepEqual(streamResult(STREAM), { text: 'Looking at it.{"done":true}', error: null, exitCode: 0 });
  assert.equal(streamResult(STREAM.split('\n').slice(0, -1).join('\n')).text, 'Looking at it.{"done":true}');
  assert.deepEqual(streamResult('{"type":"result","exit_code":1,"text":"","error":"no model"}'), { text: '', error: 'no model', exitCode: 1 });
  assert.deepEqual(streamResult('not json'), { text: '', error: null, exitCode: null });
});

test('logLines: a Hermes run shows one line per message and one per tool call', () => {
  assert.deepEqual(logLines(STREAM), ['💬 Looking at it.', '🔧 terminal {"command":"git diff"}', '💬 {"done":true}']);
});

test('userHermes: the user\'s own Hermes folders, the one set included, are what runs can never read', () => {
  const list = userHermes({ HERMES_HOME: '/srv/h', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, '~/elsewhere');
  // Every place Hermes could use, whatever this OS
  for (const p of ['~/.hermes', '~/AppData/Local/hermes', path.resolve('/srv/h'), path.join('C:\\Users\\a\\AppData\\Local', 'hermes')]) assert.ok(list.includes(p), p);
  assert.ok(list.includes(path.join(os.homedir(), 'elsewhere')), list.join(' '));
});

// The user's own Hermes home: a config with a model server on this PC, an MCP server and a messaging platform, keys
// in .env (a bot token among them), credentials, a plugin, and things no run may read
function userHermesHome(t, config) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-user-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'hermes');
  for (const d of ['plugins/mine', 'sessions', 'memories', path.join('skills', 'security', 'sec')]) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.yaml'), config ?? `model:
  default: local-llm
  provider: custom:box
  base_url: http://127.0.0.1:8080/v1
custom_providers:
  - name: box
    base_url: http://127.0.0.1:8080/v1
    key_env: BOX_KEY
gateway:
  platforms:
    discord:
      enabled: true
mcp_servers:
  tool:
    command: some-mcp
plugins:
  enabled: [mine]
`);
  fs.writeFileSync(path.join(home, '.env'), 'BOX_KEY=box-key\nDISCORD_BOT_TOKEN=bot-secret\n');
  fs.writeFileSync(path.join(home, 'auth.json'), '{"providers":{"nous":{}}}');
  fs.writeFileSync(path.join(home, 'plugins', 'mine', 'plugin.yaml'), 'name: mine\n');
  fs.writeFileSync(path.join(home, 'memories', 'MEMORY.md'), 'private');
  fs.writeFileSync(path.join(home, 'skills', 'security', 'sec', 'SKILL.md'), '---\nname: sec\n---\nCheck.\n');
  return { dir, home, files: () => Object.fromEntries(['config.yaml', '.env', 'auth.json'].map((f) => [f, fs.readFileSync(path.join(home, f), 'utf8')])) };
}

// A stand-in for hermes: reports what it sees of its home, env and arguments, and answers with JSON
const REPORTER = (extra = '') => `const fs = require('fs'); const path = require('path');
const h = process.env.HERMES_HOME;
const read = (f) => { try { return fs.readFileSync(path.join(h, f), 'utf8'); } catch (e) { return null; } };
const write = (f) => { try { fs.writeFileSync(path.join(h, f), 'x'); return true; } catch { return false; } };
const query = fs.readFileSync(process.argv[process.argv.indexOf('--query-file') + 1], 'utf8');
const seen = { done: true, mode: (fs.statSync(h).mode & 0o777).toString(8), config: read('config.yaml'), env: read('.env'), auth: read('auth.json'),
  plugins: fs.existsSync(path.join(h, 'plugins', 'mine', 'plugin.yaml')), skill: (read(path.join('skills', 'docket', 'sec', 'SKILL.md')) || '').includes('Check.'),
  skillWritable: write(path.join('skills', 'docket', 'sec', 'SKILL.md')),
  keys: Object.keys(process.env).filter((k) => /KEY|TOKEN/.test(k) && !/^GIT_/.test(k)).sort(), boxKey: process.env.BOX_KEY || null, proxy: process.env.HTTPS_PROXY || null,
  query: query.slice(0, 20), args: process.argv.slice(2) };
${extra}
console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
console.log(JSON.stringify({ type: 'result', exit_code: 0, text: 'thinking... ' + JSON.stringify(seen) }));`;
const SCHEMA = { type: 'object', properties: { done: { type: 'boolean' } } };

test('runHermes: the user\'s own Hermes in a fresh 0700 home: their config without MCP servers and platforms, their credentials and plugins, only their provider\'s key; nothing of theirs changes', async (t) => {
  const { dir, home, files } = userHermesHome(t);
  const before = files();
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, REPORTER());
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const runs = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length;
  const res = await runHermes({ hermes: { bin, home, runs: path.join(dir, 'records'), effort: 'low' }, kind: 'compose', prompt: '/sec look', ws: { cwd: work }, schema: SCHEMA,
    skillsDir: path.join(home, 'skills'), dataDir: path.join(dir, 'data'), fence: false, network: { domains: ['registry.npmjs.org'] } });
  assert.equal(res.ok, true, res.error);
  const seen = res.structured;
  if (process.platform !== 'win32') assert.equal(seen.mode, '700');
  // The config is the user's, without their MCP servers and messaging platforms
  assert.ok(seen.config.includes('provider: custom:box') && seen.config.includes('plugins:'), seen.config);
  assert.ok(!seen.config.includes('mcp_servers') && !seen.config.includes('gateway') && !seen.config.includes('discord'), seen.config);
  // Credentials and plugins as the user has them; no .env, and of its keys only the provider's
  assert.equal(seen.auth, before['auth.json']);
  assert.equal(seen.plugins, true);
  assert.equal(seen.env, null);
  assert.deepEqual([seen.keys, seen.boxKey], [['BOX_KEY'], 'box-key']);
  assert.equal(seen.skill, true);
  // Without the sandbox there is no proxy: nothing is held back anyway
  assert.equal(seen.proxy, null);
  assert.equal(seen.query, '/sec look\n\nAnswer wi');
  for (const a of ['--ignore-rules', '--quiet', '--source']) assert.ok(seen.args.includes(a), a);
  for (const a of ['--ignore-user-config', '--provider', '--base-url', '-m', '-s', '--yolo']) assert.ok(!seen.args.includes(a), a);
  assert.deepEqual(seen.args.slice(seen.args.indexOf('-t'), seen.args.indexOf('-t') + 4), ['-t', 'skills,no_mcp', '--max-turns', '4']);
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--reasoning'), seen.args.indexOf('--reasoning') + 2), ['--reasoning', 'low']);
  // The record has the config's model; the run's home is gone; the user's files are as they were
  const [record] = fs.readdirSync(path.join(dir, 'records'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'records', record), 'utf8').split('\n')[0]).model, 'local-llm');
  assert.equal(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length, runs);
  assert.deepEqual(files(), before);
  assert.ok(fs.existsSync(path.join(home, 'plugins', 'mine', 'plugin.yaml')));
});

test('runHermes: a step\'s own model goes as -m; the override kept from older settings as a model server on this PC', async (t) => {
  const { dir, home } = userHermesHome(t);
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, REPORTER());
  const run = (hermes, stepModel = '') => runHermes({ hermes: { bin, home, runs: path.join(dir, 'records'), ...hermes }, stepModel, kind: 'read', prompt: 'hi', ws: { cwd: dir }, schema: SCHEMA, dataDir: path.join(dir, 'data'), fence: false });
  const step = (await run({}, 'qwen3')).structured.args;
  assert.deepEqual(step.slice(step.indexOf('-m'), step.indexOf('-m') + 2), ['-m', 'qwen3']);
  assert.ok(!step.includes('--provider'));
  const kept = (await run({ baseUrl: 'http://127.0.0.1:9000', model: 'old' })).structured.args;
  assert.deepEqual(kept.slice(kept.indexOf('--provider'), kept.indexOf('--provider') + 6), ['--provider', 'custom', '--base-url', 'http://127.0.0.1:9000/v1', '-m', 'old']);
  assert.deepEqual((await run({})).structured.args.slice(-4), ['-t', 'file,terminal,skills,no_mcp', '--max-turns', '40']);
});

test('runHermes: where a run connects can\'t be told: refused in the sandbox before anything starts, run as it is without it', async (t) => {
  const { dir, home } = userHermesHome(t, 'model:\n  default: m\n');
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, `${REPORTER()}\nfs.writeFileSync(${JSON.stringify(path.join(dir, 'started'))}, '');`);
  const run = (fence) => runHermes({ hermes: { bin, home, runs: path.join(dir, 'records') }, kind: 'compose', prompt: 'hi', ws: { cwd: dir }, schema: SCHEMA, dataDir: path.join(dir, 'data'), fence });
  const fenced = await run(true);
  assert.equal(fenced.ok, false);
  assert.match(fenced.error, /provider: auto/);
  assert.equal(fs.existsSync(path.join(dir, 'started')), false);
  const unfenced = await run(false);
  assert.equal(unfenced.ok, true, unfenced.error);
  assert.equal(fs.existsSync(path.join(dir, 'started')), true);
});

test('runHermes: without the sandbox, the gateway Hermes started in the run\'s home is stopped with the run, and the home goes', async (t) => {
  const { dir, home } = userHermesHome(t);
  const bin = path.join(dir, 'fake-hermes.js');
  // Hermes starts its gateway apart from itself (detached), in its home, and ends: the gateway would stay
  fs.writeFileSync(bin, REPORTER(`const { spawn } = require('child_process');
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', cwd: h });
g.unref();
fs.writeFileSync(path.join(h, 'gateway.pid'), JSON.stringify({ pid: g.pid, kind: 'hermes-gateway', hermes_home: h }));
seen.gateway = g.pid;`));
  const res = await runHermes({ hermes: { bin, home, runs: path.join(dir, 'records') }, kind: 'compose', prompt: 'hi', ws: { cwd: dir }, schema: SCHEMA, dataDir: path.join(dir, 'data'), fence: false });
  assert.equal(res.ok, true, res.error);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(res.structured.gateway); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(res.structured.gateway), false);
});

test('runHermes: without the sandbox the same run, with the browser for Playwright the settings give runs; no proxy', async (t) => {
  const { dir, home } = userHermesHome(t);
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, `const answer = JSON.stringify({ done: true, browser: process.env.PW_TEST_CONNECT_WS_ENDPOINT || null, proxy: Boolean(process.env.HTTPS_PROXY) });
console.log(JSON.stringify({ type: 'result', exit_code: 0, text: answer }));`);
  const res = await runHermes({ hermes: { bin, home, runs: path.join(dir, 'records') }, kind: 'read', prompt: 'hi', ws: { cwd: dir }, fence: false,
    network: { localhost: true, domains: ['registry.npmjs.org'], browser: 'ws://127.0.0.1:9/token' }, schema: SCHEMA, dataDir: path.join(dir, 'data') });
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(res.structured, { done: true, browser: 'ws://127.0.0.1:9/token', proxy: false });
});

test('deniedForRun: of the user\'s Hermes a run reads its credentials, plugins and install; not .env, the rest, or other Hermes homes', (t) => {
  const { dir, home } = userHermesHome(t);
  const denied = deniedForRun(path.join(dir, 'data'), home, null, { HERMES_HOME: path.join(dir, 'other') }).map((p) => jail.real(p));
  const real = (f) => jail.real(path.join(home, f));
  for (const f of ['.env', 'config.yaml', 'sessions', 'memories', 'skills']) assert.ok(denied.includes(real(f)), f);
  for (const f of ['auth.json', 'plugins']) assert.ok(!denied.includes(real(f)), f);
  assert.ok(denied.includes(jail.real(path.join(dir, 'other'))));
  assert.ok(denied.includes(jail.real(path.join(dir, 'data'))));
});

test('runHermes: in the sandbox the user\'s config, credentials and plugins are read-only, the rest of their Hermes can\'t be read, and the record is kept', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async (t) => {
  const { dir, home, files } = userHermesHome(t);
  const before = files();
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, REPORTER(`seen.authWritable = (() => { try { fs.writeFileSync(fs.realpathSync(path.join(h, 'auth.json')), 'x'); return true; } catch { return false; } })();
seen.memory = (() => { try { return fs.readFileSync(${JSON.stringify(path.join(home, 'memories', 'MEMORY.md'))}, 'utf8'); } catch { return null; } })();
seen.dotenv = (() => { try { return fs.readFileSync(${JSON.stringify(path.join(home, '.env'))}, 'utf8'); } catch { return null; } })();
seen.recordReadable = (() => { try { return fs.readdirSync(${JSON.stringify(path.join(dir, 'records'))}).length > 0; } catch { return false; } })();`));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const res = await runHermes({ hermes: { bin, home, runs: path.join(dir, 'records') }, kind: 'compose', prompt: '/sec look', ws: { cwd: work }, schema: SCHEMA,
    skillsDir: path.join(home, 'skills'), dataDir: path.join(dir, 'data') });
  assert.equal(res.ok, true, res.error);
  const seen = res.structured;
  assert.equal(seen.mode, '700');
  assert.equal(seen.auth, before['auth.json']);
  assert.equal(seen.plugins, true);
  assert.deepEqual([seen.authWritable, seen.skillWritable, seen.skill], [false, false, true]);
  assert.deepEqual([seen.memory, seen.dotenv, seen.env, seen.recordReadable], [null, null, null, false]);
  assert.deepEqual(seen.keys, ['BOX_KEY']);
  assert.deepEqual(files(), before);
  const [record] = fs.readdirSync(path.join(dir, 'records'));
  const events = fs.readFileSync(path.join(dir, 'records', record), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => e.type), ['docket-run', 'system', 'result']);
  assert.deepEqual(events[0].skills, ['sec']);
});

test('sanitizeConfig: the AI is Claude Code, OpenCode or Hermes; an override kept for Hermes is a model server on this PC; added hosts are host or host:port', () => {
  assert.deepEqual(sanitizeConfig({ agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' }), { agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' });
  assert.deepEqual(sanitizeConfig({ agent: 'gpt', hermesBaseUrl: 'http://example.com:8080', hermesEffort: 'max', hermesBin: 'a\nb' }), {});
  assert.deepEqual(sanitizeConfig({ hermesBaseUrl: '' }), { hermesBaseUrl: '' });
  assert.deepEqual(sanitizeConfig({ hermesHome: ' ~/hermes/ ' }), { hermesHome: '~/hermes' });
  assert.deepEqual(sanitizeConfig({ hermesHome: '' }), { hermesHome: '' });
  assert.deepEqual(sanitizeConfig({ hermesHome: 'relative' }), {});
  assert.deepEqual(sanitizeConfig({ hermesHosts: [' LLM.corp.example:8443 ', 'http://x', 'a b', 7, 'llm.corp.example:8443'], hermesMoved: 'kept' }), { hermesHosts: ['llm.corp.example:8443'] });
});
