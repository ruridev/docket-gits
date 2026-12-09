'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { openRun, handle, decide, sendItem, holdRef, mergeChecked: act_mergeChecked } = require('./act');
const { main } = require('./act-cli');
const { gitOnly } = require('./hosting');

const TARGET = { repo: 'acme/api', number: 7, url: 'https://github.com/acme/api/pull/7', branch: 'feature', base: 'main', headSha: 'a'.repeat(40), author: 'bob', mine: false };

// A hosting that records what it is asked, and docket-act's other deps
function fakes({ mine = false, mineAuto = false, mineMax = 10, mergeOpen = false } = {}) {
  const calls = [];
  const records = [];
  const queued = [];
  const hosting = {
    name: 'github',
    can: new Set(['view', 'diff', 'files', 'comments', 'checks', 'comment', 'line-comment', 'reply', 'push', 'merge']),
    read: async (t, what) => (calls.push(['read', t.repo, t.number, what]), what === 'diff' ? 'diff --git a/x b/x\n' : { number: t.number }),
    comment: async (t, body) => (calls.push(['comment', t.number, body]), `${t.url}#issuecomment-1`),
    lineComment: async (t, c) => (calls.push(['line-comment', t.number, c]), `${t.url}#discussion_r2`),
    reply: async (t, c) => (calls.push(['reply', t.number, c]), `${t.url}#discussion_r3`),
    merge: async (t) => (calls.push(['merge', t.number]), t.url),
  };
  const deps = { hosting, git: async () => '', settings: () => ({ mineAuto, mineMax }), mergeOpen: () => mergeOpen,
    queue: (item) => { queued.push(item); }, record: (r) => records.push(r) };
  return { calls, records, queued, deps, target: { ...TARGET, mine, author: mine ? 'me' : 'bob' } };
}

// Runs the docket-act command against env, as a run would, and returns its exit code and output
async function act(env, ...argv) {
  let out = '';
  let err = '';
  const code = await main(argv, env, { write: (s) => { out += s; } }, { write: (s) => { err += s; } });
  return { code, out, err };
}

test('docket-act: reads only the pinned pull request; another repository or pull request is refused', async () => {
  const f = fakes();
  const run = await openRun({ target: f.target, log: 'run-1', ...f.deps });
  try {
    const view = await act(run.env, 'view');
    assert.equal(view.code, 0);
    assert.deepEqual(JSON.parse(view.out), { number: 7 });
    assert.equal((await act(run.env, 'diff', 'https://github.com/acme/api/pull/7')).out, 'diff --git a/x b/x\n');
    for (const argv of [['view', '--repo', 'acme/secrets'], ['diff', '--pr', '8'], ['view', 'https://github.com/other/api/pull/7'], ['comments', '--repo', 'acme/api', '--pr', '1']]) {
      const res = await act(run.env, ...argv);
      assert.equal(res.code, 1, argv.join(' '));
      assert.match(res.err, /refused: this run may only reach/);
    }
    // Only the pinned pull request was read; every refusal is recorded
    assert.deepEqual(f.calls, [['read', 'acme/api', 7, 'view'], ['read', 'acme/api', 7, 'diff']]);
    assert.equal(f.records.filter((r) => r.outcome === 'refused').length, 4);
  } finally {
    await run.close();
  }
});

test('docket-act: fails clearly outside a run docket-gits started, and once the run has ended', async () => {
  const outside = await act({}, 'view');
  assert.equal(outside.code, 1);
  assert.match(outside.err, /works only inside a run docket-gits started/);
  const f = fakes();
  const run = await openRun({ target: f.target, ...f.deps });
  // Another run's key (or none) is not this run
  assert.match((await act({ ...run.env, DOCKET_ACT_KEY: 'x'.repeat(48) }, 'view')).err, /refused: not this run/);
  await run.close();
  const ended = await act(run.env, 'view');
  assert.equal(ended.code, 1);
  assert.match(ended.err, /this run has ended/);
  assert.deepEqual(f.calls, []);
});

