'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { follow, waitGone, takeUp } = require('./runfollow');
const opencode = require('./opencode');
const hermes = require('./hermes');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-follow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('follow: passes on what is added to a file, and what came last when stopped', (t) => {
  const file = path.join(tmp(t), 'run.out');
  fs.writeFileSync(file, 'old');
  const seen = [];
  const f = follow(file, (c) => seen.push(String(c)), { offset: 3, everyMs: 60 * 60 * 1000 });
  fs.appendFileSync(file, 'new');
  f.stop();
  assert.deepEqual(seen, ['new']);
});

test('waitGone: gone once the process has ended; late at the deadline with it still running', async () => {
  let up = 2;
  assert.equal(await waitGone(1, { everyMs: 1, isAlive: () => up-- > 0 }), 'gone');
  assert.equal(await waitGone(1, { everyMs: 1, deadline: 5, now: () => 10, isAlive: () => true }), 'late');
});

test('takeUp: the rest of the output goes into the record, the run folder goes, and its answer is read from the files', async (t) => {
  const dir = tmp(t);
  const logBase = path.join(dir, 'req-a-code-1');
  const record = path.join(dir, 'record.jsonl');
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(runDir);
  fs.writeFileSync(`${logBase}.out`, 'one\ntwo\n');
  fs.writeFileSync(`${logBase}.err`, 'warn');
  // The earlier server had put the first line in the record
  fs.writeFileSync(record, '{"type":"docket-run"}\none\n');
  const killed = [];
  // Its launcher wrote how it ended (detach.js)
  fs.writeFileSync(`${logBase}.exit`, '{"code":0}');
  const res = await takeUp({ pid: 7, logBase, record, runDir }, { kill: (p) => killed.push(p), wait: async () => 'gone', exitWaitMs: 1, outcome: (out, err, code) => ({ out, err, code }) });
  assert.deepEqual(res, { out: 'one\ntwo\n', err: 'warn', code: 0 });
  fs.rmSync(`${logBase}.exit`);
  assert.equal((await takeUp({ pid: 7, logBase }, { kill: () => {}, wait: async () => 'gone', exitWaitMs: 1, outcome: (o, e, code) => code })), null);
  assert.equal(fs.readFileSync(record, 'utf8'), '{"type":"docket-run"}\none\ntwo\n');
  assert.equal(fs.existsSync(runDir), false);
  assert.deepEqual(killed, []);
  // Still running at its deadline: stopped, and no answer
  const late = await takeUp({ pid: 8, logBase }, { kill: (p) => killed.push(p), wait: async () => 'late', outcome: () => assert.fail('no answer') });
  assert.deepEqual(late, { late: true });
  assert.deepEqual(killed, [8]);
});

test('a run taken up counts as ended well only when it finished its answer (its exit code is not known)', () => {
  const ev = (o) => JSON.stringify(o);
  const said = ev({ type: 'text', part: { text: 'Done <x>{}</x>' } });
  const stop = ev({ type: 'step_finish', part: { reason: 'stop' } });
  const tools = ev({ type: 'step_finish', part: { reason: 'tool-calls' } });
  assert.equal(opencode.outcome(`${said}\n${stop}\n`, '', null, null).ok, true);
  const cut = opencode.outcome(`${said}\n${tools}\n`, '', null, null);
  assert.equal(cut.ok, false);
  assert.match(cut.error, /before it finished/);
  // Hermes reports its end in a result event
  assert.equal(hermes.outcome(`${ev({ type: 'result', text: 'ok', exit_code: 0 })}\n`, '', null, null).ok, true);
  assert.equal(hermes.outcome(`${ev({ type: 'text', text: 'half' })}\n`, '', null, null).ok, false);
  assert.equal(hermes.outcome(`${ev({ type: 'result', text: 'no', exit_code: 2 })}\n`, '', null, null).ok, false);
});
