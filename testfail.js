'use strict';

// Which tests failed, read from a test command's output, and whether a branch's failures are all ones its base has
// too (failing before the change: not the change's doing). Only what the output says for certain counts: when the
// names can't be read, or the output's own count of failures disagrees with them, nothing is known (null), and the
// failures count as the change's like any other.

// vitest's failure mark, which pnpm's own errors use too (`  × lock the package-manager engine store`): a name read
// with it counts only when the output has vitest's count of failures as well
const VITEST = /^\s*(?:×|✗) (.+?)(?: \d[\d.]* ?m?s)?$/;
// One failing test per matching line: the name it gives
const NAME_LINES = [
  /^\s*not ok \d+ - (.+?)(?:\s+#\s.*)?$/, // TAP (node --test --test-reporter=tap, tap, ava)
  /^\s*✖ (.+?) \(\d[\d.]*m?s\)$/, // node --test spec reporter
  /^\s*✕ (.+?)(?: \(\d[\d.]* ?m?s\))?$/, // jest
  VITEST, // vitest
  /^FAILED (\S+)/, // pytest -rf summary
  /^\s*--- FAIL: (\S+)/, // go test
  /^rspec (\S+)/, // rspec's rerun list
];
// The output's own count of failed tests, where it gives one
const COUNT_LINES = [
  /^\s*[ℹ#] fail (\d+)\s*$/, // node --test (spec: ℹ, tap: #)
  /^Tests:.*?\b(\d+) failed\b/, // jest
  /^\s*Tests\s+(\d+) failed\b/, // vitest
  /^=+ .*?\b(\d+) failed\b.* =+$/, // pytest
  /^\d+ examples?, (\d+) failures?\b/, // rspec
];
// Lines that look like a failure but name none (the spec reporter's summary heading)
const NOT_NAMES = new Set(['failing tests:']);

// The names of the failed tests in output, or null when they can't be read for certain
function failingTests(output) {
  const names = new Set();
  let count = null;
  let vitest = false;
  for (const raw of String(output || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    for (const re of NAME_LINES) {
      const m = re.exec(line);
      if (m && !NOT_NAMES.has(m[1].trim())) {
        names.add(m[1].trim());
        if (re === VITEST) vitest = true;
        break;
      }
    }
    for (const re of COUNT_LINES) {
      const m = re.exec(line);
      if (m) count = Number(m[1]);
    }
  }
  if (!names.size) return null;
  if (vitest && count === null) return null;
  if (count !== null && count !== names.size) return null;
  return [...names].sort();
}

// One passing test per matching line: the name it gives. Skipped and to-do tests don't count
const PASS_LINES = [
  /^\s*ok \d+ - (.+?)(?:\s+#\s.*)?$/, // TAP
  /^\s*✔ (.+?) \(\d[\d.]*m?s\)$/, // node --test spec reporter
  /^\s*(?:✓|√) (.+?)(?: \(?\d[\d.]* ?m?s\)?)?$/, // jest, vitest (verbose)
  /^\s*--- PASS: (\S+)/, // go test -v
  /^(\S+::\S+?) PASSED\b/, // pytest -v
];
const SKIPPED = /\s#\s*(?:SKIP|TODO)\b/i;

// The names of the tests that passed in output, or null when none can be read
function passingTests(output) {
  const names = new Set();
  for (const raw of String(output || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (SKIPPED.test(line)) continue;
    for (const re of PASS_LINES) {
      const m = re.exec(line);
      if (m) {
        names.add(m[1].trim());
        break;
      }
    }
  }
  return names.size ? [...names].sort() : null;
}

// Whether a test by this name passed: a passing line gives it, alone or after the names of the groups it is in
const passedIn = (passing, name) => passing.some((p) => p.includes(name));

// The tests that failed at head against those that failed at base: { names } when every one failed at base too,
// { own: true } when one didn't, { unread: true } when the names can't be read from one of the outputs
function againstBase(headOutput, baseOutput) {
  const head = failingTests(headOutput);
  const base = failingTests(baseOutput);
  if (!head || !base) return { unread: true };
  const before = new Set(base);
  return head.every((n) => before.has(n)) ? { names: head } : { own: true };
}

module.exports = { failingTests, passingTests, passedIn, againstBase };
