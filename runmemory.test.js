'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRunMemory, listProcesses, parseList, treeBytes, estimateOf, DEFAULT_GB } = require('./runmemory');

const GB = 1024 ** 3;

test('run memory: a run is its process and everything under it, and nothing else', () => {
  const rows = [[1, 0, 9 * GB], [10, 1, 1 * GB], [11, 10, 2 * GB], [12, 11, 0.5 * GB], [20, 1, 4 * GB]];
  assert.equal(treeBytes(rows, 10), 3.5 * GB);
  assert.equal(treeBytes(rows, 12), 0.5 * GB);
  assert.equal(treeBytes(rows, 99), 0);
  // A process listed as its own parent doesn't loop
  assert.equal(treeBytes([[5, 5, GB]], 5), GB);
});

test('run memory: ps sizes are KB, Windows sizes bytes; lines that are not numbers are skipped', () => {
  assert.deepEqual(parseList('  10   1  2048\nbad line\n11 10 1\n', 1024), [[10, 1, 2048 * 1024], [11, 10, 1024]]);
  assert.deepEqual(parseList('10 1 5000\r\n', 1), [[10, 1, 5000]]);
});

test('run memory: the estimate is the default until three runs were measured, then what three in four took at most', () => {
  assert.equal(estimateOf([]), DEFAULT_GB);
  assert.equal(estimateOf([3, 3]), DEFAULT_GB);
  assert.equal(estimateOf([0.4, 0.5, 2.6]), 2.6);
  assert.equal(estimateOf([0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 5]), 0.8);
  assert.equal(estimateOf([0.01, 0.01, 0.01]), 0.1);
});

test('run memory: each run keeps the most its tree held, saved for the next start of the server', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-mem-')), 'run-memory.json');
  let rows = [];
  let timers = 0;
  const make = () => createRunMemory({ file, list: async () => rows, every: () => (timers++, {}), stop: () => timers-- });
  const m = make();
  m.watch(10);
  m.watch(10);
  m.watch(20);
  assert.equal(timers, 1, 'one timer for every run');
  rows = [[10, 1, 0.5 * GB], [11, 10, 1 * GB], [20, 1, 0.2 * GB]];
  await m.sample();
  rows = [[10, 1, 0.5 * GB], [20, 1, 0.3 * GB]];
  await m.sample();
  m.done(10);
  m.done(20);
  assert.equal(timers, 0, 'the timer stops with the last run');
  // Too short to be sampled: nothing kept
  m.watch(30);
  m.done(30);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { peaks: [1.5, 0.3] });
  assert.equal(m.estimateGB(), DEFAULT_GB);
  assert.equal(m.measured(), 0);
  m.watch(40);
  rows = [[40, 1, 0.8 * GB]];
  await m.sample();
  m.done(40);
  assert.equal(m.estimateGB(), 1.5);
  assert.equal(m.measured(), 3);
  // A restarted server reads the runs measured before
  assert.equal(make().estimateGB(), 1.5);
});

test('run memory: the PC\'s process list holds this process with its memory', async () => {
  const rows = await listProcesses();
  assert.ok(treeBytes(rows, process.pid) > 1024 * 1024);
});
