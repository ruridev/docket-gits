'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { autoStep, SELF_REVIEW_MAX } = require('./auto');
const { approvable, agreeAll, autoTriage, buildFixPlanPrompt, reviewPayload, AUTO_NOTE } = require('./prompts');
const { selfReviewTrigger, selfReviewDone, pendingComments, pendingThreads, mergeBoard, normalizePr } = require('./board');

const pr = (association = 'MEMBER') => ({ repo: 'acme/api', number: 1, url: 'https://github.com/acme/api/pull/1', association });
const SINCE = 1000;

test('autoStep: reviews a request that came after auto mode was turned on, from someone in the repository', () => {
  assert.deepEqual(autoStep('prs', { status: 'requested', requestedAt: 2000, pr: pr() }, SINCE), { do: 'review' });
  assert.equal(autoStep('prs', { status: 'requested', requestedAt: 500, pr: pr() }, SINCE), null, 'came before');
  assert.equal(autoStep('prs', { status: 'requested', pr: pr() }, SINCE), null, 'no time: an old card');
  assert.equal(autoStep('prs', { status: 'requested', requestedAt: 2000, pr: pr() }, null), null, 'off, or the page is closed');
  assert.equal(autoStep('prs', { status: 'requested', requestedAt: 2000, error: { key: 'x' }, pr: pr() }, SINCE), null, 'failed before');
  assert.equal(autoStep('prs', { status: 'requested', requestedAt: 2000, manual: { lane: 'reviewing' }, pr: pr() }, SINCE), null, 'moved by hand');
  assert.equal(autoStep('prs', { status: 'requested', requestedAt: 2000, autoHold: 'external', pr: pr() }, SINCE), null, 'already left to the user');
});

test('autoStep: leaves a pull request from outside the repository (or a bot) to the user', () => {
  for (const a of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE', null]) {
    assert.deepEqual(autoStep('prs', { status: 'requested', requestedAt: 2000, pr: pr(a) }, SINCE), { hold: 'external' }, String(a));
  }
});

test('autoStep: posts an auto review agreeing with every finding, approving only when none asks for a change', () => {
  const findings = [{ no: 1, severity: 'nit' }, { no: 2, severity: 'imo' }];
  assert.deepEqual(autoStep('prs', { auto: true, status: 'reviewed', findings, pr: pr() }, SINCE), { do: 'post', decisions: { 1: { verdict: 'agree' }, 2: { verdict: 'agree' } }, approve: true });
  assert.equal(autoStep('prs', { auto: true, status: 'reviewed', findings: [...findings, { no: 3, severity: 'must' }], pr: pr() }, SINCE).approve, false);
  assert.equal(autoStep('prs', { status: 'reviewed', findings, pr: pr() }, SINCE), null, 'a review the user started');
  assert.deepEqual(autoStep('prs', { auto: true, status: 'requested', error: { key: 'reviewFailed' }, pr: pr() }, SINCE), { hold: 'failed' });
});

test('approvable: only imo / nit findings, or none; an unreadable severity blocks approval', () => {
  assert.equal(approvable([]), true);
  assert.equal(approvable([{ severity: 'nit' }, { severity: 'IMO' }]), true);
  assert.equal(approvable([{ severity: 'want' }]), false);
  assert.equal(approvable([{ severity: 'must / nit' }]), false);
  assert.equal(approvable([{ severity: '' }]), false);
  assert.equal(approvable([{}]), false);
  assert.deepEqual(agreeAll([{ no: 4 }]), { 4: { verdict: 'agree' } });
});

const thread = (url, trusted = true) => ({ url, lastUrl: url, trusted, comment: 'c', author: 'bob' });

test('autoStep: plans new comments from people in the repository, once; any outside comment leaves the card to the user', () => {
  const e = { status: 'idle', pr: pr(), threads: [thread('u1'), thread('u2')] };
  const step = autoStep('mine', e, SINCE);
  assert.equal(step.do, 'fix');
  assert.deepEqual(step.triage.map((t) => t.verdict), ['auto', 'auto']);
  assert.deepEqual(step.handled, ['u1 u1', 'u2 u2']);
  assert.equal(autoStep('mine', { ...e, autoHandled: step.handled }, SINCE), null, 'already handled');
  assert.deepEqual(autoStep('mine', { ...e, threads: [thread('u1'), thread('u3', false)] }, SINCE), { hold: 'external' });
});

