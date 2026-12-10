'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const jail = require('./jail');
const { localBase, portOf, listModels, jsonIn, hermesHome, recordsDir, openRecord, streamResult, listSkills, skillOf, runHermes, userHermes } = require('./hermes');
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

test('listModels: reads the list as localhost, with which models are loaded; never asks for more', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.host]);
    if (req.headers.host !== `localhost:${server.address().port}`) return res.writeHead(403).end();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'big', status: { value: 'unloaded' } }, { id: 'small', status: { value: 'loaded' } }, { id: 'plain' }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const models = await listModels(`http://127.0.0.1:${server.address().port}/v1`);
  assert.deepEqual(models, [{ id: 'big', loaded: false }, { id: 'small', loaded: true }, { id: 'plain', loaded: true }]);
  assert.deepEqual(seen, [['GET', '/v1/models', `localhost:${server.address().port}`]]);
  await assert.rejects(listModels('http://10.0.0.1:8080'), /on this PC/);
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

test('hermesHome: the setting, else Hermes\' own rule: HERMES_HOME, else %LOCALAPPDATA%\\hermes on Windows, ~/.hermes elsewhere', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-home-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const local = path.join(home, 'Local');
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.equal(hermesHome('~/my-hermes', { HERMES_HOME: '/srv/h' }, home, platform), path.join(home, 'my-hermes'));
    assert.equal(hermesHome('', { HERMES_HOME: path.join(home, 'h'), LOCALAPPDATA: local }, home, platform), path.join(home, 'h'));
  }
  // Whether a folder exists doesn't matter: a ~/.hermes holding only logs doesn't win on Windows
  fs.mkdirSync(path.join(home, '.hermes'));
  assert.equal(hermesHome('', { LOCALAPPDATA: local }, home, 'win32'), path.join(local, 'hermes'));
  assert.equal(hermesHome('', { LOCALAPPDATA: ' ' }, home, 'win32'), path.join(home, 'AppData', 'Local', 'hermes'));
  assert.equal(hermesHome('', { LOCALAPPDATA: local, HERMES_HOME: ' ' }, home, 'linux'), path.join(home, '.hermes'));
  assert.equal(hermesHome('', {}, path.join(home, 'none'), 'darwin'), path.join(home, 'none', '.hermes'));
  // A setting that isn't a usable path is not used
  assert.equal(hermesHome('relative', {}, home, 'linux'), path.join(home, '.hermes'));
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

test('runHermes: without an OS sandbox Hermes is not run at all', { skip: jail.available() && 'this machine has an OS sandbox' }, async () => {
  const res = await runHermes({ hermes: { baseUrl: 'http://127.0.0.1:8080', model: 'm' }, prompt: 'hi', ws: { cwd: os.tmpdir() } });
  assert.equal(res.ok, false);
  assert.match(res.error, /only inside an OS sandbox/);
});

