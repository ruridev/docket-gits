'use strict';

// The Git hosting of a workspace, as docket-act (act.js) uses it. Everything that differs between hostings lives
// behind this one shape, so docket-act and the runs never know which hosting they talk to:
//   { name, can: Set of actions it has, account(), read(target, what), comment(target, body),
//     lineComment(target, { path, line, body }), reply(target, { id, body }), merge(target, { sha }) (by the
//     repository's merge method: target.merge = { method, title, who }, merging.js, never anything but the tested files),
//     and where can has 'issues': openIssue(repo, { title, body }) → { number, url }, commentIssue(repo, number, body),
//     closeIssue(repo, number) (the requirements flow's tickets, written by the server only: act.issueChecked),
//     and where it has pull requests: closePull(repo, number) (the pull request of a requirement's attempt that was
//     started over, by the server only) }
// target: a run's pinned target (see act.js). Pushing is plain git and the same everywhere, so it is not here.
// GitHub works through gh with the workspace's own login, outside every sandbox: runs never hold the token.
// "git only" has no pull requests: no comments or reviews, only what git itself can tell and do.

const { execFile } = require('node:child_process');
const { methodOf, mergeResult, checkMerged } = require('./merging');

const READS = ['view', 'diff', 'files', 'comments', 'checks'];

// The token of a workspace's GitHub login, asked outside the sandbox and kept for a few minutes. Only where to find
// it is saved: env, the name of an environment variable holding it; else user, a gh account (empty: gh's active one).
// Tokens already in the server's environment are kept from gh, so it answers for the account asked
function tokenSource({ user = '', env = '' } = {}, ttlMs = 5 * 60e3) {
  if (env) {
    return () => {
      const value = (process.env[env] || '').trim();
      return value ? Promise.resolve(value) : Promise.reject(new Error(`the environment variable ${env} is empty`));
    };
  }
  let cached = null;
  let at = 0;
  const ghEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$/.test(k)));
  return () => new Promise((resolve, reject) => {
    if (cached && Date.now() - at < ttlMs) return resolve(cached);
    execFile('gh', ['auth', 'token', '--hostname', 'github.com', ...(user ? ['--user', user] : [])], { env: ghEnv }, (err, stdout) => {
      if (err || !stdout.trim()) return reject(new Error(user ? `gh is not logged in as ${user}` : 'gh is not logged in'));
      cached = stdout.trim();
      at = Date.now();
      resolve(cached);
    });
  });
}

// One JSON value per line (gh --jq output) as an array
const lines = (out) => String(out).split('\n').filter(Boolean).map((l) => JSON.parse(l));

/**
 * GitHub. gh(args, input): runs gh with the workspace's login and resolves to stdout (server.js gives it).
 * login: the workspace's account when already known (the board's viewer, or the ghUser setting).
 * git: runs git (server.js gives it): a merge is checked on the target's clone before and after GitHub makes it.
 */
