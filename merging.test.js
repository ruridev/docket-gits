'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { git } = require('./workspace');
const { gitOnly, github } = require('./hosting');
const { mergeResult } = require('./merging');

const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' }).trim();
const who = { name: 'Dee', email: 'dee@example.com' };

// A bare origin with main at one commit, the server's clone of it, and a flow branch of two tickets that the update
// step brought the moved main into (a merge commit), pushed: head holds the latest main
function flowRepo(t, { conflict = false } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-merge-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  sh(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.js'), '1\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'base');
  const origin = path.join(tmp, 'shop.git');
  sh(tmp, 'clone', '-q', '--bare', seed, origin);
  const clone = path.join(tmp, 'clone');
  sh(tmp, 'clone', '-q', origin, clone);
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', origin, other);
  const moveMain = (file, text) => {
    sh(other, 'pull', '-q', '--no-rebase', 'origin', 'main');
    fs.writeFileSync(path.join(other, file), text);
    sh(other, 'add', '.');
    sh(other, 'commit', '-q', '-m', `change ${file}`);
    sh(other, 'push', '-q', 'origin', 'HEAD:main');
    return sh(origin, 'rev-parse', 'main');
  };
  const branch = 'docket/req-r1';
  sh(clone, 'checkout', '-q', '-b', branch);
  const commit = (file, text, msg) => {
    fs.writeFileSync(path.join(clone, file), text);
    sh(clone, 'add', '.');
    sh(clone, 'commit', '-q', '-m', msg);
  };
  commit(conflict ? 'a.js' : 'b.js', 'ticket one\n', 'Add ticket one');
  commit('c.js', 'ticket two\n', 'Add ticket two');
  const tip = moveMain(conflict ? 'a.js' : 'd.js', 'theirs\n');
  sh(clone, 'fetch', '-q', 'origin');
  if (conflict) {
    // The code step resolved the conflict by hand in the merge commit
    try { sh(clone, 'merge', '-q', '--no-ff', '-m', 'Merge main into the branch', 'origin/main'); } catch {}
    fs.writeFileSync(path.join(clone, 'a.js'), 'both\n');
    sh(clone, 'add', '.');
    sh(clone, 'commit', '-q', '--no-edit');
  } else sh(clone, 'merge', '-q', '--no-ff', '-m', 'Merge main into the branch', 'origin/main');
  const head = sh(clone, 'rev-parse', 'HEAD');
  sh(clone, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  const target = (method) => ({ repo: 'alice/shop', number: null, url: null, branch, base: 'main', clone, merge: { method, title: 'feat: Merge the change', who } });
  return { origin, clone, branch, head, tip, moveMain, target };
}

const treeOf = (repo, ref) => sh(repo, 'rev-parse', `${ref}^{tree}`);
const worktrees = (clone) => sh(clone, 'worktree', 'list').split('\n').length;

test('git only, merge method merge: main gets a merge commit of exactly the tested head', async (t) => {
  const r = flowRepo(t);
  await gitOnly({ git }).merge(r.target('merge'), { sha: r.head });
  assert.equal(treeOf(r.origin, 'main'), treeOf(r.origin, r.head));
  assert.deepEqual(sh(r.origin, 'rev-list', '--parents', '-n', '1', 'main').split(' ').slice(1), [r.tip, r.head]);
  assert.equal(sh(r.origin, 'log', '-1', '--format=%s|%an|%cn', 'main'), 'feat: Merge the change|Dee|Dee');
});

test('git only, merge method squash: one new commit on main with exactly the tested files', async (t) => {
  const r = flowRepo(t);
  await gitOnly({ git }).merge(r.target('squash'), { sha: r.head });
  assert.equal(treeOf(r.origin, 'main'), treeOf(r.origin, r.head));
  assert.deepEqual(sh(r.origin, 'rev-list', '--parents', '-n', '1', 'main').split(' ').slice(1), [r.tip]);
  assert.equal(sh(r.origin, 'log', '-1', '--format=%s', 'main'), 'feat: Merge the change');
});

test("git only, merge method rebase: the flow's own commits replayed on main, no merge commits, the tested files", async (t) => {
  const r = flowRepo(t);
  const before = worktrees(r.clone);
  await gitOnly({ git }).merge(r.target('rebase'), { sha: r.head });
  assert.equal(treeOf(r.origin, 'main'), treeOf(r.origin, r.head));
  assert.deepEqual(sh(r.origin, 'log', '--format=%s', `${r.tip}..main`).split('\n'), ['Add ticket two', 'Add ticket one']);
  assert.equal(sh(r.origin, 'rev-list', '--merges', `${r.tip}..main`), '');
  // The replay's worktree is gone
  assert.equal(worktrees(r.clone), before);
});

test('git only: a rebase that stops on a conflict, or a head without the latest base, moves nothing', async (t) => {
  const r = flowRepo(t, { conflict: true });
  const before = worktrees(r.clone);
  await assert.rejects(gitOnly({ git }).merge(r.target('rebase'), { sha: r.head }), /conflict: use the merge or squash method/);
  assert.equal(sh(r.origin, 'rev-parse', 'main'), r.tip);
  assert.equal(worktrees(r.clone), before);
  // The same head merges by the other methods: those keep the resolved files
  await gitOnly({ git }).merge(r.target('squash'), { sha: r.head });
  assert.equal(treeOf(r.origin, 'main'), treeOf(r.origin, r.head));

  const s = flowRepo(t);
  const moved = s.moveMain('e.js', 'later\n');
  for (const method of ['merge', 'squash', 'rebase']) {
    await assert.rejects(gitOnly({ git }).merge(s.target(method), { sha: s.head }), /does not hold the latest main/);
  }
  assert.equal(sh(s.origin, 'rev-parse', 'main'), moved);
});

// A fake gh whose merge endpoint does what GitHub would (or, wrong: another tree), and records what it was sent
function fakeGitHub(r, { wrong = false } = {}) {
  const calls = [];
  const gh = async (args, input) => {
    calls.push({ args, body: input ? JSON.parse(input) : null });
    if (!args.includes('PUT')) return '{}';
    const body = JSON.parse(input);
    const tree = wrong ? treeOf(r.origin, r.tip) : treeOf(r.origin, body.sha);
    const made = sh(r.origin, 'commit-tree', tree, '-p', r.tip, ...(body.merge_method === 'merge' ? ['-p', body.sha] : []), '-m', body.commit_title || 'GitHub');
    sh(r.origin, 'update-ref', 'refs/heads/main', made);
    return JSON.stringify({ sha: made, merged: true });
  };
  return { gh, calls };
}

test('GitHub: the merge method and the server-written title go to the merge API, with the tested head; the result is checked', async (t) => {
  for (const method of ['merge', 'squash', 'rebase']) {
    const r = flowRepo(t);
    const f = fakeGitHub(r);
    await github({ gh: f.gh, git }).merge({ ...r.target(method), number: 7, url: 'https://github.com/alice/shop/pull/7' }, { sha: r.head });
    const put = f.calls.find((c) => c.args.includes('PUT'));
    assert.deepEqual(put.args.slice(0, 4), ['api', '-X', 'PUT', 'repos/alice/shop/pulls/7/merge']);
    assert.equal(put.body.sha, r.head);
    assert.equal(put.body.merge_method, method);
    assert.equal(put.body.commit_title, method === 'rebase' ? undefined : 'feat: Merge the change');
  }
  // GitHub's commit without exactly the tested files: reported, never taken as done
  const r = flowRepo(t);
  await assert.rejects(github({ gh: fakeGitHub(r, { wrong: true }).gh, git }).merge({ ...r.target('squash'), number: 7 }, { sha: r.head }), /not exactly those of the tested head/);
  // A head without the latest base, or a rebase that would not give the tested files: GitHub is never asked
  const s = flowRepo(t);
  s.moveMain('e.js', 'later\n');
  const f = fakeGitHub(s);
  await assert.rejects(github({ gh: f.gh, git }).merge({ ...s.target('merge'), number: 7 }, { sha: s.head }), /does not hold the latest main/);
  const c = flowRepo(t, { conflict: true });
  const g = fakeGitHub(c);
  await assert.rejects(github({ gh: g.gh, git }).merge({ ...c.target('rebase'), number: 7 }, { sha: c.head }), /conflict/);
  assert.equal([...f.calls, ...g.calls].filter((x) => x.args.includes('PUT')).length, 0);
});

test('mergeResult: nothing pushed; the method defaults to a merge commit', async (t) => {
  const r = flowRepo(t);
  const made = await mergeResult(git, r.clone, { base: 'main', sha: r.head, method: 'nope', title: 'Merge it', who });
  assert.equal(sh(r.clone, 'rev-list', '--parents', '-n', '1', made.sha).split(' ').length, 3);
  assert.equal(made.tip, r.tip);
  assert.equal(sh(r.origin, 'rev-parse', 'main'), r.tip);
});
