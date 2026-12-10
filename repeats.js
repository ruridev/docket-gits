'use strict';

// Whether the requirements flow keeps failing the same way, decided by the server from the rounds it kept (flow.js),
// never by an AI. A round's failures become signatures that compare between rounds:
//   test:<name>      a test that failed, by the name its output gives (testfail.js)
//   tests:<command>  the test command failed, and its failing tests can't be read by name
//   file:<path>      a finding that still asks for a change (must or want) on that file; titles are written anew each
//                    round and lines move with each fix, so only the file counts
//   done:<n>         done condition n's named tests were not among the passing ones (donechecks.js)
// The same failure in each of the last SPAN rounds that ran the tests (a first try and two fixes of it) has the next
// code round check the premise those fixes shared before it changes the code.

// The tested rounds a repeat spans: the first try and the two fixes that failed
const SPAN = 3;

// A round's failures as a set of signatures, or null when the round didn't run the tests (sent back before them, to
// reword its commits or to resolve a conflict with the base)
function signaturesOf(round) {
  const t = round?.tests;
  if (!t) return null;
  const out = new Set();
  if (t.pass !== true) {
    if (Array.isArray(t.failing)) for (const name of t.failing) out.add(`test:${name}`);
    else out.add(`tests:${t.command || ''}`);
  }
  for (const f of round.findings || []) if (f.path) out.add(`file:${f.path}`);
  for (const n of round.done?.missing || []) out.add(`done:${n}`);
  return out;
}

// The rounds that ran the tests, after the round the user last resumed the job from (since)
const tested = (rounds, since) => (rounds || []).filter((r) => r.round > since && r.tests);

/**
 * The failures each of the last span tested rounds after since has: { signatures, rounds } (signatures sorted, rounds
 * their numbers), or null when there are fewer such rounds or nothing they all share.
 */
function repeated(rounds, since = 0, span = SPAN) {
  const last = tested(rounds, since).slice(-span);
  if (last.length < span) return null;
  const [first, ...rest] = last.map(signaturesOf);
  const common = [...first].filter((s) => rest.every((x) => x.has(s))).sort();
  return common.length ? { signatures: common, rounds: last.map((r) => r.round) } : null;
}

/**
 * The failures a premise check did not get rid of: when the last tested round after since checked a premise
 * (round.premise), the signatures it was about that still fail there, else null.
 */
function premiseFailed(rounds, since = 0) {
  const last = tested(rounds, since).at(-1);
  if (!last?.premise) return null;
  const now = signaturesOf(last);
  const left = last.premise.signatures.filter((s) => now.has(s));
  return left.length ? left : null;
}

module.exports = { SPAN, signaturesOf, repeated, premiseFailed };
