'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skills = require('./skills');
const layers = require('./layers');

// A working directory with skills of the user's own in its .claude/skills: { name: SKILL.md metadata lines }
function userSkills(defs) {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-layers-'));
  for (const [name, meta] of Object.entries(defs)) {
    const dir = path.join(workdir, '.claude', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), ['---', `name: ${name}`, 'description: A test skill', ...(meta.length ? ['metadata:', ...meta.map((l) => `  ${l}`)] : []), '---', '', `# ${name}`].join('\n'));
  }
  return { workdir, agent: 'claude', repos: {} };
}
const decl = (layer, input, output, uses = '') => [`docket-gits-layer: ${layer}`, `docket-gits-input: ${input}`, `docket-gits-output: ${output}`, ...(uses ? [`docket-gits-uses: ${uses}`] : [])];

test('the plugin: every skill declares known shapes and uses only skills of the layers below it', () => {
  const list = skills.appSkills();
  assert.deepEqual(layers.compositionProblems(list), []);
  for (const s of list) {
    assert.ok(layers.INPUTS.includes(s.input), `${s.name} input`);
    assert.ok(s.output in layers.OUTPUTS, `${s.name} output`);
    if (s.layer === 'function') assert.deepEqual(s.uses, [], s.name);
  }
  // Each step's default is a step skill of the plugin with exactly the step's input and output
  for (const [slot, want] of Object.entries(layers.SLOTS)) {
    assert.equal(layers.slotProblem({}, slot, skills.pluginRef(want.skill)), null, slot);
    assert.equal(layers.stepRef({}, slot), want.off ? '' : skills.pluginRef(want.skill), slot);
  }
});

test('a step composed from a function and a module skill: the plugin\'s code step, and one of the user\'s own', () => {
  const plugin = skills.appSkills();
  const code = plugin.find((s) => s.name === 'step-code');
  assert.deepEqual(code.uses.map((u) => plugin.find((s) => s.name === u).layer).sort(), ['function', 'module']);
  assert.equal(layers.slotProblem({}, 'code', 'docket-gits:step-code'), null);
  // The user's own: a function and a module of theirs, and a step made of them and of the plugin's review
  const cfg = userSkills({
    'zz-count-lines': decl('function', 'pull-request', 'findings'),
    'zz-lines-module': decl('module', 'pull-request', 'findings', 'zz-count-lines review'),
    'zz-my-review-step': decl('step', 'pull-request', 'findings', 'zz-lines-module review'),
  });
  const mine = ['zz-count-lines', 'zz-lines-module', 'zz-my-review-step'].map((n) => ({ name: n, ...layers.userSkill(n, cfg).decl }));
  assert.deepEqual(layers.compositionProblems([...plugin, ...mine]), []);
  assert.equal(layers.slotProblem(cfg, 'review', 'zz-my-review-step'), null);
  assert.deepEqual(layers.userSteps(cfg).map((s) => s.name), ['zz-my-review-step']);
  // Picked for the review step, its run starts with it
  const set = { ...cfg, steps: { review: 'zz-my-review-step' } };
  assert.equal(layers.stepHead(set, 'review', { url: 'https://github.com/o/r/pull/1' }), '/zz-my-review-step https://github.com/o/r/pull/1');
  assert.equal(layers.stepProblem(set, 'review'), null);
  // A step can't use a step, and a module can't use a module
  const bad = [
    { name: 'a-step', layer: 'step', input: 'pull-request', output: 'findings', uses: ['step-review'] },
    { name: 'a-module', layer: 'module', input: 'pull-request', output: 'findings', uses: ['review-line-comments', 'gone'] },
  ];
  assert.deepEqual(layers.compositionProblems([...plugin, ...bad]), [
    'a-step: a step skill can\'t use step-review, a step skill',
    'a-module: a module skill can\'t use review-line-comments, a module skill',
    'a-module: uses gone, which is not there',
  ]);
});

