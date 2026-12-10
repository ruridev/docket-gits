'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createLiveRuns, startOf, killTree } = require('./liveruns');

const tmpFile = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-liveruns-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'live-runs.json');
};

test('liveRuns: a run is listed while it runs and gone once it ended', (t) => {
  const file = tmpFile(t);
  const runs = createLiveRuns(file, { now: () => 1000 });
  runs.add(11, 'req-a-code');
  runs.add(12, 'req-b-plan');
  runs.remove(11);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ pid: 12, at: 1000, log: 'req-b-plan' }]);
});

test('liveRuns: reap stops the runs left behind, but not a process that took a left PID later, and empties the list', (t) => {
  const file = tmpFile(t);
  const killed = [];
  const starts = { 21: 5000, 22: 5000 + 60 * 60 * 1000 };
  const runs = createLiveRuns(file, { now: () => 5000, start: (pid) => starts[pid] ?? null, kill: (pid) => killed.push(pid) });
  runs.add(21, 'left');
  runs.add(22, 'pid reused');
  runs.add(23, 'gone');
  assert.deepEqual(runs.reap().stopped.map((r) => r.pid), [21]);
  assert.deepEqual(killed, [21]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
});

test('liveRuns: reap keeps the runs that can be taken up, listed with what taking them up needs, and stops the rest', (t) => {
  const file = tmpFile(t);
  const killed = [];
  const runs = createLiveRuns(file, { now: () => 5000, start: () => 5000, kill: (pid) => killed.push(pid) });
  runs.add(31, 'req-a-code', { resumable: true, take: { flow: 'a' } });
  runs.add(32, 'req-b-plan', { resumable: false });
  const { kept, stopped } = runs.reap((r) => r.resumable === true);
  assert.deepEqual(kept.map((r) => [r.pid, r.take.flow]), [[31, 'a']]);
  assert.deepEqual(stopped.map((r) => r.pid), [32]);
  assert.deepEqual(killed, [32]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((r) => r.pid), [31]);
  // Not taken up after all: stopped and gone from the list
  runs.stop(31);
  assert.deepEqual(killed, [32, 31]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
});

test('liveRuns: no file or a broken one is an empty list', (t) => {
  const file = tmpFile(t);
  const runs = createLiveRuns(file, { start: () => { throw new Error('not called'); } });
  assert.deepEqual(runs.reap(), { kept: [], stopped: [] });
  fs.writeFileSync(file, '{broken');
  assert.deepEqual(runs.reap(), { kept: [], stopped: [] });
});

test('killTree: stops a detached process together with the processes it started', { timeout: 60000 }, async (t) => {
  // A parent that starts a child and prints its PID, both waiting forever
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)";
  const parent = spawn(process.execPath, ['-e', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const childPid = await new Promise((resolve) => parent.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
  t.after(() => { for (const pid of [parent.pid, childPid]) try { process.kill(pid); } catch {} });
  const started = startOf(parent.pid);
  assert.ok(started !== null && Math.abs(started - Date.now()) < 60000, 'the start of a running process is known');
  killTree(parent.pid);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && (alive(parent.pid) || alive(childPid)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(!alive(parent.pid), 'the run is stopped');
  assert.ok(!alive(childPid), 'what it started is stopped');
  assert.equal(startOf(parent.pid), null);
});