test("docket-act: writes to others' pull requests wait in the pending list and are sent exactly as stored once approved", async () => {
  const f = fakes();
  const run = await openRun({ target: f.target, key: 'acme/api#7', log: 'run-2', ...f.deps });
  try {
    const res = await act(run.env, 'comment', '--body', 'Looks good overall.');
    assert.equal(res.code, 0);
    assert.match(res.out, /Waiting for the user's approval/);
    const line = await act(run.env, 'line-comment', '--path', 'src/a.js', '--line', '3', '--body', 'Off by one');
    assert.equal(line.code, 0);
    assert.match((await act(run.env, 'reply', '--to', 'https://github.com/acme/api/pull/7#discussion_r42', '--body', 'Done')).out, /Waiting/);
    // A reply to another pull request's thread, and paths out of the repository, are refused
    assert.equal((await act(run.env, 'reply', '--to', 'https://github.com/acme/api/pull/8#discussion_r42', '--body', 'x')).code, 1);
    assert.equal((await act(run.env, 'line-comment', '--path', '../etc/passwd', '--line', '1', '--body', 'x')).code, 1);
    // Nothing reached the hosting
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.queued.map((i) => [i.action, i.key, i.run, i.status]), [['comment', 'acme/api#7', 'run-2', 'pending'], ['line-comment', 'acme/api#7', 'run-2', 'pending'], ['reply', 'acme/api#7', 'run-2', 'pending']]);
    assert.deepEqual(run.queued.map((i) => i.id), f.queued.map((i) => i.id));
    assert.deepEqual(f.records.filter((r) => r.outcome === 'queued').map((r) => r.action), ['comment', 'line-comment', 'reply']);
    // Approving sends the stored text, to the stored target
    for (const item of f.queued) await sendItem(item, f.deps);
    assert.deepEqual(f.calls, [['comment', 7, 'Looks good overall.'], ['line-comment', 7, { path: 'src/a.js', line: 3, body: 'Off by one' }], ['reply', 7, { id: 42, body: 'Done' }]]);
  } finally {
    await run.close();
  }
});

test("docket-act: never merges others' pull requests; merging mine waits for the requirements flow", async () => {
  const others = fakes({ mergeOpen: true });
  const r1 = await handle({ target: others.target, sent: 0, queued: [] }, { action: 'merge' }, others.deps);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /never merges/);
  const mine = fakes({ mine: true, mineAuto: true });
  const r2 = await handle({ target: mine.target, sent: 0, queued: [] }, { action: 'merge' }, mine.deps);
  assert.equal(r2.ok, false);
  assert.match(r2.error, /requirements flow/);
  assert.deepEqual([...others.calls, ...mine.calls], []);
  const open = fakes({ mine: true, mergeOpen: true });
  assert.equal((await handle({ target: open.target, sent: 0, queued: [] }, { action: 'merge' }, open.deps)).status, 'sent');
  assert.deepEqual(open.calls, [['merge', 7]]);
});

test('docket-act: writes to my own pull requests follow the settings, up to their limit, and are all recorded', async () => {
  const off = fakes({ mine: true });
  assert.equal((await handle({ target: off.target, sent: 0, queued: [] }, { action: 'comment', body: 'x' }, off.deps)).status, 'queued');
  const on = fakes({ mine: true, mineAuto: true, mineMax: 2 });
  const run = { target: on.target, sent: 0, queued: [], log: 'run-3' };
  const answers = [];
  for (let i = 0; i < 3; i++) answers.push((await handle(run, { action: 'comment', body: `note ${i}` }, on.deps)).status);
  assert.deepEqual(answers, ['sent', 'sent', 'queued']);
  assert.deepEqual(on.records.map((r) => [r.action, r.outcome, r.mine]), [['comment', 'sent', true], ['comment', 'sent', true], ['comment', 'queued', true]]);
  // A run that only reads can't write at all
  const ro = await handle({ target: on.target, sent: 0, queued: [], readOnly: true }, { action: 'comment', body: 'x' }, on.deps);
  assert.match(ro.error, /only reads/);
});

test('decide: the rule does not depend on anything but the target and the action', () => {
  assert.equal(decide('comment', { mine: false, mineAuto: true, mineMax: 99 }).do, 'queue');
  assert.equal(decide('push', { mine: false, mineAuto: true, mineMax: 99 }).do, 'queue');
  assert.equal(decide('push', { mine: true, mineAuto: true, mineMax: 99, risky: true }).do, 'queue');
  assert.equal(decide('push', { mine: true, mineAuto: true, mineMax: 99 }).do, 'send');
  assert.equal(decide('merge', { mine: false, mergeOpen: true }).do, 'refuse');
});

