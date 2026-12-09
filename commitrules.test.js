'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const commitrules = require('./commitrules');
const { newJob, runFlow } = require('./flow');
const requirements = require('./requirements');
const act = require('./act');
const { git } = require('./workspace');

test('commit rules: what the settings keep, the branch name, which subjects break the rule, the server-written titles', () => {
  const { clean } = commitrules;
  assert.equal(clean.commitPattern('^(feat|fix): '), '^(feat|fix): ');
  assert.equal(clean.commitPattern('(unclosed'), undefined);
  assert.equal(clean.commitPattern('a\nb'), undefined);
  assert.equal(clean.commitPattern('x'.repeat(201)), undefined);
  assert.equal(clean.commitPrefix('chore: '), 'chore: ');
  assert.equal(clean.commitPrefix('x\ny'), undefined);
  assert.equal(clean.branchPattern(' feature/{id}-{slug} '), 'feature/{id}-{slug}');
  assert.equal(clean.branchPattern(''), '');
  // Each requirement its own branch ({id}), a valid name, only the known placeholders
  for (const bad of ['feature/x', 'feature/{id}..x', '-{id}', '{id}/', 'a b/{id}', '{id}{user}', '{id}.lock']) assert.equal(clean.branchPattern(bad), undefined, bad);

  const req = { id: 'k3x9', title: 'Export orders as CSV!' };
  assert.equal(commitrules.branchName('', req), 'docket/req-k3x9');
  assert.equal(commitrules.branchName('feature/{id}-{slug}', req, 2), 'feature/k3x9-export-orders-as-csv-2');
  assert.equal(commitrules.branchName('nope', req), 'docket/req-k3x9');

  const commits = [{ sha: 'a'.repeat(40), subject: 'feat: add export', merge: false }, { sha: 'b'.repeat(40), subject: 'Add the button', merge: false }, { sha: 'c'.repeat(40), subject: 'Merge main into x', merge: true }];
  assert.deepEqual(commitrules.subjectsOff('^(feat|fix): ', commits).map((c) => c.subject), ['Add the button']);
  assert.deepEqual(commitrules.subjectsOff('', commits), []);

  const rules = commitrules.rulesOf({ commitPattern: '^feat: ', commitPrefix: 'feat: ', branchPattern: 'feature/{id}' });
  assert.equal(commitrules.mergeTitle(rules, { method: 'squash', title: 'Export', number: 12 }), 'feat: Export (#12)');
  assert.equal(commitrules.mergeTitle(rules, { method: 'merge', branch: 'feature/k3x9', base: 'main', number: 12 }), 'feat: Merge pull request #12 from feature/k3x9');
  assert.equal(commitrules.mergeTitle(commitrules.rulesOf({}), { method: 'merge', branch: 'b', base: 'main' }), 'Merge b into main');
  const block = commitrules.promptBlock(rules);
  assert.match(block, /## Commit rules of this repository/);
  assert.match(block, /`\^feat: `/);
  assert.match(block, /start with "feat: "/);
  assert.match(block, /feature\/\{id\}/);
  assert.equal(commitrules.promptBlock(commitrules.rulesOf({})), '');
});

const SHA = (c) => c.repeat(40);
function pinnedReq() {
  const text = '# Greeting\nSay hello on /hello.';
  const req = requirements.create({ kind: 'paste', repo: 'alice/shop', base: 'main', text, title: 'Say hello' });
  const r = requirements.pin({ ...req, check: { status: 'done', hash: requirements.hashOf(text), questions: [], passed: [] } }, requirements.hashOf(text));
  return { ...r, job: newJob() };
}

test("requirements flow: the code and loop steps get the repository's commit rules; subjects that break them go back to be reworded, unpushed", async () => {
  const req = pinnedReq();
  const log = [];
  const prompts = {};
  let round = 0;
  const pr = { repo: req.repo, number: 12, url: 'https://github.com/alice/shop/pull/12', head: null, base: 'main' };
  let sha = null;
  const deps = {
    save: () => {},
    settings: () => ({ gate: false, commit: commitrules.rulesOf({ commitPattern: '^feat: ', branchPattern: 'feature/{id}' }), head: (role) => `/docket-gits:step-${role}` }),
    ownWorktree: async (r, branch, p, opts = {}) => (log.push(['worktree', branch, Boolean(opts.keep)]), { cwd: '/w', branch, startSha: 'f'.repeat(40) }),
    prWorktree: async () => ({ cwd: '/pr', headSha: sha }),
    run: async (role, prompt) => {
      (prompts[role] ||= []).push(prompt);
      if (role === 'plan') return { ok: true, answer: { plan: 'p', tickets: [{ title: 't', body: 'b' }], open: [] } };
      if (role === 'code') return { ok: true, answer: { summary: 'done' } };
      if (role === 'loop') return { ok: true, answer: { findings: [] } };
      return { ok: true, answer: { title: 'Done', body: 'ok' } };
    },
    // First round: one subject breaks the rule; after the reword all keep it
    newCommits: async () => {
      round += 1;
      return { tip: SHA(String(round)), files: ['a.js'], risky: [], commits: round === 1 ? [{ sha: SHA('1'), subject: 'Add hello', merge: false }] : [{ sha: SHA('2'), subject: 'feat: add hello', merge: false }] };
    },
    push: async (ws, tip) => (log.push(['push', tip]), (sha = tip), { ...pr, head: req.job.branch }),
    test: async () => ({ pass: true, command: 'npm test', output: 'ok', sha }),
    changes: async () => ({ files: [], risky: [] }),
    refresh: async () => ({ head: sha }),
    merge: async () => ({ ok: true, url: pr.url }),
  };
  const job = await runFlow(req, deps);
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.branch, `feature/${req.id}`);
  // Nothing was pushed until every subject kept the rule; the second code round kept the commits to reword them
  assert.deepEqual(log.filter((l) => l[0] === 'push'), [['push', SHA('2')]]);
  assert.deepEqual(log.filter((l) => l[0] === 'worktree').map((l) => l[2]).slice(1, 3), [false, true]);
  assert.match(prompts.code[1], /Add hello/);
  assert.match(prompts.code[1], /Reword them/);
  for (const p of [...prompts.code, ...prompts.loop]) assert.match(p, /## Commit rules of this repository[\s\S]*`\^feat: `/);
  assert.equal(job.keepCommits, false);
});

test("docket-act: a push to the flow's branch is refused while a subject breaks the repository's commit rule", async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-rules-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' }).trim();
  sh(tmp, 'init', '-q', '-b', 'docket/pr-12');
  fs.writeFileSync(path.join(tmp, 'a.js'), '1\n');
  sh(tmp, 'add', '.');
  sh(tmp, 'commit', '-q', '-m', 'feat: base');
  const head = sh(tmp, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(tmp, 'a.js'), '2\n');
  sh(tmp, 'commit', '-q', '-am', 'Fix the finding');
  const target = { repo: 'alice/shop', number: 12, clone: tmp, local: 'docket/pr-12', headSha: head, flow: 'r1', commitPattern: '^(feat|fix): ' };
  await assert.rejects(act.preparePush(target, git), /don't match the repository's commit rule \^\(feat\|fix\): .*Fix the finding/);
  sh(tmp, 'commit', '-q', '--amend', '-m', 'fix: the finding');
  const ok = await act.preparePush(target, git);
  assert.deepEqual(ok.commits.map((c) => c.subject), ['fix: the finding']);
  // Without a rule (not the flow's branch, or none set) any subject goes
  sh(tmp, 'commit', '-q', '--amend', '-m', 'Anything');
  assert.equal((await act.preparePush({ ...target, commitPattern: undefined }, git)).commits.length, 1);
});