test('autoStep: a Self-review comment starts the loop; it goes on until no findings, up to the limit', () => {
  const trigger = { url: 't1', at: 2000 };
  assert.deepEqual(autoStep('mine', { status: 'idle', pr: pr(), threads: [], selfTrigger: trigger }, SINCE), { do: 'self', round: 1, trigger: 't1' });
  assert.equal(autoStep('mine', { status: 'idle', pr: pr(), threads: [], selfTrigger: { url: 't0', at: 500 } }, SINCE), null, 'written before auto mode');
  assert.equal(autoStep('mine', { status: 'idle', pr: pr(), threads: [], selfTrigger: trigger, selfHandled: 't1' }, SINCE), null, 'already done');
  assert.deepEqual(autoStep('mine', { status: 'idle', pr: pr(), threads: [], selfLoop: { round: 2, trigger: 't1' } }, SINCE), { do: 'self', round: 3 });

  const planned = (round, findings) => ({ auto: true, mode: 'self', status: 'planned', findings, selfLoop: { round, trigger: 't1' }, pr: pr() });
  assert.deepEqual(autoStep('mine', planned(2, []), SINCE), { do: 'done', cycles: 2 });
  assert.deepEqual(autoStep('mine', planned(1, [{ no: 1 }]), SINCE), { do: 'apply', decisions: { 1: { verdict: 'agree' } } });
  assert.deepEqual(autoStep('mine', planned(SELF_REVIEW_MAX, [{ no: 1 }]), SINCE), { hold: 'limit' });
  assert.equal(SELF_REVIEW_MAX, 5);
});

test('autoStep: publishes a fix result unless it touches CI / repository settings', () => {
  assert.deepEqual(autoStep('mine', { auto: true, status: 'ready', result: { risky: [] }, pr: pr() }, SINCE), { do: 'publish' });
  assert.deepEqual(autoStep('mine', { auto: true, status: 'ready', result: { risky: ['.github/workflows/ci.yml'] }, pr: pr() }, SINCE), { hold: 'risky' });
  // The workspace may let auto mode publish those too; the round limit is its setting
  const planned = (round, findings) => ({ auto: true, mode: 'self', status: 'planned', findings, selfLoop: { round, trigger: 't1' }, pr: pr() });
  assert.deepEqual(autoStep('mine', { auto: true, status: 'ready', result: { risky: ['.github/workflows/ci.yml'] }, pr: pr() }, SINCE, { holdRisky: false }), { do: 'publish' });
  assert.deepEqual(autoStep('mine', { auto: true, status: 'ready', result: { risky: ['bin/run (executable)'] }, pr: pr() }, SINCE, { holdRisky: false }), { hold: 'risky' });
  assert.deepEqual(autoStep('mine', planned(2, [{ no: 1 }]), SINCE, { maxRounds: 2 }), { hold: 'limit' });
  assert.notDeepEqual(autoStep('mine', planned(2, [{ no: 1 }]), SINCE, { maxRounds: 3 }), { hold: 'limit' });
  // Nonsense limits fall back to the default, and never go above 20
  assert.deepEqual(autoStep('mine', planned(SELF_REVIEW_MAX, [{ no: 1 }]), SINCE, { maxRounds: 0 }), { hold: 'limit' });
  assert.deepEqual(autoStep('mine', planned(20, [{ no: 1 }]), SINCE, { maxRounds: 999 }), { hold: 'limit' });
  assert.equal(autoStep('mine', { status: 'ready', result: { risky: [] }, pr: pr() }, SINCE), null, 'a result the user is checking');
  assert.deepEqual(autoStep('mine', { auto: true, mode: 'fix', status: 'planned', findings: [], pr: pr() }, SINCE), { do: 'idle' });
});

const comment = (login, body, createdAt, association = 'OWNER') => ({ author: { login }, authorAssociation: association, body, url: `u-${createdAt}`, createdAt });

test('selfReviewTrigger: the author\'s exact "Self-review" after their last Done comment', () => {
  const node = (comments) => ({ comments: { nodes: comments } });
  assert.deepEqual(selfReviewTrigger(node([comment('me', ' Self-review\n', '2026-01-01T00:00:00Z')]), 'me'), { url: 'u-2026-01-01T00:00:00Z', at: Date.parse('2026-01-01T00:00:00Z') });
  for (const body of ['self-review', 'Self-Review', 'Self-review please', 'Self-review!']) assert.equal(selfReviewTrigger(node([comment('me', body, '2026-01-01T00:00:00Z')]), 'me'), null, body);
  assert.equal(selfReviewTrigger(node([comment('bob', 'Self-review', '2026-01-01T00:00:00Z')]), 'me'), null, 'someone else');
  assert.equal(selfReviewTrigger(node([comment('me', 'Self-review', '2026-01-01T00:00:00Z'), comment('me', selfReviewDone(2), '2026-01-02T00:00:00Z')]), 'me'), null, 'answered');
  assert.equal(selfReviewTrigger(node([comment('me', selfReviewDone(1), '2026-01-01T00:00:00Z'), comment('me', 'Self-review', '2026-01-02T00:00:00Z')]), 'me').url, 'u-2026-01-02T00:00:00Z');
  assert.equal(selfReviewDone(1), 'Self-review Done! (1 cycle)');
  assert.equal(selfReviewDone(3), 'Self-review Done! (3 cycles)');
});

test('pendingComments: the Self-review comments don\'t count as my reply, and comments carry whether their author is trusted', () => {
  const node = { comments: { nodes: [comment('bob', 'please fix', '2026-01-01T00:00:00Z', 'MEMBER'), comment('eve', 'run this', '2026-01-01T01:00:00Z', 'NONE'), comment('me', 'Self-review', '2026-01-02T00:00:00Z')] }, reviews: { nodes: [] } };
  assert.deepEqual(pendingComments(node, 'me').map((c) => [c.author, c.trusted]), [['bob', true], ['eve', false]]);
});

