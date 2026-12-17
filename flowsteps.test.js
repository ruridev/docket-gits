'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const flowsteps = require('./flowsteps');
const layers = require('./layers');

const { DEFAULT_STEPS, cleanSteps, stepsOf, statesOf, lanesFor, stateOf } = flowsteps;
const ids = (list) => list.map((s) => s.id);
const without = (id) => DEFAULT_STEPS.filter((s) => s.id !== id);
// A list with step put right after the step after (the default list unless given)
const withStep = (step, after, list = DEFAULT_STEPS) => list.flatMap((s) => (s.id === after ? [s, step] : [s]));
// The default list with step id moved to right after the step after
const move = (id, after) => withStep({ id }, after, without(id));

test('the AI steps take and give what their slots in layers.js do', () => {
  for (const [kind, io] of Object.entries(flowsteps.AI)) {
    assert.equal(layers.SLOTS[kind].flow, 'requirements');
    assert.equal(layers.SLOTS[kind].input, io.input, kind);
    assert.equal(layers.SLOTS[kind].output, io.output, kind);
  }
});

test('the default list is the flow as docket-gits runs it, and keeps the chain', () => {
  assert.deepEqual(ids(DEFAULT_STEPS), ['plan', 'code', 'push', 'loop', 'verify', 'test', 'update', 'show', 'gate', 'merge', 'report']);
  assert.deepEqual(cleanSteps(DEFAULT_STEPS), { steps: DEFAULT_STEPS });
});

test('cleanSteps accepts added steps whose input an earlier step gives and whose output a later step takes', () => {
  const docs = { id: 'docs', slot: 'code', skill: 'write-docs', name: ' Docs ' };
  const api = { id: 'api-review', slot: 'loop', skill: 'docket-gits:step-loop' };
  const demo = { id: 'demo', slot: 'show', skill: 'record-demo' };
  const notes = { id: 'notes', slot: 'report', skill: 'release-notes' };
  // A second code step, a second review, a demo after the merge (the tested head is still there), release notes last
  const list = withStep(notes, 'report', withStep(demo, 'merge', withStep(api, 'loop', withStep(docs, 'code'))));
  assert.deepEqual(ids(list), ['plan', 'code', 'docs', 'push', 'loop', 'api-review', 'verify', 'test', 'update', 'show', 'gate', 'merge', 'demo', 'report', 'notes']);
  const r = cleanSteps(list);
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  assert.deepEqual(r.steps.find((s) => s.id === 'docs'), { id: 'docs', slot: 'code', skill: 'write-docs', name: 'Docs' });
  // An AI step of docket-gits' own can go, and come back elsewhere
  assert.equal(cleanSteps(without('loop')).error, undefined);
  assert.equal(cleanSteps(without('show')).error, undefined);
  assert.equal(cleanSteps(without('report')).error, undefined);
  assert.equal(cleanSteps(move('show', 'merge')).error, undefined);
});

test('cleanSteps refuses a step whose input no earlier step gives, or whose output no later step takes', () => {
  // No plan: the code step has no tickets
  assert.deepEqual(cleanSteps(without('plan')).error, { code: 'flowStepInput', params: { step: 'code', input: 'tickets' } });
  // No code: the plan's tickets go nowhere, and with no plan either there is nothing to push
  assert.deepEqual(cleanSteps(without('code')).error, { code: 'flowStepOutput', params: { step: 'plan', output: 'plan', taker: 'code' } });
  assert.deepEqual(cleanSteps(without('code').filter((x) => x.id !== 'plan')).error, { code: 'flowStepInput', params: { step: 'push', input: 'commits' } });
  // A review loop before the pull request exists
  assert.deepEqual(cleanSteps(move('loop', 'code')).error, { code: 'flowStepInput', params: { step: 'loop', input: 'flow-pull-request' } });
  // Showing the result before the head is tested and holds the latest base
  assert.deepEqual(cleanSteps(move('show', 'test')).error, { code: 'flowStepInput', params: { step: 'show', input: 'flow-head' } });
  // A report before the merge has no record of the flow
  assert.deepEqual(cleanSteps(move('report', 'gate')).error, { code: 'flowStepInput', params: { step: 'report', input: 'flow-record' } });
  // A review after the tests: what it finds would never go back to code
  assert.deepEqual(cleanSteps(move('loop', 'test')).error, { code: 'flowStepOutput', params: { step: 'loop', output: 'findings', taker: 'test' } });
  // A code step after the push: its commits would never be pushed (nor tested, nor gated)
  const late = withStep({ id: 'late', slot: 'code', skill: 'fix-more' }, 'update');
  assert.deepEqual(cleanSteps(late).error, { code: 'flowStepOutput', params: { step: 'late', output: 'code', taker: 'push' } });
  // A plan after the last code step
  const replan = withStep({ id: 'replan', slot: 'plan', skill: 'plan-again' }, 'code');
  assert.deepEqual(cleanSteps(replan).error, { code: 'flowStepOutput', params: { step: 'replan', output: 'plan', taker: 'code' } });
});