test('runHermes: a fresh 0700 home without .env, the skill read-only, the answer\'s JSON, the home removed and the record kept', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-')));
  // A stand-in for hermes: reports what it sees and answers with JSON
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, `const fs = require('fs'); const path = require('path');
const h = process.env.HERMES_HOME; const skill = path.join(h, 'skills', 'docket', 'sec');
let skillWritable = true; try { fs.writeFileSync(path.join(skill, 'SKILL.md'), 'x'); } catch { skillWritable = false; }
const query = fs.readFileSync(process.argv[process.argv.indexOf('--query-file') + 1], 'utf8');
const answer = JSON.stringify({ done: true, mode: (fs.statSync(h).mode & 0o777).toString(8), env: fs.existsSync(path.join(h, '.env')), skillWritable, skill: fs.existsSync(path.join(skill, 'SKILL.md')) && fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8').includes('Check.'), query: query.slice(0, 20), args: process.argv.slice(2) });
// The record is open before the run starts; on Linux a denied folder shows up empty
let recordReadable = false; try { recordReadable = fs.readdirSync(path.join(${JSON.stringify(dir)}, 'records')).length > 0; } catch { /* denied */ }
console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
console.log(JSON.stringify({ type: 'text', text: 'thinking... ' }));
console.log(JSON.stringify({ type: 'result', exit_code: 0, text: 'thinking... ' + answer.slice(0, -1) + ', "recordReadable": ' + recordReadable + '}' }));`);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  // The user's Hermes skills folder, and a skill of the same name in the worktree that is not used
  const skills = path.join(dir, 'user-hermes', 'skills');
  fs.mkdirSync(path.join(skills, 'security', 'sec'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'security', 'sec', 'SKILL.md'), '---\nname: sec\n---\nCheck.\n');
  fs.mkdirSync(path.join(work, '.claude', 'skills', 'sec'), { recursive: true });
  fs.writeFileSync(path.join(work, '.claude', 'skills', 'sec', 'SKILL.md'), '---\nname: sec\n---\nFrom the pull request.\n');
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length;
  const records = path.join(dir, 'records');
  fs.mkdirSync(records);
  const res = await runHermes({ hermes: { bin, baseUrl: 'http://127.0.0.1:8080', model: 'm', effort: 'low', runs: records }, meta: { repo: 'acme/api', number: 3 }, kind: 'compose', prompt: '/sec look', ws: { cwd: work },
    schema: { type: 'object', properties: { done: { type: 'boolean' } } }, skillsDir: skills, dataDir: path.join(dir, 'data') });
  assert.equal(res.ok, true, res.error);
  const seen = res.structured;
  assert.equal(seen.mode, '700');
  assert.equal(seen.env, false);
  assert.equal(seen.skill, true);
  assert.equal(seen.skillWritable, false);
  assert.equal(seen.query, '/sec look\n\nAnswer wi');
  for (const a of ['--ignore-user-config', '--ignore-rules', '--quiet']) assert.ok(seen.args.includes(a), a);
  assert.deepEqual(seen.args.slice(seen.args.indexOf('-t'), seen.args.indexOf('-t') + 4), ['-t', 'skills', '--max-turns', '4']);
  assert.ok(seen.args.includes('--reasoning') && !seen.args.includes('--yolo') && !seen.args.includes('-s'));
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--format'), seen.args.indexOf('--format') + 2), ['--format', 'stream-json']);
  // The record outlives the run's home, and the run could not read it
  assert.equal(seen.recordReadable, false);
  const [record] = fs.readdirSync(records);
  const events = fs.readFileSync(path.join(records, record), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => e.type), ['docket-run', 'system', 'text', 'result']);
  assert.deepEqual(events[0].skills, ['sec']);
  assert.ok(events[0].prompt.startsWith(seen.query) && events[0].prompt.includes('JSON schema'), events[0].prompt);
  assert.equal(events[0].meta.repo, 'acme/api');
  assert.equal(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length, before);
});

test('runHermes: without the sandbox the same run, with the browser for Playwright the settings give runs; no proxy', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, `const answer = JSON.stringify({ done: true, browser: process.env.PW_TEST_CONNECT_WS_ENDPOINT || null, proxy: Boolean(process.env.HTTPS_PROXY) });
console.log(JSON.stringify({ type: 'result', exit_code: 0, text: answer }));`);
  const res = await runHermes({ hermes: { bin, baseUrl: 'http://127.0.0.1:8080', model: 'm', runs: path.join(dir, 'records') }, kind: 'read', prompt: 'hi', ws: { cwd: dir }, fence: false,
    network: { localhost: true, domains: ['registry.npmjs.org'], browser: 'ws://127.0.0.1:9/token' }, schema: { type: 'object', properties: { done: { type: 'boolean' } } }, dataDir: path.join(dir, 'data') });
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(res.structured, { done: true, browser: 'ws://127.0.0.1:9/token', proxy: false });
});

test('sanitizeConfig: the AI is Claude Code or Hermes; Hermes calls only a model server on this PC', () => {
  assert.deepEqual(sanitizeConfig({ agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' }), { agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' });
  assert.deepEqual(sanitizeConfig({ agent: 'gpt', hermesBaseUrl: 'http://example.com:8080', hermesEffort: 'max', hermesBin: 'a\nb' }), {});
  assert.deepEqual(sanitizeConfig({ hermesBaseUrl: '' }), { hermesBaseUrl: '' });
  assert.deepEqual(sanitizeConfig({ hermesHome: ' ~/hermes/ ' }), { hermesHome: '~/hermes' });
  assert.deepEqual(sanitizeConfig({ hermesHome: '' }), { hermesHome: '' });
  assert.deepEqual(sanitizeConfig({ hermesHome: 'relative' }), {});
});