function github({ gh, git = null, login = () => '' }) {
  const pr = (t) => `repos/${t.repo}/pulls/${t.number}`;
  const api = (args, input) => gh(['api', ...args], input);
  const post = (endpoint, body) => api(['-X', 'POST', endpoint, '--input', '-'], JSON.stringify(body)).then((out) => (out ? JSON.parse(out) : {}));
  const reads = {
    view: async (t) => {
      const p = JSON.parse(await api([pr(t)]));
      return { number: p.number, url: p.html_url, title: p.title, body: p.body || '', state: p.merged_at ? 'merged' : p.state, draft: Boolean(p.draft),
        author: p.user?.login || null, base: p.base?.ref || null, head: p.head?.ref || null, headSha: p.head?.sha || null,
        labels: (p.labels || []).map((l) => l.name), additions: p.additions, deletions: p.deletions, changedFiles: p.changed_files };
    },
    diff: (t) => api(['-H', 'Accept: application/vnd.github.diff', pr(t)]),
    files: async (t) => lines(await api(['--paginate', `${pr(t)}/files?per_page=100`, '--jq', '.[] | {path: .filename, status, additions, deletions}'])),
    // Review threads (line comments), review bodies and comments on the whole pull request, oldest first
    comments: async (t) => {
      const [line, reviews, issue] = await Promise.all([
        api(['--paginate', `${pr(t)}/comments?per_page=100`, '--jq', '.[] | {kind: "line", id, url: .html_url, author: .user.login, path, line: (.line // .original_line), inReplyTo: .in_reply_to_id, body, at: .created_at}']),
        api(['--paginate', `${pr(t)}/reviews?per_page=100`, '--jq', '.[] | select(.body != "") | {kind: "review", id, url: .html_url, author: .user.login, state, body, at: .submitted_at}']),
        api(['--paginate', `repos/${t.repo}/issues/${t.number}/comments?per_page=100`, '--jq', '.[] | {kind: "comment", id, url: .html_url, author: .user.login, body, at: .created_at}']),
      ]);
      return [...lines(line), ...lines(reviews), ...lines(issue)].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    },
    checks: async (t) => lines(await api(['--paginate', `repos/${t.repo}/commits/${t.headSha}/check-runs?per_page=100`, '--jq', '.check_runs[] | {name, status, conclusion, url: .html_url}'])),
  };
  return {
    name: 'github',
    can: new Set([...READS, 'comment', 'line-comment', 'reply', 'push', 'merge', 'issues']),
    account: async () => login() || (await api(['user', '--jq', '.login'])).trim(),
    read: (t, what) => reads[what](t),
    comment: (t, body) => post(`repos/${t.repo}/issues/${t.number}/comments`, { body }).then((r) => r.html_url || null),
    lineComment: (t, { path, line, body }) => post(`${pr(t)}/comments`, { body, commit_id: t.headSha, path, line, side: 'RIGHT' }).then((r) => r.html_url || null),
    reply: (t, { id, body }) => post(`${pr(t)}/comments/${id}/replies`, { body }).then((r) => r.html_url || null),
    // GitHub refuses when the head is no longer sha; the clone checks that the result has exactly sha's files
    merge: async (t, { sha }) => {
      const method = methodOf(t.merge?.method);
      const checked = git && t.clone ? await mergeResult(git, t.clone, { base: t.base, sha, method, title: t.merge?.title, who: t.merge?.who }) : null;
      const body = { sha, merge_method: method, ...(method !== 'rebase' && t.merge?.title && { commit_title: t.merge.title }) };
      const out = await api(['-X', 'PUT', `${pr(t)}/merge`, '--input', '-'], JSON.stringify(body));
      const made = (out ? JSON.parse(out) : {}).sha;
      if (checked && made) await checkMerged(git, t.clone, { base: t.base, made, tree: checked.tree, sha });
      return t.url || null;
    },
    openIssue: (repo, { title, body }) => post(`repos/${repo}/issues`, { title, body }).then((r) => ({ number: r.number, url: r.html_url || null })),
    commentIssue: (repo, number, body) => post(`repos/${repo}/issues/${number}/comments`, { body }).then((r) => r.html_url || null),
    closeIssue: (repo, number) => api(['-X', 'PATCH', `repos/${repo}/issues/${number}`, '--input', '-'], JSON.stringify({ state: 'closed', state_reason: 'completed' })).then(() => null),
    closePull: (repo, number) => api(['-X', 'PATCH', `repos/${repo}/pulls/${number}`, '--input', '-'], JSON.stringify({ state: 'closed' })).then(() => null),
  };
}

/**
 * Git only: no pull requests on the hosting. git(args) runs git as server.js does; the target's clone has the
 * branch and its base. Reads come from git; merging makes, in the clone, the commit the base becomes by the
 * repository's merge method (merging.js) and pushes the base to it, never forced.
 */
function gitOnly({ git, login = () => '' }) {
  const range = (t) => [`refs/remotes/origin/${t.base}`, t.headSha];
  return {
    name: 'git',
    can: new Set(['view', 'diff', 'files', 'push', 'merge']),
    account: async () => login(),
    read: async (t, what) => {
      if (what === 'diff') return git(['-C', t.clone, 'diff', `${range(t)[0]}...${range(t)[1]}`]);
      if (what === 'files') {
        return (await git(['-C', t.clone, 'diff', '--name-status', `${range(t)[0]}...${range(t)[1]}`])).split('\n').filter(Boolean)
          .map((l) => { const [status, file] = l.split('\t'); return { path: file, status }; });
      }
      const log = (await git(['-C', t.clone, 'log', '--format=%H%x1f%an%x1f%s', `${range(t)[0]}..${range(t)[1]}`])).split('\n').filter(Boolean)
        .map((l) => { const [sha, author, subject] = l.split('\x1f'); return { sha, author, subject }; });
      return { branch: t.branch, base: t.base, headSha: t.headSha, commits: log };
    },
    merge: async (t, { sha }) => {
      const made = await mergeResult(git, t.clone, { base: t.base, sha, method: t.merge?.method, title: t.merge?.title || `Merge ${t.branch} into ${t.base}`, who: t.merge?.who });
      await git(['-C', t.clone, 'push', '--quiet', 'origin', `${made.sha}:refs/heads/${t.base}`]);
      return null;
    },
  };
}

// The environment variable gh itself would sign in with on github.com (GH_TOKEN before GITHUB_TOKEN), or ''
const envTokenName = (env = process.env) => ['GH_TOKEN', 'GITHUB_TOKEN'].find((k) => (env[k] || '').trim()) || '';

module.exports = { READS, tokenSource, envTokenName, github, gitOnly };
