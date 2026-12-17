'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { collectResult, changedFiles, replyEndpoint, fillLinks, publish, applyHandback, moveOntoNewHead, swapShas } = require('./publish');
const { prepareWorkspace, git } = require('./workspace');

const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }).trim();

// A fake GitHub (bare repository: main, feature, refs/pull/1/head), the user's clone of it, and the run's worktree
// with two fixes on the pull request branch and a split from main
async function setup(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-pub-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  sh(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.js'), 'let a = 1;\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'base');
  sh(seed, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(seed, 'b.js'), 'let b = 2;\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'feature');
  const origin = path.join(tmp, 'origins', 'acme', 'api.git');
  fs.mkdirSync(path.dirname(origin), { recursive: true });
  sh(tmp, 'clone', '-q', '--bare', seed, origin);
  sh(origin, 'update-ref', 'refs/pull/1/head', 'refs/heads/feature');
  process.env.DOCKET_CLONE_BASE = path.join(tmp, 'origins');
  t.after(() => { delete process.env.DOCKET_CLONE_BASE; });
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(workdir);
  const pr = { repo: 'acme/api', number: 1, url: 'https://github.com/acme/api/pull/1', head: 'feature', base: 'main' };
  const ws = await prepareWorkspace(pr, { workdir, home: path.join(tmp, 'home') });
  const { clone } = ws;
  // What the run does in its worktree
  fs.writeFileSync(path.join(ws.cwd, 'a.js'), 'const a = 1;\n');
  sh(ws.cwd, 'commit', '-q', '-am', 'Use const for a');
  fs.writeFileSync(path.join(ws.cwd, 'b.js'), 'const b = 2;\n');
  sh(ws.cwd, 'commit', '-q', '-am', 'Use const for b');
  const fixes = sh(ws.cwd, 'rev-list', '--reverse', `${ws.headSha}..HEAD`).split('\n');
  sh(ws.cwd, 'switch', '-q', '-c', 'docket/pr-1-docs', 'origin/main');
  fs.writeFileSync(path.join(ws.cwd, 'README.md'), '# api\n');
  sh(ws.cwd, 'add', '.');
  sh(ws.cwd, 'commit', '-q', '-m', 'Add the README');
  sh(ws.cwd, 'switch', '-q', 'docket/pr-1');
  const answer = {
    done: true, error: null, summary: 'Fixed two comments and split the README',
    branches: [{ key: 'head', name: 'feature', local: 'docket/pr-1', base: null, pull: null },
      { key: 'docs', name: 'split-docs', local: 'docket/pr-1-docs', base: 'main', pull: { title: 'Add the README', body: 'Split from #1. Follow-up: {issue:more}' } }],
    issues: [{ key: 'more', title: 'Write the docs', body: 'From {pull:docs}', parent: 9 }],
    review: null,
    replies: [{ to: `${pr.url}#discussion_r55`, body: `Fixed ( commit ${fixes[0].slice(0, 7)} )` }, { to: `${pr.url}#issuecomment-66`, body: 'Split into {pull:docs}' }],
  };
  const calls = [];
  const rest = async (method, endpoint, body) => {
    calls.push([method, endpoint, body]);
    return { id: calls.length, html_url: `https://github.com/acme/api/${endpoint.endsWith('/pulls') ? 'pull' : 'x'}/${calls.length}` };
  };
  const ctx = { pr, clone, headSha: ws.headSha, git };
  return { tmp, origin, seed, pr, ws, clone, fixes, answer, calls, rest, ctx };
}

test('collectResult: reads the commits from the clone, flags CI and executable changes, refuses what it must not publish', async (t) => {
  const { pr, ws, fixes, answer, ctx } = await setup(t);
  const result = await collectResult(answer, ctx);
  assert.deepEqual(result.branches.map((b) => [b.key, b.name, b.base, b.commits.map((c) => c.subject), b.files]),
    [['head', 'feature', null, ['Use const for a', 'Use const for b'], ['a.js', 'b.js']], ['docs', 'split-docs', 'main', ['Add the README'], ['README.md']]]);
  assert.deepEqual(result.branches[0].commits.map((c) => c.sha), fixes);
  assert.equal(result.branches[0].tip, fixes[1]);
  assert.deepEqual(result.risky, []);
  assert.deepEqual(changedFiles(':100644 100644 a b M\t.github/workflows/ci.yml\n:000000 100755 0 c A\tbin/run\n:100755 100755 a b M\tbin/old').risky, ['.github/workflows/ci.yml', 'bin/run (executable)']);

  const bad = (change, message) => assert.rejects(collectResult({ ...answer, ...change }, ctx), message);
  await bad({ done: false, error: 'tests failed' }, /tests failed/);
  await bad({ branches: [{ ...answer.branches[0], name: 'main' }] }, /pull request branch is feature/);
  await bad({ branches: [{ ...answer.branches[0], local: 'main' }] }, /pull request branch is feature/);
  await bad({ branches: [{ ...answer.branches[1], local: 'main' }] }, /Invalid split branch/);
  await bad({ branches: [{ ...answer.branches[1], name: 'feature' }] }, /Invalid split branch/);
  await bad({ branches: [{ ...answer.branches[1], name: '-x' }] }, /Invalid branch name/);
  await bad({ replies: [{ to: 'https://github.com/acme/other/pull/1#discussion_r1', body: 'x' }] }, /another page/);
  await bad({ replies: [{ to: 'https://github.com/acme/api/pull/10#discussion_r1', body: 'x' }] }, /another page/);
  // History rewritten under the pull request head is refused
  sh(ws.cwd, 'reset', '-q', '--hard', 'origin/main');
  sh(ws.cwd, 'commit', '-q', '--allow-empty', '-m', 'rewritten');
  await assert.rejects(collectResult(answer, ctx), /does not build on the pull request head/);
});

test('replyEndpoint / fillLinks: thread replies, PR comments, and links filled in', () => {
  const pr = { repo: 'o/r', number: 3 };
  assert.equal(replyEndpoint(pr, 'https://github.com/o/r/pull/3#discussion_r12'), 'repos/o/r/pulls/3/comments/12/replies');
  assert.equal(replyEndpoint(pr, 'https://github.com/o/r/pull/3#issuecomment-5'), 'repos/o/r/issues/3/comments');
  assert.equal(replyEndpoint(pr, 'finding:2', { 2: 77 }), 'repos/o/r/pulls/3/comments/77/replies');
  // A finding whose comment wasn't found is answered with a pull request comment, not dropped
  assert.equal(replyEndpoint(pr, 'finding:4', {}), 'repos/o/r/issues/3/comments');
  assert.equal(fillLinks('{pull:p} / {issue:i} / {issue:none}', { pulls: { p: 'P' }, issues: { i: 'I' } }), 'P / I / {issue:none}');
});

test('publish: pushes exactly the checked commits to the PR branch and a new branch, then issues, the Draft PR and replies, once', async (t) => {
  const { origin, pr, clone, fixes, answer, calls, rest, ctx } = await setup(t);
  const result = await collectResult(answer, ctx);
  const deps = { clone, git, rest, read: async () => [] };
  const progress = await publish(pr, result, {}, deps);
  assert.equal(sh(origin, 'rev-parse', 'feature'), fixes[1]);
  assert.deepEqual(sh(origin, 'log', '--format=%s', 'split-docs').split('\n'), ['Add the README', 'base']);
  assert.deepEqual(calls.map(([m, e]) => `${m} ${e}`), ['POST repos/acme/api/issues', 'POST repos/acme/api/issues/9/sub_issues', 'POST repos/acme/api/pulls',
    'POST repos/acme/api/pulls/1/comments/55/replies', 'POST repos/acme/api/issues/1/comments']);
  assert.deepEqual(calls[1][2], { sub_issue_id: 1 });
  assert.deepEqual(calls[2][2], { title: 'Add the README', body: 'Split from #1. Follow-up: https://github.com/acme/api/x/1', head: 'split-docs', base: 'main', draft: true });
  // Pushed as they are, so the SHAs in replies stay right
  assert.equal(calls[3][2].body, `Fixed ( commit ${fixes[0].slice(0, 7)} )`);
  assert.equal(calls[4][2].body, 'Split into https://github.com/acme/api/pull/3');
  await publish(pr, result, progress, deps);
  assert.equal(calls.length, 5);
});

test('collectResult: an issue goes to the pull request repository unless it names another one of the same owner', async (t) => {
  const { answer, ctx } = await setup(t);
  answer.issues = [{ key: 'a', title: 'A', body: '', parent: null }, { key: 'b', title: 'B', body: '', parent: 9, repo: 'acme/web' }];
  assert.deepEqual((await collectResult(answer, ctx)).issues.map((i) => i.repo), ['acme/api', 'acme/web']);
  answer.issues = [{ key: 'c', title: 'C', body: '', parent: null, repo: 'other/web' }];
  await assert.rejects(collectResult(answer, ctx), /An issue targets another owner: other\/web/);
});

test('publish: creates an issue in its repository and links it there; a failed link is retried without a second issue', async (t) => {
  const { pr, clone, answer, ctx } = await setup(t);
  answer.branches = [];
  answer.replies = [];
  answer.issues = [{ key: 'more', title: 'Design follow-up', body: '', parent: 9, repo: 'acme/web' }];
  const result = await collectResult(answer, ctx);
  const calls = [];
  let fail = true;
  const rest = async (method, endpoint, body) => {
    calls.push(`${method} ${endpoint}`);
    if (endpoint.endsWith('/sub_issues') && fail) { fail = false; throw new Error('gh: Not Found (HTTP 404)'); }
    return { id: 70, html_url: 'https://github.com/acme/web/issues/70' };
  };
  const progress = {};
  const deps = { clone, git, rest, read: async () => [] };
  await assert.rejects(publish(pr, result, progress, deps), /Not Found/);
  await publish(pr, result, progress, deps);
  assert.deepEqual(calls, ['POST repos/acme/web/issues', 'POST repos/acme/web/issues/9/sub_issues', 'POST repos/acme/web/issues/9/sub_issues']);
  assert.equal(progress.issues.more, 'https://github.com/acme/web/issues/70');
});

test('publish: refuses when the PR branch moved, and when a split branch already exists', async (t) => {
  const { tmp, origin, pr, clone, answer, rest, ctx } = await setup(t);
  const result = await collectResult(answer, ctx);
  const deps = { clone, git, rest, read: async () => [] };
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', origin, other);
  sh(other, 'checkout', '-q', 'feature');
  sh(other, 'commit', '-q', '--allow-empty', '-m', 'someone else');
  sh(other, 'push', '-q', 'origin', 'feature');
  await assert.rejects(publish(pr, result, {}, deps), /moved since the run/);
  sh(other, 'push', '-q', 'origin', 'HEAD:refs/heads/split-docs');
  await assert.rejects(publish(pr, { ...result, branches: [result.branches[1]] }, {}, deps), /already exists/);
});

// Rebases the PR branch on GitHub onto a new commit on main, as a stacked pull request's rebase does
function rebaseOnGithub(tmp, origin, file, content) {
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', origin, other);
  sh(other, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(other, file), content);
  sh(other, 'add', '.');
  sh(other, 'commit', '-q', '-m', 'main moved');
  sh(other, 'checkout', '-q', 'feature');
  sh(other, 'rebase', '-q', 'main');
  sh(other, 'push', '-q', '-f', 'origin', 'feature');
  return sh(other, 'rev-parse', 'feature');
}

test('moveOntoNewHead: replays the fix commits onto a rebased PR branch, swaps their SHAs in replies, and then publishes', async (t) => {
  const { tmp, origin, pr, clone, fixes, answer, rest, calls, ctx } = await setup(t);
  const result = await collectResult(answer, ctx);
  assert.equal(await moveOntoNewHead(result, {}, { clone, git }), null);
  const head = rebaseOnGithub(tmp, origin, 'c.js', 'let c = 3;\n');
  const moved = await moveOntoNewHead(result, {}, { clone, git });
  const branch = moved.branches[0];
  assert.equal(moved.headSha, head);
  assert.equal(branch.baseSha, head);
  assert.deepEqual(branch.commits.map((c) => c.subject), ['Use const for a', 'Use const for b']);
  assert.notEqual(branch.commits[0].sha, fixes[0]);
  assert.deepEqual(branch.files, ['a.js', 'b.js']);
  assert.equal(moved.replies[0].body, `Fixed ( commit ${branch.commits[0].sha.slice(0, 7)} )`);
  assert.deepEqual(moved.branches[1], result.branches[1]);
  await publish(pr, moved, {}, { clone, git, rest, read: async () => [] });
  assert.equal(sh(origin, 'rev-parse', 'feature'), branch.tip);
  assert.equal(sh(origin, 'rev-parse', 'feature~2'), head);
  assert.equal(calls[3][2].body, `Fixed ( commit ${branch.commits[0].sha.slice(0, 7)} )`);
});

test('moveOntoNewHead: refuses when the fix commits conflict with the new head', async (t) => {
  const { tmp, origin, answer, clone, ctx } = await setup(t);
  const result = await collectResult(answer, ctx);
  rebaseOnGithub(tmp, origin, 'a.js', 'var a = 1;\n');
  await assert.rejects(moveOntoNewHead(result, {}, { clone, git }), (e) => e.headMoved && /conflict/.test(e.message));
});

test('swapShas: replaces old SHAs at the length they were written', () => {
  const pairs = [['1234567890abcdef1234567890abcdef12345678', 'fedcba0987654321fedcba0987654321fedcba09']];
  assert.equal(swapShas('commit 1234567 and 1234567890ab, not 12345670', pairs), 'commit fedcba0 and fedcba098765, not 12345670');
});

test('publish: a self-review is posted with comments on their lines, and replies go to those comments', async () => {
  const calls = [];
  const rest = async (method, endpoint, body) => { calls.push([endpoint, body]); return { id: 40, html_url: 'https://github.com/acme/api/pull/1#pullrequestreview-40' }; };
  // As GitHub answers: line is empty on this endpoint, so the comment is found by its text
  const read = async () => [{ id: 701, path: 'a.js', line: null, original_line: null, body: 'Use const' }];
  const result = { branches: [], issues: [], review: { body: 'Self-review', comments: [{ no: 1, body: 'Use const' }, { no: 2, body: 'General note' }] },
    replies: [{ to: 'finding:1', body: 'Fixed' }, { to: 'finding:2', body: 'Noted in the body' }] };
  await publish({ repo: 'acme/api', number: 1 }, result, {}, { git, rest, read, findings: [{ no: 1, path: 'a.js', line: 1 }, { no: 2 }] });
  assert.deepEqual(calls, [
    ['repos/acme/api/pulls/1/reviews', { event: 'COMMENT', body: 'Self-review\n\nGeneral note', comments: [{ path: 'a.js', line: 1, side: 'RIGHT', body: 'Use const' }] }],
    ['repos/acme/api/pulls/1/comments/701/replies', { body: 'Fixed' }],
    ['repos/acme/api/issues/1/comments', { body: 'Noted in the body' }],
  ]);
});

test('publish: a finding on a line outside the diff (422) goes into the review body, and its reply to the pull request', async () => {
  const calls = [];
  const rest = async (method, endpoint, body) => {
    calls.push([endpoint, body]);
    if (body.comments?.length) throw new Error('gh: Unprocessable Entity (HTTP 422)');
    return { id: 41, html_url: 'https://github.com/acme/api/pull/1#pullrequestreview-41' };
  };
  const result = { branches: [], issues: [], review: { body: 'Self-review', comments: [{ no: 1, body: 'Use const' }] }, replies: [{ to: 'finding:1', body: 'Fixed' }] };
  await publish({ repo: 'acme/api', number: 1 }, result, {}, { git, rest, read: async () => [], findings: [{ no: 1, path: 'a.js', line: 1 }] });
  assert.deepEqual(calls.slice(1), [
    ['repos/acme/api/pulls/1/reviews', { event: 'COMMENT', body: 'Self-review\n\n**a.js:1**\n\nUse const', comments: [] }],
    ['repos/acme/api/issues/1/comments', { body: 'Fixed' }],
  ]);
});

test('applyHandback: tells the run to commit on docket/pr-<n> and that it cannot publish', () => {
  const text = applyHandback({ url: 'https://github.com/o/r/pull/4', repo: 'o/r', number: 4, head: 'feat' });
  assert.match(text, /on branch docket\/pr-4 at its head/);
  assert.match(text, /git switch -c docket\/pr-4-<short-name> origin\/<base>/);
  assert.match(text, /not with docket-act either: docket-gits does them after the user checks your work/);
  assert.match(text, /name "feat", local "docket\/pr-4"/);
  // Work left for the user must not read as done in a reply
  assert.match(text, /do not write it as done/);
});

test('collectResult / publish: a new pull request body replaces the body read after the run, unless someone changed it since', async (t) => {
  const { pr, clone, ctx } = await setup(t);
  const answer = { done: true, summary: '', branches: [], issues: [], replies: [{ to: `${pr.url}#issuecomment-1`, body: 'Added' }], prBody: 'Body\n- #2 {issue:i}' };
  let live = 'Body';
  const read = async () => ({ body: live });
  const result = await collectResult(answer, { ...ctx, read });
  assert.deepEqual([result.prBody, result.bodyBefore], ['Body\n- #2 {issue:i}', 'Body']);
  // The same body is no change
  assert.equal((await collectResult({ ...answer, prBody: 'Body' }, { ...ctx, read })).prBody, null);

  const calls = [];
  const rest = async (method, endpoint, body) => (calls.push([method, endpoint, body]), { html_url: 'u' });
  live = 'Body edited by someone';
  await assert.rejects(publish(pr, result, {}, { clone, git, rest, read }), /pull request body changed since the run/);
  assert.equal(calls.length, 0);
  live = 'Body';
  const progress = await publish(pr, result, { issues: { i: 'I' } }, { clone, git, rest, read });
  assert.deepEqual(calls.map(([m, e, b]) => [m, e, b.body]), [['PATCH', `repos/${pr.repo}/pulls/${pr.number}`, 'Body\n- #2 I'], ['POST', `repos/${pr.repo}/issues/${pr.number}/comments`, 'Added']]);
  // A retry doesn't edit it again
  await publish(pr, result, progress, { clone, git, rest, read });
  assert.equal(calls.length, 2);
});

test('changedFiles: the paths that need a confirmation are the workspace\'s list; making a file executable always does', () => {
  const raw = ':100644 100644 a b M\t.github/workflows/ci.yml\n:100644 100644 a b M\t.gitlab-ci.yml\n:100644 100644 a b M\tdeploy/prod.tf\n:100644 100644 a b M\tdeploy/x/y.tf\n:000000 100755 0 c A\tbin/run';
  assert.deepEqual(changedFiles(raw).risky, ['.github/workflows/ci.yml', '.gitlab-ci.yml', 'bin/run (executable)']);
  assert.deepEqual(changedFiles(raw, ['deploy/*.tf']).risky, ['deploy/prod.tf', 'bin/run (executable)']);
  assert.deepEqual(changedFiles(raw, ['deploy/**']).risky, ['deploy/prod.tf', 'deploy/x/y.tf', 'bin/run (executable)']);
  assert.deepEqual(changedFiles(raw, []).risky, ['bin/run (executable)']);
  // Regex characters in a pattern are plain text
  assert.deepEqual(changedFiles(':100644 100644 a b M\taXb', ['a.b']).risky, []);
});

test('collectResult: split branches follow the workspace\'s name pattern, and the run is told the name', async (t) => {
  const { pr, answer, ctx } = await setup(t);
  const result = await collectResult(answer, { ...ctx, splitBranch: 'split/{pr}-{name}' });
  assert.deepEqual(result.branches.map((b) => b.name), ['feature', 'split/1-docs']);
  await assert.rejects(collectResult(answer, { ...ctx, splitBranch: '{head}' }), /Invalid split branch/);
  assert.match(applyHandback(pr, '', 'split/{pr}-{name}'), /it will be split\/1-<short-name>/);
  assert.doesNotMatch(applyHandback(pr), /it will be/);
});
