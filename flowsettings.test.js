'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const flowsettings = require('./flowsettings');
const requirements = require('./requirements');
const { sampleViews, supplementText } = require('./flowtexts');
const { sanitizeConfig, claudeArgs } = require('./server');

test('requirement checks: a list is kept item by item, and one item that cannot be kept refuses the list', () => {
  const { views } = flowsettings.checkViews([
    { id: 'done', name: ' Done when ', how: 'section', required: true },
    { name: 'Permissions', how: 'content', check: 'Who may use it?', when: 'It reads user data', required: 'yes' },
    { id: 'done', name: 'Same id', how: 'section', check: 'Notes', when: 'ignored for a section' },
  ]);
  assert.deepEqual(views.map((v) => [v.name, v.how, v.check, v.when, v.required]), [
    ['Done when', 'section', 'Done when', '', true],
    ['Permissions', 'content', 'Who may use it?', 'It reads user data', false],
    ['Same id', 'section', 'Notes', '', false],
  ]);
  assert.equal(new Set(views.map((v) => v.id)).size, 3);
  assert.deepEqual(flowsettings.checkViews([{ name: 'x', how: 'content' }]), { error: 'check', at: 0 });
  assert.deepEqual(flowsettings.checkViews([{ name: 'ok', how: 'section' }, { name: 'x', how: 'guess' }]), { error: 'how', at: 1 });
  // Never edited: the samples in the screen's language
  assert.equal(flowsettings.viewsOf({ uiLang: 'ko' })[0].name, sampleViews('ko')[0].name);
  assert.equal(flowsettings.viewsOf({ flowViews: [] }).length, 0);
  for (const lang of ['ko', 'ja', 'en']) assert.deepEqual(sampleViews(lang).map((v) => [v.id, v.how, v.required]), sampleViews('en').map((v) => [v.id, v.how, v.required]));
});

test('requirement checks: sections are found by heading, content checks by the AI\'s answer, and a missing answer is a failed check', () => {
  const views = [
    { id: 'done', name: 'Done when', how: 'section', check: 'Done when', required: true },
    { id: 'bg', name: 'Background', how: 'section', check: 'Background', required: false },
    { id: 'perm', name: 'Permissions', how: 'content', check: 'Who may use it?', required: true },
    { id: 'perf', name: 'Performance', how: 'content', check: 'Lots of data?', required: false },
  ];
  const text = '# Export\n\n**Done when:**\nA file downloads.';
  assert.ok(flowsettings.hasSection(text, 'done when'));
  assert.ok(!flowsettings.hasSection(text, 'Background'));
  const answer = { results: [
    { id: 'perm', applies: true, covered: false, question: 'Who may export?', why: 'Orders are private.', quote: 'export', note: '' },
    { id: 'perf', applies: false, covered: false, question: '', why: '', quote: '', note: 'One file only.' },
  ] };
  const out = requirements.checkOutcome(text, views, answer);
  assert.deepEqual(out.questions.map((q) => [q.id, q.how, q.required, q.title || q.text]), [['bg', 'section', false, 'Background'], ['perm', 'content', true, 'Who may export?']]);
  assert.deepEqual(out.passed, [{ name: 'Done when', verdict: 'present', note: '' }, { name: 'Performance', verdict: 'na', note: 'One file only.' }]);
  assert.throws(() => requirements.checkOutcome(text, views, { results: [answer.results[0]] }), /no result for the check "Performance"/);
});