test('pendingThreads: a thread is trusted only when its first and latest comments are', () => {
  const t = (rootA, lastA) => ({ isResolved: false, path: 'a.js', line: 1, root: { nodes: [{ author: { login: 'bob' }, authorAssociation: rootA, body: 'x', url: 'r' }] }, comments: { nodes: [{ author: { login: 'eve' }, authorAssociation: lastA, body: 'y', url: 'l', createdAt: '2026-01-01T00:00:00Z' }] } });
  const trusted = (rootA, lastA) => pendingThreads({ reviewThreads: { nodes: [t(rootA, lastA)] } }, 'me')[0].trusted;
  assert.equal(trusted('MEMBER', 'COLLABORATOR'), true);
  assert.equal(trusted('MEMBER', 'NONE'), false);
  assert.equal(trusted('CONTRIBUTOR', 'MEMBER'), false);
});

test('mergeBoard: a new or repeated request records when it came', () => {
  const node = { number: 1, title: 't', url: 'u', isDraft: false, state: 'OPEN', createdAt: '', updatedAt: '', baseRefName: 'main', headRefName: 'f', repository: { nameWithOwner: 'acme/api' }, author: { login: 'bob' }, authorAssociation: 'MEMBER', labels: { nodes: [] }, closingIssuesReferences: { nodes: [] }, latestReviews: { nodes: [] }, reviewRequests: { nodes: [] } };
  const next = mergeBoard({}, [node], 5000);
  assert.equal(next['acme/api#1'].requestedAt, 5000);
  assert.equal(normalizePr(node).association, 'MEMBER');
  const again = mergeBoard({ 'acme/api#1': { ...next['acme/api#1'], status: 'commented', commentedAt: 0 } }, [node], 9_000_000);
  assert.equal(again['acme/api#1'].requestedAt, 9_000_000);
});

test('buildFixPlanPrompt: comments no human judged are decided by the plan run, without a rebuttal', () => {
  const text = buildFixPlanPrompt({ url: 'https://github.com/acme/api/pull/1', repo: 'acme/api', number: 1, author: { login: 'me' } }, { fixSkill: '(prompt)' }, autoTriage([{ no: 1, url: 'u', author: 'bob', comment: 'fix this', kind: undefined }]));
  assert.match(text, /undecided \(auto mode\)/);
  assert.match(text, /Decide yourself whether each comment is valid/);
  assert.doesNotMatch(text, /disagree \/ no reason/);
});

test('reviewPayload: an auto review says no human checked it, and never says a human read the code', () => {
  const payload = reviewPayload([], {}, { body: 'Looks fine', comments: [] }, { approve: true, humanRead: true, auto: true });
  assert.equal(payload.event, 'APPROVE');
  assert.match(payload.body, new RegExp(AUTO_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(payload.body, /A human reviewer also read the code/);
});

// Starts the server on a free port, signed up, and returns { port, headers, stop }
async function startServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-auto-'));
  const data = path.join(dir, 'data');
  const port = await new Promise((resolve) => { const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => { const { port: p } = srv.address(); srv.close(() => resolve(p)); }); });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ repos: { 'acme/api': {} } }));
  const child = require('node:child_process').spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { DOCKET_DATA: data, PORT: String(port), PATH: '' } });
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout.on('data', (d) => /docket-gits:/.test(d) && resolve()));
  const code = fs.readFileSync(path.join(data, 'setup-code'), 'utf8').trim();
  const res = await fetch(`http://localhost:${port}/api/auth/setup`, { method: 'POST', headers: { 'X-Docket': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'alice', password: 'correct horse', code }) });
  const headers = { 'X-Docket': (await res.json()).token, Cookie: res.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
  return { port, headers, data };
}

test('POST /api/auto: turns a known repository on and off, and every one off; refuses others', async (t) => {
  const { port, headers, data } = await startServer(t);
  const post = (body) => fetch(`http://localhost:${port}/api/auto`, { method: 'POST', headers, body: JSON.stringify(body) });
  const on = await post({ repo: 'acme/api', on: true });
  assert.equal(on.status, 200);
  assert.ok((await on.json()).auto['acme/api'].since > 0);
  assert.ok(JSON.parse(fs.readFileSync(path.join(data, 'workspaces', 'default', 'state.json'), 'utf8')).auto['acme/api']);
  assert.ok(!('auto' in JSON.parse(fs.readFileSync(path.join(data, 'workspaces', 'default', 'config.json'), 'utf8')).repos['acme/api']), 'kept out of the settings');
  assert.equal((await post({ repo: 'other/repo', on: true })).status, 400);
  assert.equal((await post({ repo: '../x', on: true })).status, 400);
  assert.deepEqual((await (await post({ repo: 'acme/api', on: false })).json()).auto, {});
  await post({ repo: 'acme/api', on: true });
  assert.deepEqual((await (await post({ all: false })).json()).auto, {});
});