test('a replacement for a step must declare the step\'s layer, input and output; a mismatching one is refused', () => {
  const cfg = userSkills({
    'zz-wrong-output': decl('step', 'pull-request', 'report'),
    'zz-a-function': decl('function', 'pull-request', 'findings'),
    'zz-undeclared': [],
    'zz-plan-step': decl('step', 'requirement', 'plan'),
  });
  const code = (slot, ref) => layers.slotProblem(cfg, slot, ref)?.code || null;
  assert.equal(code('review', 'zz-wrong-output'), 'stepMismatch');
  assert.match(layers.slotProblem(cfg, 'review', 'zz-wrong-output').params.what, /declares input pull-request and output report; this step takes pull-request and gives findings/);
  assert.equal(code('review', 'zz-a-function'), 'stepMismatch');
  assert.equal(code('review', 'zz-undeclared'), 'stepUndeclared');
  assert.equal(code('review', 'zz-nowhere'), 'stepNotFound');
  assert.equal(code('review', 'zz-plan-step'), 'stepMismatch');
  assert.equal(code('plan', 'zz-plan-step'), null);
  // The plugin's own: a step of other shapes, or a module, falls back to the step's default
  assert.equal(code('review', 'docket-gits:step-plan'), 'stepMismatch');
  assert.equal(code('review', 'docket-gits:review-line-comments'), 'stepMismatch');
  assert.equal(layers.stepRef({ steps: { review: 'docket-gits:step-plan' } }, 'review'), 'docket-gits:step-review');
  assert.equal(layers.stepRef({ steps: { review: 'docket-gits:step-review-line-comments' } }, 'review'), 'docket-gits:step-review-line-comments');
  // A skill picked earlier that changed since: the step doesn't run, and says why
  const set = { ...cfg, steps: { plan: 'zz-plan-step' } };
  assert.equal(layers.stepProblem(set, 'plan'), null);
  fs.writeFileSync(path.join(cfg.workdir, '.claude', 'skills', 'zz-plan-step', 'SKILL.md'), ['---', 'name: zz-plan-step', 'metadata:', ...decl('step', 'requirement', 'code').map((l) => `  ${l}`), '---', ''].join('\n'));
  assert.match(layers.problemText(layers.stepProblem(set, 'plan')), /^zz-plan-step can't be the skill of the plan step: it declares input requirement and output code/);
  // Carried over from before the layers: it runs as before (its answer is still checked)
  assert.equal(layers.stepProblem({ ...cfg, steps: { review: 'zz-undeclared' }, stepsLegacy: ['review'] }, 'review'), null);
  assert.equal(layers.stepProblem({ ...cfg, steps: { review: 'zz-undeclared' } }, 'review').code, 'stepUndeclared');
});

test('outputs: each step\'s answer keeps its shape, and the function answers in it keep theirs', () => {
  const check = layers.checkAnswer;
  const ok = { summary: 's', findings: [{ no: 1, severity: 'must', title: 't', path: 'a.js', line: 3, body: 'b', fix: 'f' }, { severity: 'nit', path: null, line: null, body: 'b', fix: '' }] };
  assert.equal(check('findings', ok), null);
  assert.equal(check('findings', { findings: [] }), null);
  assert.match(check('findings', { findings: [{ severity: 'must', body: 'b' }] }), /finding 1 has no fix/);
  assert.match(check('findings', { findings: [{ body: 'b', fix: '' }] }), /no severity/);
  assert.match(check('findings', { findings: [{ severity: 'x', body: 'b', fix: '', line: 'ten' }] }), /line/);
  assert.match(check('findings', { summary: 'x' }), /findings is not a list/);
  assert.match(check('fix-plan', { items: [{ category: 'maybe' }] }), /category/);
  assert.equal(check('fix', { commit: 'abc1234', summary: 's' }), null);
  assert.match(check('fix', { commit: 'HEAD', summary: 's' }), /commit/);
  assert.match(check('report', { title: 't' }), /body/);
  assert.equal(check('plan', { plan: 'Add a route', tickets: [{ title: 'Route', body: 'Add /hello' }] }), null);
  assert.match(check('plan', { plan: 'x', tickets: [] }), /at least one ticket/);
  assert.match(check('plan', { tickets: [{ title: 't', body: '' }] }), /plan is missing/);
  assert.match(check('plan', { plan: 'x', tickets: [{ body: 'b' }] }), /no title/);
  // code: the implement-ticket answers' commits come back in it
  assert.equal(check('code', { summary: 'done' }), null);
  assert.equal(check('code', { summary: 'done', commits: ['abc1234'], left: [] }), null);
  assert.match(check('code', { summary: 'done', commits: ['HEAD~1'] }), /commits is not a list of commit SHAs/);
  assert.match(check('code', null), /no <docket-code>/);
  // handback: what an apply step hands back for docket-gits to publish
  const handback = { done: true, summary: 's', branches: [], issues: [], replies: [{ to: 'finding:1', body: 'Fixed' }], review: null, prBody: null };
  assert.equal(check('handback', handback), null);
  assert.match(check('handback', { ...handback, replies: [{ body: 'x' }] }), /reply has no to/);
  assert.match(check('handback', { ...handback, done: 'yes' }), /done/);
  assert.match(check('handback', null), /no answer/);
  // evidence: whatever the user composed, in one shape; nothing shown is fine
  assert.equal(check('evidence', { items: [] }), null);
  assert.equal(check('evidence', { items: [{ title: 'Export works', how: 'API call log', result: '200 OK', files: ['logs/api.txt'] }] }), null);
  assert.match(check('evidence', { items: [{ title: 'x', result: '' }] }), /does not say how/);
  assert.match(check('evidence', { items: [{ title: 'x', how: 'video', result: '', files: 'a.mp4' }] }), /files/);
  assert.match(check('evidence', {}), /items is not a list/);
});

test('migrateRoles: the roles of before become steps; the user\'s own skills stay, marked as carried over', () => {
  assert.deepEqual(layers.migrateRoles({ roles: {} }), { steps: {}, stepsLegacy: [] });
  assert.deepEqual(layers.migrateRoles({ roles: {
    review: 'docket-gits:review-line-comments', selfReview: 'docket-gits:review', fix: 'my-fix', selfFix: 'docket-gits:fix-finding',
    plan: 'docket-gits:plan', loop: 'my-loop', report: '../bad', nope: 'x',
  }, outputLang: 'ja' }), {
    outputLang: 'ja',
    steps: { review: 'docket-gits:step-review-line-comments', fixPlan: 'my-fix', fixApply: 'my-fix', loop: 'my-loop' },
    stepsLegacy: ['fixPlan', 'fixApply', 'loop'],
  });
  // Settings already in steps are left as they are; settings without roles too
  assert.deepEqual(layers.migrateRoles({ roles: { review: 'x' }, steps: { plan: 'y' } }), { steps: { plan: 'y' } });
  const plain = { steps: {} };
  assert.equal(layers.migrateRoles(plain), plain);
});