test('the start gate: answers go under the text it pins, required questions must be answered, and a stale check stops it', () => {
  const text = '# Export\nUsers export orders.';
  const questions = [
    { id: 'done', name: 'Done when', how: 'section', required: true, title: 'Done when' },
    { id: 'perm', name: 'Permissions', how: 'content', required: false, text: 'Who may export?' },
  ];
  const req = { ...requirements.create({ kind: 'paste', repo: 'alice/shop', base: 'main', text }), check: { status: 'done', hash: requirements.hashOf(text), questions, passed: [] } };
  const seen = requirements.hashOf(text);
  assert.throws(() => requirements.pin(req, seen), (e) => e.code === 'unanswered' && e.question === 'done');
  assert.throws(() => requirements.pin(req, seen, 1, { answers: { done: 'A file downloads.' } }), (e) => e.code === 'unanswered' && e.question === 'perm');
  assert.throws(() => requirements.pin(req, seen, 1, { answers: { done: 'x'.repeat(requirements.MAX_ANSWER + 1) } }), /longer than/);
  const pinned = requirements.pin(req, seen, 1, { answers: { done: 'A file downloads.' }, skipped: ['perm'], lang: 'ja' });
  const ja = supplementText('ja');
  assert.equal(pinned.pinned.text, `${text}\n\n## ${ja.title}\n\n### Done when\n\nA file downloads.\n\n## ${ja.skipped}\n\n- Permissions: Who may export?\n`);
  assert.equal(pinned.pinned.hash, requirements.hashOf(pinned.pinned.text));
  // Nothing to ask: the text is pinned as it is
  const clean = { ...req, check: { ...req.check, questions: [] } };
  assert.equal(requirements.pin(clean, seen).pinned.text, text);
  // Checks that ran on another text, still run, or failed don't open the gate; editing the draft drops them
  for (const check of [{ ...req.check, hash: requirements.hashOf('older') }, { ...req.check, status: 'running' }, { ...req.check, status: 'failed' }, null]) {
    assert.throws(() => requirements.pin({ ...clean, check }, seen), (e) => e.code === 'unchecked');
  }
  assert.equal(requirements.editDraft(clean, `${text}!`).check, null);
});

test('waits and rounds: only the flow\'s steps, within their bounds, and the warning never after the stop', () => {
  assert.deepEqual(flowsettings.cleanHuman({ plan: true, test: true, merge: true, code: 'yes', report: false }), { plan: true, test: true });
  assert.deepEqual(flowsettings.limitsOf({}), { human: {}, warn: 5, stop: 15, loopRounds: 3 });
  assert.deepEqual(flowsettings.limitsOf({ flowWarnRounds: 9, flowStopRounds: 4, flowLoopRounds: 99, flowHuman: { report: true } }), { human: { report: true }, warn: 4, stop: 4, loopRounds: 10 });
  assert.equal(flowsettings.cleanRounds('flowStopRounds', 0), 1);
  assert.equal(flowsettings.cleanRounds('flowStopRounds', 1000), 50);
});

test('step methods: a repository\'s own cell, else the default row, else the workspace\'s AI; a removed method empties its cells', () => {
  const methods = flowsettings.cleanMethods([
    { id: 'local', name: 'Local', agent: 'opencode', model: 'qwen', effort: 'high' },
    { id: 'opus', name: 'Opus', agent: 'claude', model: 'opus', effort: 'max' },
    { name: 'Bad', agent: 'gpt' },
    { name: '', agent: 'claude' },
  ]);
  assert.deepEqual(methods.map((m) => [m.id, m.agent, m.effort]), [['local', 'opencode', ''], ['opus', 'claude', 'max']]);
  const table = flowsettings.cleanStepMethods({ default: { code: 'opus', review: 'opus', plan: 'gone' }, repos: { 'alice/shop': { report: 'local' }, 'bob/x': { code: 'gone' } } }, methods);
  assert.deepEqual(table, { default: { code: 'opus' }, repos: { 'alice/shop': { report: 'local' } } });
  const cfg = { flowMethods: methods, flowStepMethods: { default: { code: 'opus', report: 'opus' }, repos: { 'alice/shop': { report: 'local' } } } };
  assert.equal(flowsettings.methodFor(cfg, 'report', 'alice/shop').agent, 'opencode');
  assert.equal(flowsettings.methodFor(cfg, 'report', 'bob/x').agent, 'claude');
  assert.equal(flowsettings.methodFor(cfg, 'plan', 'alice/shop'), null);
  assert.equal(flowsettings.methodFor({ ...cfg, flowMethods: [] }, 'code', 'alice/shop'), null);
});

