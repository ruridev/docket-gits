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
  // code: only the summary is read; the commits come from git, so other fields in any shape don't stop the flow
  assert.equal(check('code', { summary: 'done' }), null);
  assert.equal(check('code', { summary: 'done', commits: [{ sha: '1281baa', subject: 'Fix' }], left: [{ ticket: 2 }] }), null);
  assert.match(check('code', { commits: ['abc1234'] }), /summary is not text/);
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

test('a repository\'s own step skill comes before the workspace\'s, and is checked the same way', () => {
  const cfg = userSkills({
    'zz-repo-review': decl('step', 'pull-request', 'findings'),
    'zz-repo-wrong': decl('step', 'pull-request', 'report'),
    'zz-old-repo': [],
  });
  const set = { ...cfg, steps: { review: 'docket-gits:step-review-line-comments' }, repos: { 'alice/api': { steps: { review: 'zz-repo-review' } }, 'alice/web': {} } };
  assert.equal(layers.stepRef(set, 'review', 'alice/api'), 'zz-repo-review');
  assert.equal(layers.stepRef(set, 'review', 'alice/web'), 'docket-gits:step-review-line-comments');
  assert.equal(layers.stepRef(set, 'review'), 'docket-gits:step-review-line-comments');
  assert.equal(layers.stepHead(set, 'review', { repo: 'alice/api', url: 'https://github.com/alice/api/pull/2' }), '/zz-repo-review https://github.com/alice/api/pull/2');
  // Before a pull request exists (the requirements flow), the repository is given by itself
  assert.equal(layers.stepHead({ ...set, repos: { 'alice/api': { steps: { plan: 'zz-repo-review' } } } }, 'plan', null, 'alice/api'), '/zz-repo-review');
  assert.equal(layers.stepProblem(set, 'review', 'alice/api'), null);
  // A repository's pick that doesn't fit stops its runs, naming the repository
  const wrong = { ...set, repos: { 'alice/api': { steps: { review: 'zz-repo-wrong' } } } };
  const p = layers.stepProblem(wrong, 'review', 'alice/api');
  assert.equal(p.code, 'stepMismatch');
  assert.match(layers.problemText(p), /^zz-repo-wrong can't be the skill of the review step of alice\/api: /);
  assert.equal(layers.stepProblem(wrong, 'review', 'alice/web'), null);
  // Carried over for that repository only
  const old = { ...set, stepsLegacy: [], repos: { 'alice/api': { steps: { review: 'zz-old-repo' }, stepsLegacy: ['review'] } } };
  assert.equal(layers.stepProblem(old, 'review', 'alice/api'), null);
  assert.equal(layers.stepProblem({ ...old, repos: { 'alice/api': { steps: { review: 'zz-old-repo' } } } }, 'review', 'alice/api').code, 'stepUndeclared');
});

test('migrateSettings: a repository\'s own skills become its picks for the steps they ran; one with arguments goes into a kept step skill', () => {
  const cfg = userSkills({ 'zz-declared-review': decl('step', 'pull-request', 'findings') });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-moved-'));
  const { saved, changed, failed } = layers.migrateSettings({ ...cfg, repos: {
    'alice/api': { cwd: '/w/api', skill: 'zz-declared-review', args: '{pr-number}', selfSkill: 'zz-old-self', selfArgs: '', fixSkill: 'zz-old-fix', fixArgs: '{pr-number} --repo {repo-name}' },
    'alice/web': { skill: '(prompt)', args: '', setup: 'npm ci' },
  } });
  assert.equal(changed, true);
  assert.deepEqual(failed, []);
  assert.deepEqual(saved.repos['alice/web'], { setup: 'npm ci' });
  const api = saved.repos['alice/api'];
  assert.equal(api.cwd, '/w/api');
  for (const k of ['skill', 'args', 'selfSkill', 'selfArgs', 'fixSkill', 'fixArgs']) assert.ok(!(k in api), k);
  // Declared: picked as it is; not declared: picked and marked as carried over
  assert.equal(api.steps.review, 'zz-declared-review');
  assert.equal(api.steps.selfReview, 'zz-old-self');
  assert.equal(api.steps.selfFix, 'zz-old-self');
  assert.deepEqual(api.stepsLegacy.sort(), ['selfFix', 'selfReview']);
  // With its own arguments: one kept step skill per pair of shapes, calling it with them, word for word
  assert.deepEqual([api.steps.fixPlan, api.steps.fixApply], ['kept:zz-old-fix-fixplan', 'kept:zz-old-fix-fixapply']);
  assert.deepEqual(Object.keys(saved.keptSkills), ['zz-old-fix-fixplan', 'zz-old-fix-fixapply']);
  assert.equal(saved.keptSkills['zz-old-fix-fixplan'].slot, 'fixPlan');
  assert.match(saved.keptSkills['zz-old-fix-fixplan'].body, /\/zz-old-fix \{pr-number\} --repo \{repo-name\}/);
  // It fits its steps, and nothing was written into a skills folder
  const after = { ...saved, workdir: cfg.workdir };
  assert.equal(layers.slotProblem(after, 'fixPlan', 'kept:zz-old-fix-fixplan'), null);
  assert.equal(layers.slotProblem(after, 'review', 'kept:zz-old-fix-fixplan').code, 'stepMismatch');
  assert.equal(layers.stepProblem(after, 'fixApply', 'alice/api'), null);
  assert.deepEqual(fs.readdirSync(path.join(cfg.workdir, '.claude', 'skills')), ['zz-declared-review']);
  assert.deepEqual(fs.readdirSync(home), []);
  assert.deepEqual(saved.stepsNotice.map((n) => [n.from, n.to.map((t) => `${t.slot}:${t.skill}`).join(' ')]), [
    ['alice/api: skill', 'review:zz-declared-review'],
    ['alice/api: selfSkill', 'selfReview:zz-old-self selfFix:zz-old-self'],
    ['alice/api: fixSkill', 'fixPlan:kept:zz-old-fix-fixplan fixApply:kept:zz-old-fix-fixapply'],
  ]);
  // Nothing left to move: the same settings again change nothing
  assert.equal(layers.migrateSettings(saved).changed, false);
});

test('migrateSettings: the user\'s own prompts go word for word into kept step skills picked for their steps; defaults just go', () => {
  const { sharedPrompt } = require('./defaults');
  // A skill of the user's by that name is not in the way: kept skills have their own names
  const cfg = userSkills({ 'review-prompt': [] });
  const review = 'Review {pr-url} like our team does:\n- check the migrations\n- answer in Japanese';
  const { saved, failed } = layers.migrateSettings({ ...cfg, steps: { review: 'docket-gits:step-review-line-comments' }, stepsLegacy: ['selfFix'], reviewPrompt: review, fixPrompt: '   ' }, { promptOf: sharedPrompt });
  assert.deepEqual(failed, []);
  assert.ok(!('reviewPrompt' in saved) && !('fixPrompt' in saved));
  // The prompt went before the workspace's pick, so it takes its place
  assert.deepEqual([saved.steps.review, saved.steps.selfReview, saved.steps.selfFix], ['kept:review-prompt', 'kept:review-prompt', 'kept:review-prompt-self-fix']);
  assert.deepEqual(saved.stepsLegacy, []);
  assert.ok(saved.keptSkills['review-prompt'].body.includes(review), 'the text, word for word');
  assert.deepEqual(saved.stepsNotice.map((n) => n.from), ['reviewPrompt']);
  // The skills folder has only what the user put there
  assert.deepEqual(fs.readdirSync(path.join(cfg.workdir, '.claude', 'skills')), ['review-prompt']);
  // A default an earlier version saved is no text of the user's: it just goes, and nothing is kept
  const earlier = ['Please review PR {pr-url}.', '', '- Check the overview with `docket-act view` and the changes with `docket-act diff`. Read the surrounding code if needed.', '- List what should be fixed in terms of correctness (bugs, edge cases, error handling), security, performance and readability. Avoid matters of taste.', '- Give each one a severity of must (breaks if not fixed) / want (better fixed) / imo (opinion) / nit (minor).', '- Attach the file and the line number in the diff to each finding, and write concretely why it is a problem and how to fix it.'].join('\n');
  const quiet = layers.migrateSettings({ ...cfg, reviewPrompt: earlier, fixPrompt: '' }, { promptOf: sharedPrompt });
  assert.ok(!('reviewPrompt' in quiet.saved));
  assert.deepEqual(quiet.saved.stepsNotice, []);
  assert.deepEqual(quiet.saved.keptSkills, {});
});

test('migrateSettings: moving the same settings again (a start that stopped before saving, or an import) keeps no second copy', () => {
  const old = { agent: 'claude', repos: {}, reviewPrompt: 'Review {pr-url} our way.', fixPrompt: 'Fix {pr-url} our way.' };
  const first = layers.migrateSettings(old).saved;
  // The same old settings over what was moved already: the same names, the same texts
  const again = layers.migrateSettings({ ...old, keptSkills: first.keptSkills }).saved;
  assert.deepEqual(again.keptSkills, first.keptSkills);
  assert.deepEqual(again.steps, first.steps);
  // Another text for the same step under a taken name gets a name of its own, and the first is kept
  const other = layers.migrateSettings({ agent: 'claude', repos: {}, reviewPrompt: 'Review {pr-url} another way.', keptSkills: first.keptSkills }).saved;
  assert.equal(other.steps.review, 'kept:review-prompt-2');
  assert.equal(other.keptSkills['review-prompt'].body, first.keptSkills['review-prompt'].body);
  assert.match(other.keptSkills['review-prompt-2'].body, /another way/);
});

test('kept step skills: a run starts with the text itself, given the pull request; copying one to the user\'s skills happens only on request', () => {
  const { saved } = layers.migrateSettings({ agent: 'opencode', repos: {}, reviewPrompt: 'Review {pr-url} for SQL injection first.' });
  const pr = { repo: 'alice/api', url: 'https://github.com/alice/api/pull/7' };
  for (const agent of ['claude', 'opencode', 'hermes']) {
    const head = layers.stepHead({ ...saved, agent }, 'review', pr);
    assert.ok(!head.startsWith('/'), 'no skill is called: no folder an AI reads has it');
    assert.match(head, /Input \(pull-request\): https:\/\/github\.com\/alice\/api\/pull\/7/);
    assert.match(head, /Review \{pr-url\} for SQL injection first\./);
  }
  // Listed beside the user's own, for the steps they fit
  assert.deepEqual(layers.keptSteps(saved).map((s) => [s.name, s.kept, s.input, s.output]), [
    ['kept:review-prompt', true, 'pull-request', 'findings'], ['kept:review-prompt-self-fix', true, 'agreed-findings', 'handback'],
  ]);
  // A pick of one that is not kept: refused, and a run of it stops (stepProblem)
  assert.equal(layers.slotProblem(saved, 'review', 'kept:zz-gone').code, 'stepNotFound');
  assert.equal(layers.stepProblem({ ...saved, steps: { review: 'kept:zz-gone' } }, 'review').code, 'stepNotFound');
  // Copy to my skills: a declared step skill of the user's own, next to any of the same name; picks don't change
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-kept-'));
  fs.mkdirSync(path.join(dir, 'review-prompt'));
  const name = layers.copyKept(saved, 'kept:review-prompt', dir);
  assert.equal(name, 'review-prompt-2');
  const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');
  assert.deepEqual(skills.declared(skills.parseFrontMatter(text).meta), { layer: 'step', input: 'pull-request', output: 'findings', uses: [] });
  assert.ok(text.includes('Review {pr-url} for SQL injection first.'));
  assert.throws(() => layers.copyKept(saved, 'kept:zz-gone', dir), { code: 'unknown' });
});

test('the setup step: its own step skill by default, or one of the user\'s of its shapes; a repository\'s setup command moves onto it once', () => {
  assert.equal(layers.stepRef({}, 'setup', 'alice/api'), 'docket-gits:step-setup');
  assert.equal(layers.slotProblem({}, 'setup', 'docket-gits:step-setup'), null);
  assert.equal(layers.slotProblem({}, 'setup', 'docket-gits:step-review').code, 'stepMismatch');
  // A skill of the user's that declares its shapes fits it (setupstep.js runs what it gives in the setup sandbox)
  const cfg = userSkills({ 'zz-my-setup': decl('step', 'worktree', 'setup-result'), 'zz-review': decl('step', 'pull-request', 'findings') });
  assert.equal(layers.slotProblem(cfg, 'setup', 'zz-my-setup'), null);
  assert.equal(layers.slotProblem(cfg, 'setup', 'zz-review').code, 'stepMismatch');
  assert.equal(layers.checkAnswer('setup-result', { ok: false, output: 'npm ERR! 404' }), null);
  assert.match(layers.checkAnswer('setup-result', { output: 'x' }), /ok/);
  const old = { repos: { 'alice/api': { setup: 'npm ci', test: 'npm test' }, 'alice/web': { setup: '  ' } }, stepsNotice: [] };
  const { saved, changed } = layers.migrateSetup(old);
  assert.equal(changed, true);
  assert.deepEqual(saved.repos['alice/api'], { setup: 'npm ci', test: 'npm test', steps: { setup: 'docket-gits:step-setup' } });
  assert.deepEqual(saved.repos['alice/web'], { setup: '  ' });
  assert.deepEqual(saved.stepsNotice.map((n) => [n.from, n.to[0].skill]), [['alice/api: setup', 'docket-gits:step-setup']]);
  // Once: started again, nothing moves and no second notice
  assert.deepEqual(layers.migrateSetup(saved), { saved, changed: false });
});

test('checkAnswer: a finding may name the commit that fixed it, and the code step the findings it fixed', () => {
  const f = { severity: 'want', title: 't', body: 'b', fix: 'f', path: 'a.js', line: 1 };
  assert.equal(layers.checkAnswer('findings', { findings: [{ ...f, fixed: 'abc1234' }] }), null);
  assert.match(layers.checkAnswer('findings', { findings: [{ ...f, fixed: 3 }] }), /fixed is not a commit/);
  assert.equal(layers.checkAnswer('code', { summary: 's', fixed: [{ n: 1, commit: 'abc1234' }] }), null);
  assert.match(layers.checkAnswer('code', { summary: 's', fixed: [{ n: '1', commit: 'abc' }] }), /fixed is not a list/);
});

test('checkAnswer: the plan\'s issues to draft, when given, are a list of titled issues', () => {
  const { checkAnswer } = require('./layers');
  const base = { plan: 'x', tickets: [{ title: 't', body: 'b' }] };
  assert.equal(checkAnswer('plan', { ...base, issues: [{ title: 'A', body: '', children: [{ title: 'B' }] }] }), null);
  assert.match(checkAnswer('plan', { ...base, issues: {} }), /issues is not a list/);
  assert.match(checkAnswer('plan', { ...base, issues: [{ body: 'x' }] }), /issue 1 has no title/);
  assert.match(checkAnswer('plan', { ...base, issues: [{ title: 'A', children: [{ title: '' }] }] }), /issue 1\.1 has no title/);
  assert.equal(checkAnswer('plan', { ...base, issues: [{ title: 'A', tickets: [1] }] }), null);
  assert.match(checkAnswer('plan', { ...base, issues: [{ title: 'A', tickets: 1 }] }), /issue 1's tickets is not a list/);
});
