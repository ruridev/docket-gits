'use strict';

// A repository's commit rules for the requirements flow (settings repos[repo]), next to its merge method (merging.js):
//   commitPattern  a regular expression every commit subject of the flow's must match (the code step's and the review
//                  loop's: the server checks them before they are pushed, and gives the rule to those steps)
//   commitPrefix   put before the subject of the commits the server writes itself (the update step's merge of the
//                  base, and the merge or squash commit)
//   branchPattern  the name of a requirement's branch on the hosting: {id} the requirement's id, {issue} the number of
//                  the issue its pull request closes (one of the two is required, so each is its own), {slug} a few
//                  words of what it does (the code step's, else its title). A start over adds -2, -3, ...
// Empty fields keep docket-gits' own ways: any subject, no prefix, docket/req-{id}.

const DEFAULT_BRANCH = 'docket/req-{id}';
const MAX_PATTERN = 200;
const MAX_PREFIX = 60;

// A branch name git takes (a subset of git check-ref-format, as the settings' split branches use)
const branchOk = (name) => /^[A-Za-z0-9._/-]{1,200}$/.test(name) && !/\.\.|\/\/|^[-/.]|[/.]$|\.lock(\/|$)|\/\./.test(name);

const slugOf = (title) => String(title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'change';

const regexOf = (pattern) => {
  try {
    return pattern ? new RegExp(pattern) : null;
  } catch {
    return null;
  }
};

// Each field as the settings keep it, or undefined when the value can't be kept (the field is then dropped)
const clean = {
  // As typed: a space at either end is part of the expression
  commitPattern: (v) => (typeof v === 'string' && v.length <= MAX_PATTERN && !/[\r\n]/.test(v) && (v.trim() === '' || regexOf(v)) ? (v.trim() && v) : undefined),
  commitPrefix: (v) => (typeof v === 'string' && v.length <= MAX_PREFIX && !/[\r\n]/.test(v) ? v.replace(/^\s+/, '') : undefined),
  branchPattern: (v) => {
    if (typeof v !== 'string') return undefined;
    const p = v.trim();
    if (!p) return '';
    return (p.includes('{id}') || p.includes('{issue}')) && !/\{(?!id\}|slug\}|issue\})/.test(p) && branchOk(p.replace(/\{id\}/g, 'abc123').replace(/\{slug\}/g, 'some-title').replace(/\{issue\}/g, '123')) ? p : undefined;
  },
  // The form of the flow's pull request titles, such as a prefix the repository's checks ask for: {title} is the
  // requirement's (or the part's issue's) title
  prTitle: (v) => {
    if (typeof v !== 'string' || v.length > MAX_PATTERN || /[\r\n]/.test(v)) return undefined;
    const p = v.trim();
    return !p || p.includes('{title}') ? p : undefined;
  },
};

// A pull request's title by the repository's form (clean.prTitle), or the title itself
const prTitleOf = (form, title) => (clean.prTitle(form) ? clean.prTitle(form).replace(/\{title\}/g, () => title) : title);

// A repository's rules as the flow uses them: { pattern, prefix, branch }
const rulesOf = (repoSettings) => {
  const r = repoSettings && typeof repoSettings === 'object' ? repoSettings : {};
  return { pattern: clean.commitPattern(r.commitPattern) || '', prefix: clean.commitPrefix(r.commitPrefix) || '', branch: clean.branchPattern(r.branchPattern) || DEFAULT_BRANCH };
};

// The branch of a requirement's flow by the pattern: one per attempt, so a start over never writes on a branch already pushed
// issue: the number of the issue the pull request closes (a pattern with {issue} and none: docket-gits' own name);
// slug: a few words of what it does, else its title's
function branchName(pattern, req, attempt = 1, { issue = null, slug = '' } = {}) {
  let p = clean.branchPattern(pattern || '') || DEFAULT_BRANCH;
  if (p.includes('{issue}') && !issue) p = DEFAULT_BRANCH;
  const name = p.replace(/\{id\}/g, req.id).replace(/\{issue\}/g, String(issue)).replace(/\{slug\}/g, slugOf(slug || req.title));
  return `${name}${attempt > 1 ? `-${attempt}` : ''}`;
}

// The commits whose subject breaks the pattern: [{ sha, subject }] of commits: [{ sha, subject, merge }]. Merge commits
// (git names them) are not the flow's to word
function subjectsOff(pattern, commits) {
  const re = regexOf(pattern);
  if (!re) return [];
  return commits.filter((c) => !c.merge && !re.test(c.subject));
}

// The message of a commit the server writes: the prefix, then what it says
const serverMessage = (rules, text) => `${rules?.prefix || ''}${text}`;

// The title of the merge or squash commit the base gets (merging.js; a rebase writes none). number: the pull
// request's, when the hosting has one
function mergeTitle(rules, { method, title, branch, base, number = null }) {
  if (method === 'squash') return serverMessage(rules, `${title}${number ? ` (#${number})` : ''}`);
  return serverMessage(rules, number ? `Merge pull request #${number} from ${branch}` : `Merge ${branch} into ${base}`);
}

// The rules as the code and review loop steps get them (part of their input), '' when there are none
function promptBlock(rules) {
  const lines = [];
  if (rules?.pattern) lines.push(`- Every commit subject (its first line) must match the regular expression \`${rules.pattern}\`. Commits that don't are not pushed: docket-gits sends them back to be reworded.`);
  if (rules?.prefix) lines.push(`- The commits docket-gits writes itself start with "${rules.prefix}".`);
  if (rules?.branch && rules.branch !== DEFAULT_BRANCH) lines.push(`- The flow's branch is named by the repository's pattern \`${rules.branch}\`; docket-gits makes it.`);
  return lines.length ? `\n\n## Commit rules of this repository\n${lines.join('\n')}` : '';
}

module.exports = { DEFAULT_BRANCH, clean, prTitleOf, rulesOf, branchName, slugOf, subjectsOff, serverMessage, mergeTitle, promptBlock };
