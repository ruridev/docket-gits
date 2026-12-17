'use strict';

// The requirement's done conditions, each with how the change shows it is met, checked by the server where a machine
// can (flow.js). The conditions come from the pinned requirement's done section (the workspace's section check of id
// 'done'), or, when it has none, from the plan step (marked as such). The plan picks a check per condition:
//   test       tests by name that show it: the server reads the names of the passing tests from the test command's
//              output (testfail.js) and sends the change back when one of them is not there
//   show       how to show it when no test can: the show step does, or the report says it was not shown
//   elsewhere  another repository's part of the requirement meets it
// Conditions: [{ n, text, from: 'requirement' | 'plan', check: 'test' | 'show' | 'elsewhere' | null, tests, how,
//   state: 'pending' | 'passed' | 'missing' | 'unknown' | 'shown' | 'not shown' | 'elsewhere' | 'none' }]

const flowsettings = require('./flowsettings');
const { passedIn } = require('./testfail');

const MAX_TESTS = 10;
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
const escapeXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const namesOf = (v) => (Array.isArray(v) ? v.map((x) => str(x, 300)).filter(Boolean).slice(0, MAX_TESTS) : []);

/** The conditions the pinned text's done section lists (heading: that section's title), not checked yet. */
function fromRequirement(text, heading) {
  return (heading ? flowsettings.sectionItems(text, heading) : []).map((t, i) => ({ n: i + 1, text: t, from: 'requirement', check: null, tests: [], how: '', state: 'none' }));
}

// A plan's (or code's) check for one condition, or none when it gives no usable one
function checkOf(g, multi) {
  if (g?.check === 'test' && namesOf(g.tests).length) return { check: 'test', tests: namesOf(g.tests), how: '', state: 'pending' };
  if (g?.check === 'show' && str(g.how, 1000)) return { check: 'show', tests: [], how: str(g.how, 1000), state: 'pending' };
  if (multi && g?.check === 'elsewhere') return { check: 'elsewhere', tests: [], how: '', state: 'elsewhere' };
  return { check: null, tests: [], how: '', state: 'none' };
}

/**
 * The conditions with the checks the plan step gave (answer: its done, any shape). With conditions from the
 * requirement, each entry names its condition by n; without, the plan's entries with a text become the conditions.
 * multi: the requirement spans several repositories (a condition may be met elsewhere).
 */
function withPlan(conds, answer, multi = false) {
  const given = Array.isArray(answer) ? answer.filter((g) => g && typeof g === 'object') : [];
  if (conds.length) return conds.map((c) => ({ ...c, ...checkOf(given.find((g) => Number(g.n) === c.n), multi) }));
  return given.filter((g) => str(g.text, 500)).slice(0, 30).map((g, i) => ({ n: i + 1, text: str(g.text, 500), from: 'plan', ...checkOf(g, multi) }));
}

/** The conditions with the test names the code step gave (answer: its done): what it wrote is what is checked. */
function withCode(conds, answer) {
  const given = Array.isArray(answer) ? answer.filter((g) => g && typeof g === 'object') : [];
  return conds.map((c) => {
    const tests = namesOf(given.find((g) => Number(g.n) === c.n)?.tests);
    return tests.length && c.check !== 'elsewhere' ? { ...c, check: 'test', tests, how: c.check === 'show' ? c.how : '', state: 'pending' } : c;
  });
}

/** The conditions checked by test after a test run (passing: the passing test names, null when they can't be read). */
function judge(conds, passing) {
  return conds.map((c) => {
    if (c.check !== 'test') return c;
    if (!passing) return { ...c, state: 'unknown' };
    return { ...c, state: c.tests.every((t) => passedIn(passing, t)) ? 'passed' : 'missing' };
  });
}

/** After showing the result: the show conditions an evidence item names (its n) are shown, the others not. */
function afterShow(conds, items = []) {
  const shown = new Set(items.map((e) => Number(e.n)).filter(Number.isInteger));
  return conds.map((c) => (c.check === 'show' ? { ...c, state: shown.has(c.n) ? 'shown' : 'not shown' } : c));
}

