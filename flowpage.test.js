'use strict';

// The requirements page (flowpage.js) drawn with the real strings (i18n.js) in a bare context: where cards go, what
// a card's dialog offers, and what the flow's settings pane edits
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const requirements = require('./requirements');

function page(boardData) {
  const els = {};
  const el = (id) => (els[id] ||= { id, innerHTML: '', open: false, showModal() { this.open = true; }, close() { this.open = false; }, contains: () => false, querySelectorAll: () => [] });
  const ctx = {
    navigator: { language: 'en' }, localStorage: { getItem: () => null }, console,
    document: { documentElement: {}, addEventListener() {}, activeElement: null, querySelectorAll: () => [] },
    $: (sel) => el(sel.replace(/^#/, '')),
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    safeUrl: (u) => (/^https:\/\//i.test(u || '') ? u : '#'),
    armedLabel: (id, normal) => normal, armed: null, board: boardData, toast() {}, load: async () => {}, api: async () => ({}),
    structuredClone,
  };
  vm.createContext(ctx);
  for (const f of ['i18n.js', 'flowsteps.js', 'flowpage.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), ctx, { filename: f });
  // app.js' errHtml: the translated error, and a link where the OS sandbox is missing
  vm.runInContext("globalThis.errHtml = (e) => esc(errText(e))", ctx);
  return { ctx, el, run: (code) => vm.runInContext(code, ctx) };
}

const job = (patch) => ({ state: 'running', step: 'plan', round: 0, warn: false, rounds: [], tickets: [], open: [], logs: [], plan: null, pr: null, gate: null, merged: null, report: null, hold: null, after: null, ...patch });
const req = (id, patch = {}) => {
  const draft = patch.draft ?? '# Export\nUsers export orders.';
  return { id, title: `Req ${id}`, repo: 'alice/shop', base: 'main', source: { kind: 'paste', name: '', ref: '' }, draft, draftHash: requirements.hashOf(draft), pinned: null, reading: null, check: null, job: null, createdAt: 1, ...patch };
};
const pinned = { text: 'Pinned text', hash: 'a'.repeat(64), at: 1 };

test('a check or a reading that runs shows how long it has run, on the card and in its dialog', () => {
  const draft = '# Export\nUsers export orders.';
  const list = [
    req('c', { check: { status: 'running', hash: requirements.hashOf(draft), questions: [], passed: [], at: Date.now() - 192_000 } }),
    req('r', { draft: '', reading: { status: 'running', at: Date.now() - 42_000 } }),
    // Saved by an earlier version, without the start: no time shown
    req('o', { check: { status: 'running', hash: requirements.hashOf(draft), questions: [], passed: [] } }),
  ];
  const p = page({ requirements: list, config: { repos: {} } });
  assert.match(p.ctx.reqChips(list[0]), /Checking \(3 min 12 s\)/);
  assert.match(p.ctx.reqChips(list[1]), /\(42 s\)/);
  assert.match(p.ctx.reqChips(list[2]), /Checking</);
  p.run("reqOpen = { id: 'c', tab: null, shown: '' }; renderReqDialog()");
  const dlg = p.el('req-dlg').innerHTML;
  assert.match(dlg, /Checking \(3 min 12 s\)/);
  assert.match(dlg, /all at once/);
});

test('requirements board: each card in its lane, the ones waiting for the user marked, and titles escaped', () => {
  const qs = [{ id: 'done', name: 'Done when', how: 'section', required: true, title: 'Done when' }];
  const list = [
    req('a', { title: '<img src=x onerror=alert(1)>' }),
    req('b', { check: { status: 'done', hash: requirements.hashOf('# Export\nUsers export orders.'), questions: qs, passed: [] } }),
    req('c', { pinned, job: job({ step: 'loop', round: 2 }) }),
    req('d', { pinned, job: job({ step: 'gate', state: 'held', hold: 'gate' }) }),
    req('e', { pinned, job: job({ step: 'done', state: 'held', hold: 'human', after: 'report' }) }),
    req('f', { pinned, job: job({ step: 'done', state: 'done', merged: { sha: 'b'.repeat(40) } }) }),
  ];
  const p = page({ requirements: list, config: { repos: { 'alice/shop': {} } } });
  assert.deepEqual(list.map((r) => p.ctx.reqLane(r)), ['intake', 'intake', 'develop', 'merge', 'human', 'done']);
  assert.deepEqual(list.map((r) => p.ctx.reqAttn(r)), [false, true, false, true, true, false]);
  p.run('renderRequirements()');
  const html = p.el('requirements').innerHTML;
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /Needs a look \(3\)/);
  for (const l of ['Intake', 'Plan', 'Develop', 'Merge', 'Your check', 'Done']) assert.match(html, new RegExp(`${l}<span class="count">`));
  assert.match(html, /Waiting after: Report/);
  assert.match(html, /Round 2/);
  // No "a · b · c" lines: facts are chips of their own
  assert.doesNotMatch(html, / · /);
  // The filter shows only the cards that need the user
  p.run('reqAttnOnly = true; reqShown = ""; renderRequirements()');
  assert.equal((p.el('requirements').innerHTML.match(/data-req-open=/g) || []).length, 3);
});

test('a card before the start: the text beside the questions, and Start only once the checks ran on that text', () => {
  const draft = '# Export\nUsers export orders.';
  const qs = [{ id: 'done', name: 'Done when', how: 'section', required: true, title: 'Done when' }, { id: 'perm', name: 'Permissions', how: 'content', required: false, text: 'Who may export?', why: 'Orders are private.', quote: 'export' }];
  const fresh = req('a', { check: { status: 'done', hash: requirements.hashOf(draft), questions: qs, passed: [{ name: 'Background', verdict: 'na', note: 'n/a' }] } });
  const stale = req('b', { check: { ...fresh.check, hash: requirements.hashOf('older text') } });
  const running = req('c', { check: { status: 'running', hash: requirements.hashOf(draft), questions: [], passed: [] } });
  const p = page({ requirements: [fresh, stale, running], config: { repos: {} } });
  const body = (id) => {
    p.run(`reqOpen = { id: '${id}', tab: null, shown: '' }; renderReqDialog()`);
    return p.el('req-dlg').innerHTML;
  };
  const a = body('a');
  assert.match(a, /data-req-draft="a"/);
  assert.match(a, /no section titled <b>Done when<\/b>/);
  assert.match(a, /Who may export\?/);
  // A required question has no skip box; the other does
  assert.equal((a.match(/data-req-skip=/g) || []).length, 1);
  assert.match(a, /data-req-skip="perm"/);
  assert.match(a, /class="primary" data-req-start="a" >/);
  assert.match(body('b'), /data-req-start="b" disabled/);
  const c = body('c');
  assert.match(c, /data-req-start="c" disabled/);
  assert.match(c, /Checking/);
  assert.doesNotMatch(c, /data-req-check=/);
});

test('a card that waits for the user: what to decide comes first, with the button that goes on', () => {
  const list = [
    req('h', { pinned, job: job({ step: 'code', state: 'held', hold: 'human', after: 'plan', plan: 'Add /export', tickets: [{ title: 'Route', body: 'Add it' }] }) }),
    req('g', { pinned, job: job({ step: 'gate', state: 'held', hold: 'gate', gate: { sha: 'c'.repeat(40), risky: ['package.json'], approved: false, off: false } }) }),
    req('x', { pinned, job: job({ step: 'code', state: 'failed', error: '<b>boom</b>' }) }),
    req('u', { pinned, job: job({ step: 'test', state: 'held', hold: 'base_unknown', baseUnknown: { why: 'run', error: 'bad <ref>' } }) }),
    req('n', { pinned, job: job({ step: 'plan', state: 'failed', error: { code: 'workdirMissing' } }) }),
    req('c', { check: { status: 'failed', error: { code: 'workdirMissing' }, questions: [], passed: [] } }),
    req('d', { pinned, job: job({ step: 'done', state: 'done', merged: { sha: 'b'.repeat(40) }, report: { title: 'Exported', body: 'All good' } }) }),
    req('s', { pinned, job: job({ step: 'done', state: 'done', merged: { sha: 'e'.repeat(40) }, report: { title: 'Shown', body: 'ok' }, evidence: { sha: 'e'.repeat(40), items: [{ title: 'Export <works>', how: 'API log', result: 'GET /export 200', files: ['logs/a.txt'] }] } }) }),
  ];
  const p = page({ requirements: list, config: { repos: {} } });
  const open = (id, tab = null) => {
    p.run(`reqOpen = { id: '${id}', tab: ${tab ? `'${tab}'` : 'null'}, shown: '' }; renderReqDialog()`);
    return p.el('req-dlg').innerHTML;
  };
  const h = open('h');
  assert.ok(h.indexOf('req-decide') < h.indexOf('req-tabs'));
  assert.match(h, /look after this step: Plan/);
  assert.match(h, /data-req-held="approve"[^>]*>Go on</);
  assert.match(open('g'), /<code>package\.json<\/code>/);
  assert.match(open('g'), /data-req-held="approve"[^>]*>Approve/);
  // Failures that can't be told apart from the base branch's: why, test again first, or take them as the change's own
  const u = open('u');
  assert.match(u, /couldn't be checked/);
  assert.match(u, /The tests of the base branch \(main\) could not run: bad &lt;ref&gt;/);
  assert.ok(u.indexOf('data-req-held="resume"') < u.indexOf('data-req-held="approve"'));
  assert.match(u, /data-req-held="approve"[^>]*>Treat them as this change's and fix them/);
  const x = open('x');
  assert.match(x, /&lt;b&gt;boom/);
  assert.match(x, /data-req-restart="x"/);
  // A step that failed for an error the page translates says why, in words, in the job and in the check
  for (const id of ['n', 'c']) {
    const n = open(id);
    assert.match(n, /No working directory set/);
    assert.doesNotMatch(n, /workdirMissing|\[object Object\]/);
  }
  // A finished card opens on its report; the plan tab lists the tickets
  assert.match(open('d'), /<h4>Exported<\/h4>/);
  assert.doesNotMatch(open('d'), /What was shown/);
  // What the show step showed, with how, escaped, under the report
  const s = open('s');
  assert.match(s, /What was shown <code>eeeeeee<\/code>/);
  assert.match(s, /<b>Export &lt;works&gt;<\/b> <span class="muted">\(API log\)<\/span>/);
  assert.match(s, /<code>logs\/a\.txt<\/code>/);
  assert.match(open('h', 'plan'), /<b>Route<\/b>/);
});

test('a card held because the same failure came back: what still fails, Resume, and each premise check in its round', () => {
  const tests = { pass: false, command: 'npm test', output: '', sha: 'a'.repeat(40) };
  const sigs = ['test:greets <b>', 'file:src/a.js'];
  const rounds = [1, 2, 3].map((n) => ({ round: n, code: `fix ${n}`, findings: [], tests }));
  rounds.push({ round: 4, code: 'fix 4', findings: [], tests, premise: { signatures: sigs, rounds: [1, 2, 3], assumed: 'Routes <load> first', check: 'printed them', result: 'they load last', held: false, missing: false } });
  rounds.push({ round: 5, code: 'fix 5', findings: [], tests, premise: { signatures: ['tests:npm test'], rounds: [2, 3, 4], missing: true } });
  const list = [req('r', { pinned, job: job({ step: 'code', state: 'held', hold: 'repeat', round: 5, rounds, stuck: sigs }) })];
  const p = page({ requirements: list, config: { repos: {} } });
  p.run("reqOpen = { id: 'r', tab: null, shown: '' }; renderReqDialog()");
  const h = p.el('req-dlg').innerHTML;
  const decide = h.slice(h.indexOf('req-decide'), h.indexOf('req-tabs'));
  assert.match(decide, /The same failure kept coming back/);
  assert.match(decide, /<li><code>greets &lt;b&gt;<\/code><\/li><li>findings on <code>src\/a\.js<\/code><\/li>/);
  assert.match(decide, /data-req-held="resume"[^>]*>Resume</);
  p.run("reqOpen = { id: 'r', tab: 'progress', shown: '' }; renderReqDialog()");
  const g = p.el('req-dlg').innerHTML;
  assert.match(g, /The same failure came back: checked the premise: <code>greets &lt;b&gt;<\/code>, findings on <code>src\/a\.js<\/code>/);
  assert.match(g, /Routes &lt;load&gt; first → printed them: they load last <span class="chip off">the premise was wrong<\/span>/);
  assert.match(g, /the test command <code>npm test<\/code> \(its failing tests can't be read by name\)/);
  assert.match(g, /The code step didn't say which premise it checked\./);
  // Only the rounds that checked a premise say so
  const table = g.slice(g.indexOf('req-rounds'));
  assert.equal(table.match(/checked the premise/g).length, 2);
  assert.match(table, /<td class="req-text">fix 1<\/td>/);
});

test('the independent review: its findings apart in the rounds, and the AI table says when it is the code\'s AI', () => {
  const tests = { pass: true, command: 'npm test', output: '', sha: 'a'.repeat(40) };
  const rounds = [
    { round: 1, code: 'r1', tests, findings: [{ severity: 'must', title: 'a', by: 'loop' }], verify: 'skipped' },
    { round: 2, code: 'r2', tests, findings: [{ severity: 'must', title: 'b', by: 'verify' }], verify: { by: 'Other <model>', same: false } },
    { round: 3, code: 'r3', tests, findings: [], verify: { by: null, same: true } },
    { round: 4, code: 'r4', tests, findings: [{ severity: 'want', title: 'c' }] },
  ];
  const list = [req('v', { pinned, job: job({ step: 'test', round: 4, rounds }) })];
  const p = page({ requirements: list, config: { repos: {} } });
  p.run("reqOpen = { id: 'v', tab: 'progress', shown: '' }; renderReqDialog()");
  const rows = p.el('req-dlg').innerHTML.split('<tr>').slice(2);
  assert.match(rows[0], /<td>1 <div class="muted">Independent review: not run \(the review loop left findings\)<\/div><\/td>/);
  assert.match(rows[1], /<td>0 <div class="muted">Independent review \(Other &lt;model&gt;\): 1<\/div><\/td>/);
  assert.match(rows[2], /Independent review \(Workspace's AI\): 0 <span class="chip off">same AI as the code<\/span>/);
  // A round of before (no verify, findings without by) shows its count as it did
  assert.match(rows[3], /<td>1<\/td><\/tr>/);

  // The table of which AI runs each step: marked where the review runs with the code's or the loop's AI and model
  p.ctx.cfg = { repos: { 'alice/shop': {}, 'alice/web': {} }, flowViews: null, flowHuman: {}, agent: 'claude',
    flowMethods: [{ id: 'm1', name: 'Local', agent: 'opencode', model: 'q', effort: '' }, { id: 'm2', name: 'Also local', agent: 'opencode', model: 'q', effort: '' }],
    flowStepMethods: { default: { verify: 'm1' }, repos: { 'alice/web': { code: 'm2' } } } };
  const html = p.run('FlowSettings.html(cfg)');
  const cellOf = (row) => html.match(new RegExp(`data-fsm="${row}\\|verify"[\\s\\S]*?</td>`))[0];
  assert.doesNotMatch(cellOf(''), /same AI as the code/);
  assert.doesNotMatch(cellOf('alice/shop'), /same AI as the code/);
  // Another method, but the same AI and model as the review's
  assert.match(cellOf('alice\\/web'), /same AI as the code/);
});

test('done conditions: a table in the plan tab, a count in the rounds, and the merged card says how many nothing confirmed', () => {
  const done = [
    { n: 1, text: 'GET /hello <says> hello', from: 'requirement', check: 'test', tests: ['says hello'], how: '', state: 'passed' },
    { n: 2, text: 'Looks friendly', from: 'requirement', check: 'show', tests: [], how: 'open /hello', state: 'not shown' },
    { n: 3, text: 'Fast', from: 'requirement', check: null, tests: [], how: '', state: 'none' },
  ];
  const tests = { pass: true, command: 'npm test', output: '', sha: 'a'.repeat(40) };
  const rounds = [{ round: 1, code: 'r1', tests, findings: [], done: { passed: 1, total: 1, missing: [] } }];
  const list = [
    req('m', { pinned, job: job({ step: 'done', state: 'done', plan: 'Add it', tickets: [{ title: 'Route', body: 'x' }], merged: { sha: 'b'.repeat(40) }, rounds, done }) }),
    req('p', { pinned, job: job({ step: 'done', state: 'done', plan: 'Add it', merged: { sha: 'c'.repeat(40) }, done: [{ ...done[0], from: 'plan' }] }) }),
    req('o', { pinned, job: job({ step: 'done', state: 'done', plan: 'Add it', merged: { sha: 'd'.repeat(40) } }) }),
  ];
  const p = page({ requirements: list, config: { repos: {} } });
  const open = (id, tab) => {
    p.run(`reqOpen = { id: '${id}', tab: '${tab}', shown: '' }; renderReqDialog()`);
    return p.el('req-dlg').innerHTML;
  };
  const plan = open('m', 'plan');
  assert.match(plan, /<h4>Done conditions<\/h4>/);
  assert.match(plan, /<td>1<\/td><td class="req-text">GET \/hello &lt;says&gt; hello<\/td><td><code>says hello<\/code><\/td><td><span class="chip ok">its tests passed<\/span>/);
  assert.match(plan, /<td>open \/hello<\/td><td><span class="chip off">not shown<\/span>/);
  assert.match(plan, /<span class="chip off">no check<\/span>/);
  assert.ok(plan.indexOf('Done conditions') < plan.indexOf('Tickets'));
  assert.match(open('p', 'plan'), /<h4>Done conditions \(the requirement has no done section: the plan wrote these\)<\/h4>/);
  assert.doesNotMatch(open('o', 'plan'), /Done conditions/);
  assert.match(open('m', 'progress'), /<div class="muted">Done conditions 1\/1<\/div>/);
  // On the board: the merged card whose conditions nothing confirmed says so; one with none or all confirmed doesn't
  const chips = (id) => p.run(`reqChips(board.requirements.find((r) => r.id === '${id}'))`);
  assert.match(chips('m'), /2 done conditions not confirmed/);
  assert.doesNotMatch(chips('p'), /not confirmed/);
  assert.doesNotMatch(chips('o'), /not confirmed/);
});

test('flow settings pane: samples until edited, waits per step, the step × repository table and presets', () => {
  const samples = [{ id: 'done', name: 'Done when', how: 'section', check: 'Done when', when: '', required: true }];
  const p = page({ requirements: [], config: { repos: { 'alice/shop': { preset: 'node' } } }, flow: { samples, presets: [{ id: 'node', name: 'Node.js', lint: 'ESLint', structure: '', rules: '' }] } });
  p.ctx.cfg = { repos: { 'alice/shop': { preset: 'node' }, 'alice/web': {} }, flowViews: null, flowHuman: { test: true }, flowMethods: [{ id: 'm1', name: 'Local', agent: 'opencode', model: 'q', effort: '' }], flowStepMethods: { default: { report: 'm1' }, repos: {} }, flowPresets: [{ id: 'node', name: 'Node.js', lint: 'ESLint\nPrettier', structure: '', rules: 'No console.log' }] };
  const html = p.run('FlowSettings.html(cfg)');
  assert.match(html, /These are samples/);
  assert.match(html, /data-fv="name" data-fv-i="0" maxlength="80" value="Done when"/);
  assert.match(html, /data-fh="test" checked/);
  assert.match(html, /data-fh="plan" >/);
  // Question steps and tool steps are told apart in the table's head
  assert.match(html, /Check<div class="muted">answers only<\/div>/);
  assert.match(html, /Code<div class="muted">uses tools<\/div>/);
  assert.match(html, /data-fsm="\|report"[^>]*><option value="" >Workspace's AI<\/option><option value="m1" selected>Local/);
  assert.match(html, /data-fsm="alice\/web\|code"/);
  // A repository's preset, its rule count, and "put in the repository" once saved
  assert.match(html, /<td>alice\/shop<\/td><td><select data-frp="alice\/shop">[\s\S]*?<\/select><\/td>\s*<td>3<\/td>/);
  assert.match(html, /data-frp-put="alice\/shop" >/);
  assert.match(html, /data-frp-put="alice\/web" disabled/);
  // Editing a sample makes the list the workspace's own
  p.run('FlowSettings.input({ dataset: { fv: "required", fvI: "0" }, type: "checkbox", checked: false }, cfg)');
  assert.equal(p.ctx.cfg.flowViews[0].required, false);
  assert.equal(p.ctx.board.flow.samples[0].required, true);
  // A cell set and cleared, a removed method takes its cells with it
  p.run('FlowSettings.input({ dataset: { fsm: "alice/web|code" }, value: "m1", classList: { toggle() {} } }, cfg)');
  assert.deepEqual(JSON.parse(JSON.stringify(p.ctx.cfg.flowStepMethods.repos['alice/web'])), { code: 'm1' });
  p.run('FlowSettings.click({ dataset: { fmI: "0" }, matches: (s) => s === "[data-fm-del]" }, cfg)');
  assert.deepEqual(JSON.parse(JSON.stringify(p.ctx.cfg.flowStepMethods)), { default: {}, repos: { 'alice/web': {} } });
});

test("flow settings pane: each repository's merge target with the AI's suggestion (used only when picked), merge method and commit rules", async () => {
  const p = page({ requirements: [], config: { repos: {} } });
  p.ctx.api = async (url) => (url === '/api/repos/base-suggestions' ? { suggestions: {
    'alice/shop': { status: 'done', base: 'develop', why: 'Most merges <b>went</b> there' }, 'alice/web': { status: 'running' }, 'alice/bad': { status: 'failed', error: 'no branches' } } } : {});
  p.ctx.cfg = { repos: { 'alice/shop': { mergeMethod: 'squash', commitPattern: '^feat: ' }, 'alice/web': {}, 'alice/bad': {}, 'alice/new': {} } };
  await p.run('FlowSettings.loadSuggestions()');
  const html = p.run('FlowSettings.html(cfg)');
  assert.match(html, /AI suggests <b>develop<\/b> \(Most merges &lt;b&gt;went&lt;\/b&gt; there\) <button data-frm-use="alice\/shop">Use it<\/button>/);
  assert.match(html, /data-frm="base" data-frm-repo="alice\/web" value=""[^>]*>[\s\S]{0,40}An AI is reading the branches/);
  assert.match(html, /No suggestion: no branches <button data-frm-ask="alice\/bad">Ask AI<\/button>/);
  assert.match(html, /<button data-frm-ask="alice\/new">Ask AI<\/button>/);
  assert.match(html, /data-frm="mergeMethod" data-frm-repo="alice\/shop"[^>]*><option value="merge" >Merge commit<\/option><option value="squash" selected>Squash/);
  assert.match(html, /data-frm="commitPattern" data-frm-repo="alice\/shop" value="\^feat: "/);
  // Nothing is taken until the user picks it; then the merge target is what is saved with the rest
  assert.equal(p.ctx.cfg.repos['alice/shop'].base, undefined);
  await p.run('FlowSettings.click({ dataset: { frmUse: "alice/shop" }, matches: () => false }, cfg)');
  assert.equal(p.ctx.cfg.repos['alice/shop'].base, 'develop');
  assert.doesNotMatch(p.run('FlowSettings.html(cfg)'), /data-frm-use="alice\/shop"/);
  p.run('FlowSettings.input({ dataset: { frm: "branchPattern", frmRepo: "alice/web" }, value: "feature/{id}" }, cfg)');
  assert.equal(p.ctx.cfg.repos['alice/web'].branchPattern, 'feature/{id}');
});

test('a requirement over two repositories: its card follows the part at work, and the dialog shows each part and its branch', () => {
  const two = req('m', {
    pinned, mergeMode: 'together',
    job: job({ step: 'done', state: 'done', merged: { sha: 'c'.repeat(40) }, pr: { repo: 'alice/shop', number: 7, url: 'https://github.com/alice/shop/pull/7' } }),
    more: [{ repo: 'alice/web', base: 'develop', job: job({ step: 'update', state: 'held', hold: 'gate', pr: { repo: 'alice/web', number: null, url: null, head: 'docket/req-m' } }) }],
  });
  const p = page({ requirements: [two], config: { repos: { 'alice/shop': {}, 'alice/web': {} } } });
  assert.equal(p.ctx.reqLane(two), 'merge');
  assert.equal(p.ctx.reqAttn(two), true);
  p.run('renderRequirements()');
  const card = p.el('requirements').innerHTML;
  assert.match(card, /alice\/shop<\/span><span class="chip">alice\/web/);
  assert.match(card, /Repository 2 of 2/);
  p.run(`reqOpen = { id: 'm', tab: 'progress', part: null, shown: '' }; renderReqDialog()`);
  const dlg = p.el('req-dlg').innerHTML;
  // The decision names its repository and answers for that part
  assert.match(dlg, /<b>alice\/web<\/b>: /);
  assert.match(dlg, /data-req-held="approve" data-req="m" data-req-part="1"/);
  assert.match(dlg, /data-req-part-tab="0"/);
  // Git only: the branch instead of a pull request; the update step by name
  assert.match(dlg, /alice\/web <code>docket\/req-m<\/code>/);
  assert.match(dlg, /Bring in the latest base/);
  p.run(`reqOpen = { id: 'm', tab: 'report', part: 0, shown: '' }; renderReqDialog()`);
  assert.match(p.el('req-dlg').innerHTML, /href="https:\/\/github.com\/alice\/shop\/pull\/7"/);
});

test('flow settings pane: checks imported from another workspace are added; one of the same name is replaced only when picked', async () => {
  const mine = [{ id: 'done', name: 'Done when', how: 'section', check: 'Done when', when: '', required: true }];
  const theirs = [
    { id: 'x1', name: 'done WHEN', how: 'content', check: 'Says how it is checked', when: '', required: false },
    { id: 'x2', name: 'Risks', how: 'content', check: 'Names what could go wrong', when: 'it changes data', required: true },
    { id: 'x3', name: '<b>Scope</b>', how: 'section', check: 'Scope', when: 'ignored', required: false },
  ];
  const asked = [];
  const toasts = [];
  const p = page({ requirements: [], config: { repos: {} }, flow: { samples: [] }, workspace: { id: 'w1' }, workspaces: [{ id: 'w1', name: 'Work' }, { id: 'w2', name: 'Team' }] });
  p.ctx.api = async (url) => { asked.push(url); return { views: structuredClone(theirs) }; };
  p.ctx.toast = (text) => toasts.push(text);
  p.ctx.cfg = { repos: {}, flowViews: structuredClone(mine) };
  const btn = (sel, dataset = {}) => `({ dataset: ${JSON.stringify(dataset)}, matches: (s) => s === ${JSON.stringify(sel)} })`;
  assert.match(p.run('FlowSettings.html(cfg)'), /<button data-fv-import>Import from another workspace<\/button>/);
  assert.equal(await p.run(`FlowSettings.click(${btn('[data-fv-import]')}, cfg)`), true);
  assert.deepEqual(asked, ['/api/flow/views?from=w2']);
  const box = p.run('FlowSettings.html(cfg)');
  // The other workspace's checks, escaped; the one named like a check here is marked and starts unpicked
  assert.match(box, /<option value="w2" selected>Team<\/option>/);
  assert.doesNotMatch(box, /<option value="w1"/);
  assert.match(box, /&lt;b&gt;Scope&lt;\/b&gt;/);
  assert.match(box, /data-fvi-i="0" (?!checked)[^>]*>[\s\S]*?Replaces the check of the same name/);
  assert.match(box, /data-fvi-i="1" checked/);
  assert.match(box, /data-fvi-i="2" checked/);
  // Adding without picking it keeps this workspace's check as it was
  assert.equal(await p.run(`FlowSettings.click(${btn('[data-fvi-add]')}, cfg)`), true);
  const kept = JSON.parse(JSON.stringify(p.ctx.cfg.flowViews));
  assert.deepEqual(kept[0], mine[0]);
  assert.deepEqual(kept.slice(1).map((v) => [v.name, v.how, v.check, v.when, v.required]), [['Risks', 'content', 'Names what could go wrong', 'it changes data', true], ['<b>Scope</b>', 'section', 'Scope', '', false]]);
  assert.ok(kept.slice(1).every((v) => !['x2', 'x3', 'done'].includes(v.id)));
  assert.match(toasts.at(-1), /Added 2, replaced 0/);
  assert.doesNotMatch(p.run('FlowSettings.html(cfg)'), /view-import/);
  // Picked on purpose, it replaces the check of the same name in place, keeping its id
  await p.run(`FlowSettings.click(${btn('[data-fv-import]')}, cfg)`);
  p.run('FlowSettings.input({ dataset: { fviI: "0" }, checked: true, matches: (s) => s === "[data-fvi-pick]" }, cfg)');
  p.run('FlowSettings.input({ dataset: { fviI: "1" }, checked: false, matches: (s) => s === "[data-fvi-pick]" }, cfg)');
  p.run('FlowSettings.input({ dataset: { fviI: "2" }, checked: false, matches: (s) => s === "[data-fvi-pick]" }, cfg)');
  await p.run(`FlowSettings.click(${btn('[data-fvi-add]')}, cfg)`);
  const after = JSON.parse(JSON.stringify(p.ctx.cfg.flowViews));
  assert.deepEqual(after[0], { id: 'done', name: 'done WHEN', how: 'content', check: 'Says how it is checked', when: '', required: false });
  assert.equal(after.length, 3);
  assert.match(toasts.at(-1), /Added 0, replaced 1/);
});

test('flow settings pane: with no other workspace there is nothing to import from', () => {
  const p = page({ requirements: [], config: { repos: {} }, flow: { samples: [] }, workspace: { id: 'w1' }, workspaces: [{ id: 'w1', name: 'Work' }] });
  p.ctx.cfg = { repos: {}, flowViews: [] };
  assert.match(p.run('FlowSettings.html(cfg)'), /<button data-fv-import disabled title="There is no other workspace">/);
});

test('requirement cards: one whose run waits for a local-model run says why', () => {
  const running = { status: 'running', hash: 'h', questions: [], passed: [], error: null, log: null, runId: 'r', at: 1 };
  const p = page({ requirements: [req('a', { check: running }), req('b', { pinned, job: job({ state: 'running', step: 'code' }) }), req('c')], config: { repos: { 'alice/shop': {} } },
    waits: { 'req:a': { kind: 'memory', free: 1.5, need: 4 }, 'req:b': { kind: 'local', limit: 1 } } });
  p.run('renderRequirements()');
  const html = p.el('requirements').innerHTML;
  assert.match(html, /Waiting for memory: 1.5 GB free, 4 GB needed/);
  assert.match(html, /Waiting for a local-model run \(at most 1 at once on this PC\)/);
  assert.equal(html.match(/Waiting for/g).length, 2);
});

test('requirements board: the workspace\'s lanes and steps; a step the user added shows by its name and sits in a lane', () => {
  const steps = [{ id: 'plan' }, { id: 'code' }, { id: 'docs', slot: 'code', skill: 'write-docs', name: 'Docs' }, { id: 'push' }, { id: 'loop' }, { id: 'test' }, { id: 'update' }, { id: 'show' }, { id: 'gate' }, { id: 'merge' }, { id: 'report' }];
  const lanes = { requirements: [
    { id: 'todo', name: 'To <b>do</b>', states: ['intake', 'plan'] },
    { id: 'work', name: '', states: ['code', 'docs', 'push', 'loop', 'test'] },
    { id: 'ship', name: 'Ship', states: ['update', 'show', 'gate', 'merge', 'report', 'waiting', 'done'] },
  ] };
  const list = [
    req('a'),
    req('b', { pinned, job: job({ step: 'docs', steps }) }),
    req('c', { pinned, job: job({ step: 'done', state: 'done', steps }) }),
    // A job started with a step the workspace no longer has goes with the first step's lane
    req('d', { pinned, job: job({ step: 'old', steps: [...steps, { id: 'old', slot: 'report', skill: 'x' }] }) }),
  ];
  const p = page({ requirements: list, config: { repos: { 'alice/shop': {} }, flowSteps: steps, lanes } });
  assert.deepEqual(list.map((r) => p.ctx.reqLane(r)), ['todo', 'work', 'ship', 'todo']);
  p.run('renderRequirements()');
  const html = p.el('requirements').innerHTML;
  assert.match(html, /To &lt;b&gt;do&lt;\/b&gt;<span class="count">2<\/span>/);
  // A lane left unnamed by the user has no default name: its id
  assert.match(html, /work<span class="count">1<\/span>/);
  assert.match(html, /<span class="spin"><\/span> Docs/);
  // New requirements come in the lane of the cards not started
  assert.match(html, /data-req-lane="todo"><h2>[\s\S]*?data-req-new/);
  // Settings of before: docket-gits' own lanes for docket-gits' own steps
  const old = page({ requirements: list.slice(0, 1), config: { repos: {} } });
  assert.equal(old.ctx.reqLane(list[0]), 'intake');
  assert.equal(old.run('reqStateLabel("waiting", DocketFlowSteps.DEFAULT_STEPS)'), 'Waiting for you after the last step');
});

test('flow settings pane: the steps can be added, moved and removed, the server steps stay, and a broken chain says why', () => {
  const p = page({ requirements: [], config: { repos: {} } });
  p.ctx.sk = { skills: [{ name: 'step-code', layer: 'step', input: 'tickets', output: 'code' }, { name: 'step-loop', layer: 'step', input: 'flow-pull-request', output: 'findings' }], user: [{ name: 'my-review', layer: 'step', input: 'flow-pull-request', output: 'findings' }, { name: 'my-report', layer: 'step', input: 'flow-record', output: 'report' }] };
  p.ctx.cfg = { repos: {}, flowSteps: null };
  let html = p.run('FlowSettings.html(cfg, sk)');
  // docket-gits' own steps: the server's fixed, without buttons; no problem shown
  assert.match(html, /<td>3<\/td><td>Push <span class="chip">Server<\/span><\/td><td><span class="muted">—<\/span><\/td><td><span class="muted">Fixed<\/span><\/td><td class="lane-btns"><\/td>/);
  assert.match(html, /data-fst-del data-fst-i="3"/);
  assert.doesNotMatch(html, /data-fst-problem/);
  assert.match(html, /data-fst-reset disabled/);
  // Adding a review step: after the last review step, with the first skill that fits
  const click = (attrs, sel, kind = '') => p.run(`FlowSettings.click({ dataset: ${JSON.stringify(attrs)}, matches: (s) => s === ${JSON.stringify(sel)}, parentElement: { querySelector: () => ({ value: ${JSON.stringify(kind)} }) } }, cfg, sk)`);
  click({}, '[data-fst-add]', 'loop');
  assert.deepEqual(JSON.parse(JSON.stringify(p.ctx.cfg.flowSteps[4])), { id: 'step-1', slot: 'loop', skill: 'docket-gits:step-loop', name: '' });
  html = p.run('FlowSettings.html(cfg, sk)');
  assert.match(html, /data-fst="skill" data-fst-i="4"[^>]*><option value="docket-gits:step-loop" selected>docket-gits:step-loop<\/option><option value="my-review" >my-review<\/option><\/select>/);
  p.run('FlowSettings.input({ dataset: { fst: "skill", fstI: "4" }, value: "my-review" }, cfg)');
  assert.equal(p.ctx.cfg.flowSteps[4].skill, 'my-review');
  // Moved after the tests, what it finds would go nowhere: the pane says so, naming the steps
  click({ fstMove: '1', fstI: '4' }, '');
  click({ fstMove: '1', fstI: '5' }, '');
  assert.deepEqual(p.ctx.cfg.flowSteps.map((s) => s.id).slice(3, 8), ['loop', 'verify', 'test', 'step-1', 'update']);
  html = p.run('FlowSettings.html(cfg, sk)');
  assert.match(html, /data-fst-problem>The step my-review gives findings, but no Tests step after it takes it\./);
  click({ fstMove: '-1', fstI: '6' }, '');
  assert.doesNotMatch(p.run('FlowSettings.html(cfg, sk)'), /data-fst-problem/);
  // A server step can't be removed from here; docket-gits' plan can, and the pane says the code step lacks its tickets
  click({ fstI: '2' }, '[data-fst-del]');
  assert.ok(p.ctx.cfg.flowSteps.some((s) => s.id === 'push'));
  click({ fstI: '0' }, '[data-fst-del]');
  assert.match(p.run('FlowSettings.html(cfg, sk)'), /data-fst-problem>The step Code takes tickets, which no step before it gives\./);
  // Back to docket-gits' own
  click({}, '[data-fst-reset]');
  assert.equal(p.ctx.cfg.flowSteps, null);
});
