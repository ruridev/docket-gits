'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STATES, DEFAULT_LANES, stateOf, lanesOf, cleanLanes } = require('./lanes');

test('DEFAULT_LANES: every state of each board is in exactly one lane', () => {
  for (const view of Object.keys(STATES)) {
    assert.deepEqual(DEFAULT_LANES[view].flatMap((l) => l.states).sort(), [...STATES[view]].sort());
  }
});

test('stateOf: my pull requests with comments waiting for an answer are pending', () => {
  assert.equal(stateOf('receive', { status: 'idle', pending: 2 }), 'pending');
  assert.equal(stateOf('receive', { status: 'idle', pending: 0 }), 'idle');
  assert.equal(stateOf('review', { status: 'reviewed', pending: 2 }), 'reviewed');
});

test('cleanLanes: lanes can be added, removed, renamed and given any states, as long as no card is left off', () => {
  const review = [
    { id: 'todo', name: ' To do ', states: ['requested', 'queued'] },
    { id: 'ai', name: 'AI', states: ['reviewing'] },
    { id: 'check', name: 'Check', states: ['reviewed', 'posting', 'commented'] },
  ];
  assert.deepEqual(cleanLanes({ review }).review[0], { id: 'todo', name: 'To do', states: ['requested', 'queued'] });
  // A state in no lane, or in two, is refused
  assert.equal(cleanLanes({ review: review.slice(1) }), null);
  assert.equal(cleanLanes({ review: [...review, { id: 'x', name: '', states: ['reviewing'] }] }), null);
  // Unknown states and views, duplicate or odd ids, long names
  assert.equal(cleanLanes({ review: [...review.slice(0, 2), { id: 'check', name: '', states: ['reviewed', 'posting', 'commented', 'merged'] }] }), null);
  assert.equal(cleanLanes({ other: review }), null);
  assert.equal(cleanLanes({ review: [{ ...review[0], id: 'ai' }, ...review.slice(1)] }), null);
  assert.equal(cleanLanes({ review: [{ ...review[0], id: '../x' }, ...review.slice(1)] }), null);
  assert.equal(cleanLanes({ review: [{ ...review[0], name: 'x'.repeat(41) }, ...review.slice(1)] }), null);
  assert.equal(cleanLanes([]), null);
  // An empty lane is fine (cards can be moved there by hand)
  assert.ok(cleanLanes({ review: [...review, { id: 'later', name: 'Later', states: [] }] }));
});

test('lanesOf: saved lanes that are not valid give the defaults', () => {
  assert.equal(lanesOf({}, 'review'), DEFAULT_LANES.review);
  assert.equal(lanesOf({ review: [{ id: 'a', name: '', states: ['requested'] }] }, 'review'), DEFAULT_LANES.review);
  const one = [{ id: 'all', name: 'All', states: STATES.receive }];
  assert.deepEqual(lanesOf({ receive: one }, 'receive'), one);
});
