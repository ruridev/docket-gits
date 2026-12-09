'use strict';

// How the requirements flow's change goes into the base branch: each repository's merge method (settings
// repos[repo].mergeMethod), the same on every hosting.
//   merge   a merge commit of the tested head on the base (the default)
//   squash  one new commit on the base with the tested head's files
//   rebase  the flow's own commits replayed on the base (merge commits dropped, as git rebase does)
// What merges is exactly what was tested and gated: the tested head already holds the latest base (the update step
// sees to that, and this checks it again), and the commit the base becomes must have exactly the tested head's files
// (its tree). For merge and squash that holds by construction; a rebase whose replay ends with other files, or stops on
// a conflict, is refused before anything moves. With git only the server makes that commit and pushes it (never
// forced); a hosting that merges itself (GitHub) is checked the same way before, and its merge commit after.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const METHODS = ['merge', 'squash', 'rebase'];
const methodOf = (v) => (METHODS.includes(v) ? v : 'merge');

const rev = async (git, clone, what) => (await git(['-C', clone, 'rev-parse', '--verify', what])).trim();

/**
 * Builds, in clone, the commit base would become when sha merges by method (nothing is pushed). git(args): runs git
 * as workspace.js does. title: the message of a merge or squash commit. who: { name, email } its author and committer.
 * Resolves to { sha: that commit, tip: the base's latest commit, tree: the tested head's tree }, or rejects with why
 * it can't be merged exactly.
 */
async function mergeResult(git, clone, { base, sha, method, title, who = {} }) {
  const ref = `refs/remotes/origin/${base}`;
  await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:${ref}`]);
  const tip = await rev(git, clone, ref);
  await git(['-C', clone, 'merge-base', '--is-ancestor', tip, sha]).catch(() => {
    throw new Error(`${sha.slice(0, 12)} does not hold the latest ${base}: it was not tested as it would merge`);
  });
  const tree = await rev(git, clone, `${sha}^{tree}`);
  const id = ['-c', `user.name=${who.name || 'docket-gits'}`, '-c', `user.email=${who.email || 'docket-gits@localhost'}`, '-c', 'commit.gpgsign=false'];
  const m = methodOf(method);
  let made;
  if (tip === sha) made = sha;
  else if (m === 'merge') made = (await git([...id, '-C', clone, 'commit-tree', tree, '-p', tip, '-p', sha, '-m', title || `Merge into ${base}`])).trim();
  else if (m === 'squash') made = (await git([...id, '-C', clone, 'commit-tree', tree, '-p', tip, '-m', title || `Squash into ${base}`])).trim();
  else made = await replay(git, clone, { tip, sha, id });
  if ((await rev(git, clone, `${made}^{tree}`)) !== tree) {
    throw new Error(`a ${m} of ${sha.slice(0, 12)} into ${base} would not give exactly the tested files: merge it by hand, or use another merge method`);
  }
  return { sha: made, tip, tree };
}

// The rebase: sha's own commits replayed on tip, in a worktree of its own that is removed after
async function replay(git, clone, { tip, sha, id }) {
  const dir = path.join(path.dirname(clone), `.${path.basename(clone)}-rebase-${crypto.randomBytes(4).toString('hex')}`);
  await git(['-C', clone, 'worktree', 'add', '--quiet', '--detach', dir, sha]);
  try {
    await git([...id, '-C', dir, 'rebase', '--quiet', '--no-autosquash', tip]).catch(async () => {
      await git(['-C', dir, 'rebase', '--abort']).catch(() => {});
      throw new Error(`rebasing ${sha.slice(0, 12)} onto the base stops on a conflict: use the merge or squash method for this repository`);
    });
    return await rev(git, dir, 'HEAD');
  } finally {
    await git(['-C', clone, 'worktree', 'remove', '--force', dir]).catch(() => fs.rmSync(dir, { recursive: true, force: true }));
    await git(['-C', clone, 'worktree', 'prune']).catch(() => {});
  }
}

// After a hosting merged by itself: its commit (made, fetched with the base) has exactly the tested tree
async function checkMerged(git, clone, { base, made, tree, sha }) {
  await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  const got = await rev(git, clone, `${made}^{tree}`).catch(() => null);
  if (got !== tree) throw new Error(`merged as ${String(made).slice(0, 12)}, but its files are not exactly those of the tested head ${sha.slice(0, 12)}`);
}

module.exports = { METHODS, methodOf, mergeResult, checkMerged };