test('presets: kept field by field, chosen per repository, and turned into the rules steps follow and a requirement', () => {
  const [p] = flowsettings.cleanPresets([{ id: 'nuxt', name: 'Nuxt', lint: 'ESLint vue\r\n', structure: 'logic/ imports no Vue', rules: 'One component per file', extra: 1 }, { name: '' }]);
  assert.deepEqual(Object.keys(p), ['id', 'name', 'lint', 'structure', 'rules']);
  assert.equal(flowsettings.ruleCount(p), 3);
  const cfg = { flowPresets: [p], repos: { 'alice/web': { preset: 'nuxt' }, 'alice/api': {} } };
  assert.equal(flowsettings.presetFor(cfg, 'alice/web').name, 'Nuxt');
  assert.equal(flowsettings.presetFor(cfg, 'alice/api'), null);
  assert.match(flowsettings.presetBlock(p), /preset "Nuxt"[\s\S]*### Structure rules\nlogic\/ imports no Vue/);
  const text = flowsettings.presetRequirement(p, 'alice/web');
  assert.match(text, /^# Add the Nuxt rules to alice\/web as checks/);
  assert.ok(flowsettings.hasSection(text, 'Done when'));
  assert.ok(flowsettings.hasSection(text, 'Background'));
  for (const s of flowsettings.SAMPLE_PRESETS) assert.deepEqual(flowsettings.cleanPresets([s])[0], s);
});

test('sanitizeConfig: the flow\'s settings are kept only in their shape', () => {
  const out = sanitizeConfig({
    flowViews: [{ name: 'Done when', how: 'section' }], flowHuman: { plan: true, merge: true }, flowStopRounds: 500, flowLoopRounds: -3,
    flowMethods: [{ id: 'm', name: 'Local', agent: 'hermes', model: 'q', effort: 'low' }], flowStepMethods: { default: { check: 'm', code: 'x' } },
    flowPresets: [{ name: 'Node', lint: 'ESLint' }], repos: { 'alice/shop': { preset: 'bad id!' }, 'alice/web': { preset: 'node' } },
  });
  assert.equal(out.flowViews[0].check, 'Done when');
  assert.deepEqual(out.flowHuman, { plan: true });
  assert.equal(out.flowStopRounds, 50);
  assert.equal(out.flowLoopRounds, 1);
  assert.deepEqual(out.flowStepMethods, { default: { check: 'm' }, repos: {} });
  assert.equal(out.flowPresets[0].name, 'Node');
  assert.ok(!('preset' in out.repos['alice/shop']));
  assert.equal(out.repos['alice/web'].preset, 'node');
  // A list with an item that can't be kept is not saved; null brings the samples back
  assert.ok(!('flowViews' in sanitizeConfig({ flowViews: [{ name: '', how: 'section' }] })));
  assert.equal(sanitizeConfig({ flowViews: null }).flowViews, null);
});

test('question-and-answer steps can only read their skills\' files, and run with the plugin so their skill is there', () => {
  const args = claudeArgs('ask', { cwd: '/tmp/empty', workdir: '/tmp' }, { repos: {}, runMaxTurns: 7 }, 'alice/shop', null, { dir: '/plugin', skills: '/plugin/skills' });
  // A step skill follows the function skills it uses from their files, so the one tool is Read, allowed in the skills only
  assert.equal(args[args.indexOf('--tools') + 1], 'Read');
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.allow, ['Read(//plugin/skills/**)']);
  // The working directory (the user's clones) is not added: the step reads someone else's text and nothing of the user's
  assert.ok(!args.includes('--add-dir'));
  assert.ok(!args.includes('Bash'));
  assert.ok(!args.includes('acceptEdits'));
  assert.equal(args[args.indexOf('--max-turns') + 1], '7');
  assert.ok(args.includes('--plugin-dir'));
  // The plugin ships the check skill with a contract docket-gits reads
  const skill = fs.readFileSync(path.join(__dirname, 'skills', 'check-requirement', 'SKILL.md'), 'utf8');
  assert.match(skill, /docket-gits-output: requirement-check/);
});

test('sectionItems: a section\'s list items, or its paragraphs, up to the next heading of its level', () => {
  const doc = '# Export\nUsers export orders.\n\n## Done when\n- A CSV downloads from /export\n  with one row per order\n* An empty list gives a header only\n### Notes on done\n1. Kept under its subheading\n## Background\n- not this';
  assert.deepEqual(flowsettings.sectionItems(doc, 'done when'), ['A CSV downloads from /export with one row per order', 'An empty list gives a header only', 'Kept under its subheading']);
  assert.deepEqual(flowsettings.sectionItems('**Done when:**\nThe export works.\n\nIt is fast.\n# Next', 'Done when'), ['The export works.', 'It is fast.']);
  assert.deepEqual(flowsettings.sectionItems(doc, 'Missing'), []);
  assert.equal(flowsettings.sectionItems(`## Done when\n${Array.from({ length: 40 }, (_, i) => `- c${i}`).join('\n')}`, 'Done when').length, 30);
});
