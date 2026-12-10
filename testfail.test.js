'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { failingTests, onlyBaseFailures } = require('./testfail');

const nodeSpec = (names, extra = '') => [
  '✔ adds (0.4ms)',
  ...names.map((n) => `✖ ${n} (0.5ms)`),
  `ℹ tests ${names.length + 1}`,
  'ℹ pass 1',
  `ℹ fail ${names.length}`,
  '',
  '✖ failing tests:',
  '',
  ...names.map((n) => `test at t.test.js:3:1\n✖ ${n} (0.5ms)\n  AssertionError: nope`),
  extra,
].join('\n');

test('failingTests: reads the names of the failed tests from the usual reporters', () => {
  assert.deepEqual(failingTests(nodeSpec(['b fails', 'a fails'])), ['a fails', 'b fails']);
  assert.deepEqual(failingTests('ok 1 - fine\nnot ok 2 - broken one # time=3ms\n# fail 1'), ['broken one']);
  assert.deepEqual(failingTests('  ✓ fine (2 ms)\n  ✕ breaks (3 ms)\nTests:       1 failed, 1 passed, 2 total'), ['breaks']);
  assert.deepEqual(failingTests('FAILED tests/test_x.py::test_y - assert 1 == 2\n==== 1 failed, 3 passed in 0.1s ===='), ['tests/test_x.py::test_y']);
  assert.deepEqual(failingTests('--- FAIL: TestSlug (0.00s)\nFAIL'), ['TestSlug']);
});

test('failingTests: nothing is known when no name can be read or the output counts other than it names', () => {
  assert.equal(failingTests('Error: Cannot find module x'), null);
  assert.equal(failingTests(''), null);
  // The output was cut: it counts 7 failures but names only 2
  assert.equal(failingTests(nodeSpec(['a', 'b']).replace('ℹ fail 2', 'ℹ fail 7')), null);
});

test('onlyBaseFailures: the change\'s failures all fail on the base too, or not; unknown is not', () => {
  const base = nodeSpec(['a', 'b']);
  assert.deepEqual(onlyBaseFailures(nodeSpec(['a']), base), ['a']);
  assert.deepEqual(onlyBaseFailures(nodeSpec(['a', 'b']), base), ['a', 'b']);
  assert.equal(onlyBaseFailures(nodeSpec(['a', 'c']), base), null);
  assert.equal(onlyBaseFailures('Error: Cannot find module x', base), null);
  assert.equal(onlyBaseFailures(nodeSpec(['a']), 'it crashed'), null);
});
