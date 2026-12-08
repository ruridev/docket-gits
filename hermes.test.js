'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const jail = require('./jail');
const { localBase, portOf, listModels, jsonIn, skillOf, runHermes, userHermes } = require('./hermes');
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

test('skillOf: a run that starts with /skill gets that skill from a working directory, nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-'));
  fs.mkdirSync(path.join(dir, '.claude', 'skills', 'be-review'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'skills', 'be-review', 'SKILL.md'), '---\nname: be-review\n---\n');
  assert.deepEqual(skillOf('/be-review 12\n\n---', ['', dir]), { name: 'be-review', dir: path.join(dir, '.claude', 'skills', 'be-review') });
  assert.equal(skillOf('/missing 12', [dir]), null);
  assert.equal(skillOf('Please review', [dir]), null);
  assert.equal(skillOf('/../../etc 1', [dir]), null);
});

test('userHermes: the user\'s own Hermes folders are what runs can never read', () => {
  assert.deepEqual(userHermes({ HERMES_HOME: '/srv/h', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }).slice(0, 2), ['~/.hermes', path.resolve('/srv/h')]);
});

test('runHermes: without an OS sandbox Hermes is not run at all', { skip: jail.available() && 'this machine has an OS sandbox' }, async () => {
  const res = await runHermes({ hermes: { baseUrl: 'http://127.0.0.1:8080', model: 'm' }, prompt: 'hi', ws: { cwd: os.tmpdir() } });
  assert.equal(res.ok, false);
  assert.match(res.error, /only inside an OS sandbox/);
});

test('runHermes: a fresh 0700 home without .env, the skill read-only, the answer\'s JSON, and the home removed', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hermes-')));
  // A stand-in for hermes: reports what it sees and answers with JSON
  const bin = path.join(dir, 'fake-hermes.js');
  fs.writeFileSync(bin, `const fs = require('fs'); const path = require('path');
const h = process.env.HERMES_HOME; const skill = path.join(h, 'skills', 'docket', 'sec');
let skillWritable = true; try { fs.writeFileSync(path.join(skill, 'SKILL.md'), 'x'); } catch { skillWritable = false; }
const query = fs.readFileSync(process.argv[process.argv.indexOf('--query-file') + 1], 'utf8');
console.log('thinking...');
console.log(JSON.stringify({ done: true, mode: (fs.statSync(h).mode & 0o777).toString(8), env: fs.existsSync(path.join(h, '.env')), skillWritable, skill: fs.existsSync(path.join(skill, 'SKILL.md')), query: query.slice(0, 20), args: process.argv.slice(2) }));`);
  const work = path.join(dir, 'work');
  fs.mkdirSync(path.join(work, '.claude', 'skills', 'sec'), { recursive: true });
  fs.writeFileSync(path.join(work, '.claude', 'skills', 'sec', 'SKILL.md'), '---\nname: sec\n---\nCheck.\n');
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length;
  const res = await runHermes({ hermes: { bin, baseUrl: 'http://127.0.0.1:8080', model: 'm', effort: 'low' }, kind: 'compose', prompt: '/sec look', ws: { cwd: work },
    schema: { type: 'object', properties: { done: { type: 'boolean' } } }, skillRoots: [work], dataDir: path.join(dir, 'data') });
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
  assert.equal(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('docket-gits-hermes-')).length, before);
});

test('sanitizeConfig: the AI is Claude Code or Hermes; Hermes calls only a model server on this PC', () => {
  assert.deepEqual(sanitizeConfig({ agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' }), { agent: 'hermes', hermesBaseUrl: 'http://127.0.0.1:8080', hermesEffort: 'low', hermesModel: 'qwen' });
  assert.deepEqual(sanitizeConfig({ agent: 'gpt', hermesBaseUrl: 'http://example.com:8080', hermesEffort: 'max', hermesBin: 'a\nb' }), {});
  assert.deepEqual(sanitizeConfig({ hermesBaseUrl: '' }), { hermesBaseUrl: '' });
});
