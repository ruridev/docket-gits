'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { signaturesOf, repeated, premiseFailed } = require('./repeats');

// A round as flow.js keeps it: failing (test names) and findings (left asking for a change) give its signatures
const round = (n, { pass = false, failing = [], findings = [], tests = true, premise } = {}) => ({
  round: n, code: `round ${n}`, findings,
  tests: tests ? { pass, command: 'npm test', output: '', sha: 'x', failing } : null,
  ...(premise && { premise }),
});

test('signaturesOf: failing tests by name, files of findings left, and the command when names can\'t be read', () => {
  assert.deepEqual([...signaturesOf(round(1, { failing: ['greets'], findings: [{ severity: 'must', path: 'src/a.js', line: 3 }, { severity: 'want', title: 'no path' }] }))].sort(), ['file:src/a.js', 'test:greets']);
  assert.deepEqual([...signaturesOf(round(1, { failing: null }))], ['tests:npm test']);
  // Rounds of before kept no names: they count as names that can't be read
  assert.deepEqual([...signaturesOf({ round: 1, tests: { pass: false, command: 'npm test' } })], ['tests:npm test']);
  // Failures the base branch has too were left out (failing empty), and tests that passed give nothing
  assert.deepEqual([...signaturesOf(round(1, { failing: [] }))], []);
  assert.deepEqual([...signaturesOf(round(1, { pass: true }))], []);
  assert.equal(signaturesOf(round(1, { tests: false })), null);
});

test('repeated: the same failure in each of the last three tested rounds, not in two', () => {
  const same = (n) => round(n, { failing: ['greets', `other ${n}`] });
  assert.equal(repeated([same(1), same(2)]), null);
  assert.deepEqual(repeated([same(1), same(2), same(3)]), { signatures: ['test:greets'], rounds: [1, 2, 3] });
  // One round in between that passed it breaks the run
  assert.equal(repeated([same(1), round(2, { failing: ['else'] }), same(3)]), null);
  // Findings on the same file count even when their lines and titles change
  const file = (n) => round(n, { pass: true, findings: [{ severity: 'must', path: 'src/a.js', line: n * 10, title: `t${n}` }] });
  assert.deepEqual(repeated([file(1), file(2), file(3)]).signatures, ['file:src/a.js']);
});

test('repeated: rounds sent back before the tests are skipped, and rounds before the user resumed don\'t count', () => {
  const same = (n) => round(n, { failing: null });
  // Round 2 went back to reword its commits: it ran no tests, and doesn't break the run
  assert.deepEqual(repeated([same(1), round(2, { tests: false }), same(3), same(4)]), { signatures: ['tests:npm test'], rounds: [1, 3, 4] });
  assert.equal(repeated([same(1), same(2), same(3), same(4)], 2), null);
  assert.deepEqual(repeated([same(1), same(2), same(3), same(4), same(5)], 2).rounds, [3, 4, 5]);
});

test('premiseFailed: what a premise check was about and still fails in its round; nothing once it passed or without one', () => {
  const premise = { signatures: ['test:greets', 'file:src/a.js'] };
  assert.deepEqual(premiseFailed([round(1), round(2, { failing: ['greets'], premise })]), ['test:greets']);
  assert.equal(premiseFailed([round(1), round(2, { failing: ['else'], premise })]), null);
  assert.equal(premiseFailed([round(1, { failing: ['greets'] })]), null);
  // The round after it ran no tests yet: the premise round is still the last tested one
  assert.deepEqual(premiseFailed([round(2, { failing: ['greets'], premise }), round(3, { tests: false })]), ['test:greets']);
  assert.equal(premiseFailed([round(2, { failing: ['greets'], premise })], 2), null);
});
