'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { failingTests, againstBase } = require('./testfail');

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
  assert.deepEqual(failingTests(' × src/a.test.ts > breaks 3ms\n      Tests  1 failed | 2 passed (3)'), ['src/a.test.ts > breaks']);
});

test('failingTests: nothing is known when no name can be read or the output counts other than it names', () => {
  assert.equal(failingTests('Error: Cannot find module x'), null);
  assert.equal(failingTests(''), null);
  // pnpm's own error, not a test: it never ran the tests
  assert.equal(failingTests('Error: ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK\n\n  × lock the package-manager engine store\n  ╰─▶ Failed to open the store operation lock'), null);
  // The output was cut: it counts 7 failures but names only 2
  assert.equal(failingTests(nodeSpec(['a', 'b']).replace('ℹ fail 2', 'ℹ fail 7')), null);
});

test('againstBase: the change\'s failures all fail on the base too, or one doesn\'t, or the names can\'t be read', () => {
  const base = nodeSpec(['a', 'b']);
  assert.deepEqual(againstBase(nodeSpec(['a']), base), { names: ['a'] });
  assert.deepEqual(againstBase(nodeSpec(['a', 'b']), base), { names: ['a', 'b'] });
  assert.deepEqual(againstBase(nodeSpec(['a', 'c']), base), { own: true });
  assert.deepEqual(againstBase('Error: Cannot find module x', base), { unread: true });
  assert.deepEqual(againstBase(nodeSpec(['a']), 'it crashed'), { unread: true });
});

test('passingTests: reads the names of the passed tests; skipped and to-do ones are not passed', () => {
  const { passingTests, passedIn } = require('./testfail');
  assert.deepEqual(passingTests('TAP version 13\nok 1 - exports orders as CSV\nok 2 - later # SKIP not yet\nnot ok 3 - broken\n# pass 1'), ['exports orders as CSV']);
  assert.deepEqual(passingTests('▶ export\n  ✔ writes a header row (1.2ms)\n✔ export (3ms)'), ['export', 'writes a header row']);
  assert.deepEqual(passingTests('  ✓ sums the cart (4 ms)\n  ✕ rounds'), ['sums the cart']);
  assert.deepEqual(passingTests('=== RUN   TestExport\n--- PASS: TestExport (0.00s)'), ['TestExport']);
  assert.deepEqual(passingTests('tests/test_export.py::test_csv PASSED [ 50%]'), ['tests/test_export.py::test_csv']);
  assert.equal(passingTests('all good'), null);
  // A name passes when a passing line gives it, alone or after the groups it is in
  assert.ok(passedIn(['tests/test_export.py::test_csv'], 'test_csv'));
  assert.ok(!passedIn(['writes a header row'], 'exports orders as CSV'));
});