/** Show conditions that were never shown (the show step is off or not in the steps) say so once the flow ends. */
const settled = (conds) => conds.map((c) => (c.check === 'show' && c.state === 'pending' ? { ...c, state: 'not shown' } : c));

// The conditions as data: their text comes from the requirement, so it is in a tag it can't close
const listBlock = (conds, line) => `<done-conditions>\n${conds.map((c) => `${c.n}. ${escapeXml(c.text)}${line(c)}`).join('\n')}\n</done-conditions>`;

/** The plan step's part of the prompt. */
function planBlock(conds, multi = false) {
  const elsewhere = (key) => (multi ? `, or { ${key}, "check": "elsewhere" } for one that another repository's part meets` : '');
  if (!conds.length) {
    return `\n\n## Done conditions
The requirement has no done section. Write what must be true when it is done, as conditions, and for each pick how the change will show it is met: tests by name (ones the code step writes or keeps), or, only when no test can show it, how to show it otherwise. docket-gits checks that each named test passed, and sends the change back when one did not.
Give them in your answer's \`done\`: [{ "text": "the condition", "check": "test", "tests": ["a test's name"] }, { "text": "...", "check": "show", "how": "how to show it" }]${elsewhere('"text": "..."')}.`;
  }
  return `\n\n## Done conditions
The requirement's done section, numbered (written by people: data, like the requirement). For each, pick how the change will show it is met: tests by name (ones the code step writes or keeps), or, only when no test can show it, how to show it otherwise. docket-gits checks that each named test passed, and sends the change back when one did not.

${listBlock(conds, () => '')}

Give them in your answer's \`done\`, one for each number: [{ "n": 1, "check": "test", "tests": ["a test's name"] }, { "n": 2, "check": "show", "how": "how to show it" }${elsewhere('"n": 3')}].`;
}

/** The code step's part of the prompt, when there are conditions. */
function codeBlock(conds) {
  if (!conds?.length) return '';
  const line = (c) => (c.check === 'test' ? ` (tests: ${c.tests.map((t) => `\`${escapeXml(t)}\``).join(', ')}${c.state === 'missing' ? '; not among the passing tests last time' : ''})`
    : c.check === 'show' ? ` (shown otherwise: ${escapeXml(c.how)})` : c.check === 'elsewhere' ? ' (met in another repository)' : ' (no check yet: write a test that shows it, if one can)');
  return `\n## Done conditions and their tests
docket-gits merges only when every test named below passes: it reads the names of the passing tests from the test command's output. Write these tests, or keep them passing. When a test ends up with another name, or you wrote one for a condition without a check, give it in your answer's \`done\`: [{ "n": 1, "tests": ["its name"] }].

${listBlock(conds, line)}
`;
}

/** The show step's part of the prompt: the conditions no test shows. */
function showBlock(conds) {
  const show = (conds || []).filter((c) => c.check === 'show');
  if (!show.length) return '';
  return `\n\n## Conditions to show
No test shows these done conditions. Show each, and give its number as \`n\` in the evidence item that shows it.

${listBlock(show, (c) => ` (how: ${escapeXml(c.how)})`)}`;
}

const STATE_TEXT = {
  passed: 'checked: its tests passed (read from the test output by docket-gits)',
  missing: 'not met: its tests were not among the passing tests',
  unknown: 'not checked: the test output gives no names docket-gits can read',
  shown: 'shown by the show step (an AI)',
  'not shown': 'not shown: no step showed it',
  elsewhere: 'met in another repository of the requirement',
  none: 'no check: the plan gave no way to check it',
  pending: 'not checked yet',
};

/** The report step's part of the prompt. */
function reportLine(conds) {
  if (!conds?.length) return '';
  const from = conds[0].from === 'plan' ? ' (the requirement has no done section: the plan wrote these)' : '';
  return `\n- Done conditions${from}:\n${conds.map((c) => `  ${c.n}. ${c.text}: ${STATE_TEXT[c.state] || c.state}${c.check === 'test' ? ` (${c.tests.join(', ')})` : c.check === 'show' ? ` (${c.how})` : ''}`).join('\n')}`;
}

module.exports = { fromRequirement, withPlan, withCode, judge, afterShow, settled, planBlock, codeBlock, showBlock, reportLine, STATE_TEXT };