test('docket-act push: the commits of the run wait, held in the clone, and are pushed as checked only if the branch has not moved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-act-'));
  const origin = path.join(dir, 'origin.git');
  const clone = path.join(dir, 'clone');
  const run = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  fs.mkdirSync(origin);
  run(origin, 'init', '-q', '--bare', '-b', 'main');
  run(dir, 'clone', '-q', origin, 'clone');
  run(clone, 'commit', '-q', '--allow-empty', '-m', 'base');
  run(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
  const head = run(clone, 'rev-parse', 'HEAD');
  run(clone, 'switch', '-q', '-c', 'docket/pr-7');
  fs.writeFileSync(path.join(clone, 'a.txt'), 'fix\n');
  run(clone, 'add', 'a.txt');
  run(clone, 'commit', '-q', '-m', 'Fix it');
  const tip = run(clone, 'rev-parse', 'HEAD');
  const git = async (args) => run(dir, ...args);
  const f = fakes();
  f.deps.git = git;
  const target = { ...f.target, clone, local: 'docket/pr-7', headSha: head };
  try {
    const res = await handle({ target, sent: 0, queued: [] }, { action: 'push' }, f.deps);
    assert.equal(res.status, 'queued');
    const [item] = f.queued;
    assert.deepEqual(item.push.commits.map((c) => c.subject), ['Fix it']);
    assert.deepEqual(item.push.files, ['a.txt']);
    assert.equal(run(clone, 'rev-parse', holdRef(item.id)), tip);
    // Not pushed yet
    assert.equal(run(clone, 'ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], head);
    await sendItem(item, f.deps);
    assert.equal(run(clone, 'ls-remote', 'origin', 'refs/heads/feature').split(/\s/)[0], tip);
    // Sending it again finds the branch moved, and pushes nothing
    await assert.rejects(sendItem(item, f.deps), /moved/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docket-act on a git-only hosting: no comments or reviews, only what git has', async () => {
  const f = fakes();
  f.deps.hosting = gitOnly({ git: async () => '' });
  const res = await handle({ target: f.target, sent: 0, queued: [] }, { action: 'comment', body: 'x' }, f.deps);
  assert.match(res.error, /not available on this workspace's Git hosting \(git\)/);
  assert.equal((await handle({ target: f.target, sent: 0, queued: [] }, { action: 'checks' }, f.deps)).ok, false);
});

test('docket-act: merge is sent only for the flow\'s own pull request, on the head its checks passed', async () => {
  // mergeOpen is asked about the head the merge would take
  const seen = [];
  const f = fakes({ mine: true });
  f.deps.mergeOpen = (t) => (seen.push(t.headSha), t.flow === 'r1' && t.headSha === 'c'.repeat(40));
  const target = { ...f.target, flow: 'r1' };
  const before = await handle({ target, sent: 0, queued: [], wrote: [] }, { action: 'merge' }, f.deps);
  assert.match(before.error, /flow merges this pull request itself/);
  assert.equal((await handle({ target, sent: 0, queued: [], wrote: [], headSha: 'c'.repeat(40) }, { action: 'merge' }, f.deps)).status, 'sent');
  assert.deepEqual(seen, ['a'.repeat(40), 'c'.repeat(40)]);
  assert.deepEqual(f.calls, [['merge', 7]]);
});

test("mergeChecked: others' pull requests never merge, even with an open flow; mine only when mergeOpen agrees", async () => {
  const others = fakes({ mergeOpen: true });
  const r1 = await act_mergeChecked({ ...others.target, flow: 'r1' }, 'c'.repeat(40), others.deps);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /never merges/);
  const closed = fakes({ mine: true, mergeOpen: false });
  assert.equal((await act_mergeChecked({ ...closed.target, flow: 'r1' }, 'c'.repeat(40), closed.deps)).ok, false);
  const open = fakes({ mine: true, mergeOpen: true });
  const r3 = await act_mergeChecked({ ...open.target, flow: 'r1' }, 'c'.repeat(40), open.deps);
  assert.deepEqual(r3, { ok: true, url: open.target.url });
  assert.deepEqual([...others.calls, ...closed.calls, ...open.calls], [['merge', 7]]);
  assert.deepEqual([...others.records, ...closed.records, ...open.records].map((r) => r.outcome), ['refused', 'refused', 'sent']);
});

test("decide: a flow's own pull request is written without asking (within the limit); a risky push still waits", () => {
  assert.equal(decide('push', { mine: true, flow: true, mineMax: 10 }).do, 'send');
  assert.equal(decide('comment', { mine: true, flow: true, mineMax: 10 }).do, 'send');
  assert.equal(decide('push', { mine: true, flow: true, mineMax: 10, risky: true }).do, 'queue');
  assert.equal(decide('push', { mine: true, flow: true, mineMax: 1, sent: 1 }).do, 'queue');
  // flow on someone else's pull request counts for nothing
  assert.equal(decide('push', { mine: false, flow: true, mineMax: 10 }).do, 'queue');
  assert.equal(decide('merge', { mine: false, flow: true, mergeOpen: true }).do, 'refuse');
  assert.equal(decide('push', { mine: true, mineMax: 10 }).do, 'queue');
});

test('docket-act: a run that sent or queued a comment says so (wrote), so the board does not post it again', async () => {
  const f = fakes();
  const run = await openRun({ target: f.target, log: 'run-w', ...f.deps });
  try {
    assert.equal((await act(run.env, 'view')).code, 0);
    assert.deepEqual(run.wrote, []);
    assert.equal((await act(run.env, 'comment', '--body', 'review')).code, 0);
    assert.deepEqual(run.wrote.map((w) => [w.action, w.status]), [['comment', 'queued']]);
  } finally {
    await run.close();
  }
});

test("issueChecked: the flow writes issues only in its own repository, and comments and closes only the ones it opened", async () => {
  const { issueChecked } = require('./act');
  const { github } = require('./hosting');
  const calls = [];
  // GitHub's issue calls, through a gh that records what it is asked
  const gh = async (args, input) => {
    calls.push([args.slice(1).filter((a) => !a.startsWith('-')).join(' '), input && JSON.parse(input)]);
    return JSON.stringify({ number: 31, html_url: 'https://github.com/alice/shop/issues/31' });
  };
  const records = [];
  const deps = { hosting: github({ gh }), record: (r) => records.push(r) };
  const own = { repo: 'alice/shop', flow: 'r1', flowRepo: 'alice/shop', issues: [] };
  const opened = await issueChecked('issue-open', own, { title: 'Route', body: 'Add /hello' }, deps);
  assert.deepEqual(opened, { ok: true, number: 31, url: 'https://github.com/alice/shop/issues/31' });
  const mine = { ...own, issues: [31], number: 31 };
  assert.equal((await issueChecked('issue-comment', mine, { body: 'Report' }, deps)).ok, true);
  assert.equal((await issueChecked('issue-close', mine, {}, deps)).ok, true);
  assert.deepEqual(calls, [
    ['POST repos/alice/shop/issues', { title: 'Route', body: 'Add /hello' }],
    ['POST repos/alice/shop/issues/31/comments', { body: 'Report' }],
    ['PATCH repos/alice/shop/issues/31', { state: 'closed', state_reason: 'completed' }],
  ]);
  // Refused, and nothing reaches the hosting: another repository, an issue the flow didn't open, no flow
  for (const [action, target] of [['issue-open', { ...own, repo: 'alice/other' }], ['issue-comment', { ...mine, number: 7 }], ['issue-close', { ...mine, number: 7 }], ['issue-open', { ...own, flow: undefined }]]) {
    assert.equal((await issueChecked(action, target, { title: 't', body: 'b' }, deps)).ok, false, `${action} ${target.repo}#${target.number}`);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(records.map((r) => r.outcome), ['sent', 'sent', 'sent', 'refused', 'refused', 'refused', 'refused']);
  // Git only has no issues
  const none = await issueChecked('issue-open', own, { title: 't' }, { hosting: gitOnly({ git: async () => '' }), record: () => {} });
  assert.match(none.error, /no issues/);
  // And a run can't ask for them through docket-act at all
  const f = fakes({ mine: true });
  for (const action of ['issue-open', 'issue-comment', 'issue-close']) assert.match((await handle({ target: { ...f.target, flow: 'r1' }, sent: 0, queued: [] }, { action, body: 'x' }, f.deps)).error, /unknown action/);
});