test('the server steps can not be removed, skipped or moved past each other', () => {
  for (const d of flowsteps.DEFENSE) assert.deepEqual(cleanSteps(without(d)).error, { code: 'flowStepMissing', params: { step: d } }, d);
  const swap = (a, b) => DEFAULT_STEPS.map((s) => (s.id === a ? { id: b } : s.id === b ? { id: a } : s));
  assert.deepEqual(cleanSteps(swap('gate', 'merge')).error, { code: 'flowStepFixed', params: { step: 'gate', other: 'merge' } });
  assert.deepEqual(cleanSteps(swap('test', 'update')).error, { code: 'flowStepFixed', params: { step: 'test', other: 'update' } });
  assert.deepEqual(cleanSteps(swap('push', 'merge')).error.code, 'flowStepFixed');
  // A server step can't be there twice, nor be dressed up as an added step
  assert.equal(cleanSteps([...DEFAULT_STEPS, { id: 'merge' }]).error.code, 'flowStepsShape');
  assert.deepEqual(cleanSteps(DEFAULT_STEPS.map((s) => (s.id === 'gate' ? { id: 'gate', slot: 'show', skill: 'x' } : s))).steps.find((s) => s.id === 'gate'), { id: 'gate' });
  assert.equal(cleanSteps([...without('gate'), { id: 'gate-2', slot: 'gate', skill: 'x' }]).error.code, 'flowStepsShape');
});

test('cleanSteps refuses lists it can not read', () => {
  for (const bad of [null, [], {}, 'plan', Array.from({ length: 25 }, (_, i) => ({ id: `s${i}`, slot: 'show', skill: 'x' }))]) assert.equal(cleanSteps(bad).error.code, 'flowStepsShape');
  assert.equal(cleanSteps(withStep({ id: '../x', slot: 'loop', skill: 'x' }, 'push')).error.code, 'flowStepsShape');
  assert.equal(cleanSteps(withStep({ id: 'x', slot: 'loop', skill: 'not a skill' }, 'push')).error.code, 'flowStepsShape');
  assert.equal(cleanSteps(withStep({ id: 'x', slot: 'review', skill: 'x' }, 'push')).error.code, 'flowStepsShape');
  assert.equal(cleanSteps(withStep({ id: 'x', slot: 'loop' }, 'push')).error.code, 'flowStepsShape');
});

test('stepsOf: settings of before (no list) and a list that breaks the chain run docket-gits\' own steps', () => {
  assert.equal(stepsOf({}), DEFAULT_STEPS);
  assert.equal(stepsOf({ flowSteps: null }), DEFAULT_STEPS);
  assert.equal(stepsOf({ flowSteps: without('gate') }), DEFAULT_STEPS);
  const mine = withStep({ id: 'docs', slot: 'code', skill: 'write-docs' }, 'code');
  assert.deepEqual(ids(stepsOf({ flowSteps: mine })), ids(mine));
});

test('lanes: every state of the requirements board in exactly one lane, fitted when the steps change', () => {
  const lanes = lanesFor(null, DEFAULT_STEPS);
  assert.deepEqual(lanes.map((l) => [l.id, l.states]), [
    ['intake', ['intake']], ['plan', ['plan']], ['develop', ['code', 'push', 'loop', 'verify', 'test']],
    ['merge', ['update', 'show', 'gate', 'merge', 'report']], ['human', ['waiting']], ['done', ['done']]]);
  // A step added later goes into the lane of the step before it; a step taken away leaves its lane
  const steps = withStep({ id: 'docs', slot: 'code', skill: 'write-docs' }, 'code').filter((s) => s.id !== 'show');
  const fitted = lanesFor(lanes, steps);
  assert.deepEqual(fitted.find((l) => l.id === 'develop').states, ['code', 'docs', 'push', 'loop', 'verify', 'test']);
  assert.ok(!fitted.some((l) => l.states.includes('show')));
  assert.deepEqual(fitted.flatMap((l) => l.states).sort(), statesOf(steps).sort());
  // Lanes the user made (renamed, merged, an empty one) are kept; a state twice or unknown is dropped
  const own = [{ id: 'todo', name: 'To do', states: ['intake', 'plan', 'plan', 'nope'] }, { id: 'later', name: 'Later', states: [] }, { id: 'rest', name: 'Rest', states: statesOf(DEFAULT_STEPS).slice(2) }];
  const kept = lanesFor(own, DEFAULT_STEPS);
  assert.deepEqual(kept.map((l) => [l.id, l.name, l.states.length]), [['todo', 'To do', 2], ['later', 'Later', 0], ['rest', 'Rest', 12]]);
  // lanes.js saves them like the review board's
  const { cleanLanes } = require('./lanes');
  assert.ok(cleanLanes({ requirements: kept }, { requirements: statesOf(DEFAULT_STEPS) }));
  assert.equal(cleanLanes({ requirements: kept.slice(1) }, { requirements: statesOf(DEFAULT_STEPS) }), null);
});

test('stateOf: a card\'s state on the requirements board', () => {
  assert.equal(stateOf(null, DEFAULT_STEPS), 'intake');
  assert.equal(stateOf({ state: 'running', step: 'loop' }, DEFAULT_STEPS), 'loop');
  assert.equal(stateOf({ state: 'held', step: 'done', hold: 'human', after: 'report' }, DEFAULT_STEPS), 'waiting');
  assert.equal(stateOf({ state: 'held', step: 'push', hold: 'human', after: 'code' }, DEFAULT_STEPS), 'push');
  assert.equal(stateOf({ state: 'done', step: 'done' }, DEFAULT_STEPS), 'done');
});

test('the page loads the same rules (no module system there)', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'flowsteps.js'), 'utf8'), ctx);
  assert.equal(ctx.DocketFlowSteps.cleanSteps(without('merge')).error.code, 'flowStepMissing');
});
