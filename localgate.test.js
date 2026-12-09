'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGate, usesLocalModel, limitOf, minFreeOf } = require('./localgate');

const tick = () => new Promise((r) => setImmediate(r));
// A gate with settings and memory the test changes, and a timer it fires by hand
function gateWith({ limit = 1, minFree = 0, free = 16 } = {}) {
  const s = { limit, minFree, free, timers: [], changes: 0 };
  s.gate = createGate({
    limit: () => s.limit,
    minFreeGB: () => s.minFree,
    freeGB: async () => s.free,
    onChange: () => { s.changes++; },
    later: (fn) => { s.timers.push(fn); return fn; },
    cancelLater: (fn) => { s.timers = s.timers.filter((t) => t !== fn); },
  });
  s.fire = async () => {
    const due = s.timers.splice(0);
    for (const fn of due) fn();
    await tick();
  };
  return s;
}

test('local gate: only Hermes and OpenCode runs use a local model', () => {
  assert.equal(usesLocalModel('hermes'), true);
  assert.equal(usesLocalModel('opencode'), true);
  assert.equal(usesLocalModel('claude'), false);
  assert.equal(usesLocalModel(undefined), false);
});

test('local gate: settings that are empty or out of range still let one run start', () => {
  assert.equal(limitOf(0), 1);
  assert.equal(limitOf(''), 1);
  assert.equal(limitOf(3.7), 3);
  assert.equal(minFreeOf(-2), 0);
  assert.equal(minFreeOf('x'), 0);
  assert.equal(minFreeOf(4), 4);
});

test('local gate: runs past the limit wait in order across workspaces and start as places free up', async () => {
  const s = gateWith({ limit: 1 });
  const order = [];
  const reasons = [];
  const first = await s.gate.acquire({ who: { ws: 'work', key: 'a' } });
  assert.equal(s.gate.full(), true);
  const second = s.gate.acquire({ who: { ws: 'home', key: 'b' }, onWait: (r) => reasons.push(r) }).then((rel) => { order.push('b'); return rel; });
  const third = s.gate.acquire({ who: { ws: 'work', key: 'c' } }).then((rel) => { order.push('c'); return rel; });
  await tick();
  assert.deepEqual(order, []);
  assert.deepEqual(reasons.at(-1), { kind: 'local', limit: 1 });
  assert.deepEqual(s.gate.waits().map((w) => `${w.ws}:${w.key}`), ['home:b', 'work:c']);
  first();
  const releaseB = await second;
  assert.deepEqual(order, ['b']);
  assert.equal(s.changes, 1);
  releaseB();
  // Releasing twice gives back one place only
  releaseB();
  (await third)();
  assert.deepEqual(order, ['b', 'c']);
  assert.equal(s.gate.active, 0);
  assert.equal(s.gate.full(), false);
});

test('local gate: a higher limit lets that many run at once', async () => {
  const s = gateWith({ limit: 2 });
  const a = await s.gate.acquire();
  const b = await s.gate.acquire();
  assert.equal(s.gate.active, 2);
  let started = false;
  s.gate.acquire().then(() => { started = true; });
  await tick();
  assert.equal(started, false);
  // Raising the setting takes effect at the next release or new arrival
  s.limit = 3;
  a();
  await tick();
  assert.equal(started, true);
  b();
});

test('local gate: a run waits while free memory is under the setting, says so, and starts once there is enough', async () => {
  const s = gateWith({ minFree: 4, free: 1.5 });
  const seen = [];
  let release = null;
  s.gate.acquire({ who: { ws: 'w', key: 'k' }, onWait: (r) => seen.push(r) }).then((r) => { release = r; });
  await tick();
  assert.equal(release, null);
  assert.deepEqual(seen.at(-1), { kind: 'memory', free: 1.5, need: 4 });
  assert.deepEqual(s.gate.waits(), [{ ws: 'w', key: 'k', reason: { kind: 'memory', free: 1.5, need: 4 } }]);
  assert.equal(s.timers.length, 1);
  // Still short at the next look: it keeps waiting with one timer
  await s.fire();
  assert.equal(release, null);
  assert.equal(s.timers.length, 1);
  s.free = 6;
  await s.fire();
  assert.equal(typeof release, 'function');
  assert.deepEqual(s.gate.reason(), { kind: 'local', limit: 1 });
  release();
});

test('local gate: with the memory check off (0) a run starts whatever the memory', async () => {
  const s = gateWith({ minFree: 0, free: 0.1 });
  const release = await s.gate.acquire();
  assert.equal(typeof release, 'function');
  release();
});

test('local gate: a run cancelled while it waits gives up its turn and never starts', async () => {
  const s = gateWith({ limit: 1 });
  const first = await s.gate.acquire();
  let cancelled = false;
  const waited = s.gate.acquire({ who: { ws: 'w', key: 'gone' }, cancelled: () => cancelled });
  let next = false;
  s.gate.acquire({ who: { ws: 'w', key: 'next' } }).then(() => { next = true; });
  cancelled = true;
  assert.deepEqual(s.gate.waits().map((w) => w.key), ['next']);
  first();
  assert.equal(await waited, null);
  await tick();
  assert.equal(next, true);
});
