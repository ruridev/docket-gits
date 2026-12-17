'use strict';

// Requirements, the input of docket-gits' second flow (flow.js): a finished requirements document goes in, and the
// flow plans, writes the code and its tests, reviews and fixes it, merges it and reports. Pure functions; the server
// keeps the list in the workspace's requirements.json.
//
// The text is the flow's untrusted input: other people can edit a requirements document. So the user checks it at
// the start gate and docket-gits pins it there (its text and SHA-256): every step after works from the pinned text,
// and a later change to the source never reaches the running flow. Starting over keeps the pinned text; a changed
// requirement goes in as a new one.
//
// Data shapes
//   Requirement: { id, title, repo: 'owner/name', base: the branch to merge into, more, mergeMode, source, draft,
//     pinned, reading, job, createdAt }
//     more: further repositories the requirement spans, in the order they are worked and merged after repo:
//       [{ repo, base, job }] (job: that part's job, flow.js); empty for one repository
//     mergeMode: 'together' | 'each' (flow.js runRequirement), set from the settings when the user starts it
//     source: { kind: 'paste' | 'file' | 'mcp', name: a file's name or the MCP server's, ref: what the MCP step reads }
//     draft: the text while it can still change (before the start gate)
//     pinned: null, or { text, hash: SHA-256 hex of text, at } once the user started it; never changed after
//     reading: null, or the MCP reading step: { status: 'running' | 'failed', error }
//     check: null, or the requirement checks on the draft (flowsettings.js flowViews), before the start gate:
//       { status: 'running' | 'failed' | 'done', hash: the draft's hash it checked, questions: [{ id, name, how,
//       required, title?, text?, why?, quote? }], passed: [{ name, verdict: 'present' | 'na', note }], error, log, at }
//     from: undefined, or where it came from: { issue: { repo, number, url } } the issue the user tracks it in (its pull
//       requests are linked to it, and the plan drafts issues under it on the roadmap), or, for one docket-gits made
//       for failures it met, { requirement, names, issue } (server.js reportUnrelated)
//     answers: the answers to the questions, as pinned: { [question id]: text }, skipped: [question ids]
//     job: null, or the flow's job (flow.js)

const crypto = require('node:crypto');
const { hasSection } = require('./flowsettings');
const { supplementText } = require('./flowtexts');

const MAX_TEXT = 200 * 1024;
const MAX_ANSWER = 5000;
const MAX_TITLE = 200;
const MAX_MORE = 9;
const KINDS = ['paste', 'file', 'mcp'];
const REPO = /^(?!\.+\/)[\w.-]+\/(?!\.+$)[\w.-]+$/;
// A branch name git accepts, without anything a command line could take for an option
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[\w./-]{1,200}$/;
const ISSUE_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d{0,9})\/?$/;

const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const newId = () => `r${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * A new requirement from what the user gave: { title, repo, base, kind, name, ref, text }. Throws with code 'invalid'
 * and a message. An MCP requirement has no text yet: its reading step fills the draft.
 */
function create(input = {}, now = Date.now()) {
  const fail = (message) => { throw Object.assign(new Error(message), { code: 'invalid' }); };
  const kind = KINDS.includes(input.kind) ? input.kind : fail('kind must be paste, file or mcp');
  const repo = typeof input.repo === 'string' && REPO.test(input.repo.trim()) ? input.repo.trim() : fail('repo must be owner/name');
  const base = typeof input.base === 'string' && BRANCH.test(input.base.trim()) ? input.base.trim() : fail('base must be a branch name');
  const text = typeof input.text === 'string' ? input.text : '';
  if (text.length > MAX_TEXT) fail(`the text is longer than ${MAX_TEXT} characters`);
  if (kind !== 'mcp' && !text.trim()) fail('the text is empty');
  const ref = clip(input.ref, 2000).trim();
  if (kind === 'mcp' && !ref) fail('say what the MCP step reads');
  const title = clip(input.title, MAX_TITLE).trim() || firstLine(text) || ref.slice(0, MAX_TITLE) || 'Requirement';
  // Further repositories, in order: each once, with a branch to merge into
  if (input.more !== undefined && !Array.isArray(input.more)) fail('more must be a list of repositories');
  if ((input.more || []).length > MAX_MORE) fail(`at most ${MAX_MORE + 1} repositories`);
  const more = (input.more || []).map((m) => {
    const r = typeof m?.repo === 'string' && REPO.test(m.repo.trim()) ? m.repo.trim() : fail('each further repository must be owner/name');
    const b = typeof m?.base === 'string' && BRANCH.test(m.base.trim()) ? m.base.trim() : fail(`the branch to merge ${r} into must be a branch name`);
    return { repo: r, base: b, job: null };
  });
  const names = [repo, ...more.map((m) => m.repo)].map((r) => r.toLowerCase());
  if (new Set(names).size !== names.length) fail('each repository may be named only once');
  // The issue the user tracks it in: written to by the flow, so only one of the requirement's own owner
  let issue = null;
  if (typeof input.issue === 'string' && input.issue.trim()) {
    const m = ISSUE_URL.exec(input.issue.trim()) || fail("the issue's URL must be https://github.com/owner/name/issues/number");
    if (!REPO.test(m[1]) || m[1].split('/')[0].toLowerCase() !== repo.split('/')[0].toLowerCase()) fail("the issue must belong to the same owner as the repository");
    issue = { repo: m[1], number: Number(m[2]), url: `https://github.com/${m[1]}/issues/${m[2]}` };
  }
  return {
    id: newId(), title, repo, base, more, mergeMode: null,
    source: { kind, name: clip(input.name, 200).trim(), ref: kind === 'mcp' ? ref : '' },
    draft: kind === 'mcp' ? '' : text, pinned: null, reading: null, check: null, job: null, createdAt: now,
    ...(issue && { from: { issue } }),
  };
}

// The first heading or line of a document, as a title
function firstLine(text) {
  const line = String(text).split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
  return line.slice(0, MAX_TITLE);
}

/**
 * The start gate: the user checked the text and starts the flow. Pins exactly the text the user saw (seen: its hash,
 * so a draft that changed in between, such as an MCP read finishing again, is never pinned unseen), with the answers
 * to its questions under it (compose). The checks must have run on that same text, and every required question must
 * be answered; others may be skipped. Returns the requirement with pinned set; one already pinned keeps its text.
 * input: { answers: { [question id]: text }, skipped: [question ids], lang: the headings' language }
 */
function pin(req, seen, now = Date.now(), input = {}) {
  if (req.pinned) return req;
  const text = req.draft || '';
  const fail = (code, message, extra = {}) => { throw Object.assign(new Error(message), { code, ...extra }); };
  if (!text.trim()) fail('empty', 'there is no text to start from');
  if (req.reading?.status === 'running') fail('reading', 'the MCP step is still reading');
  if (seen !== hashOf(text)) fail('changed', 'the text changed since it was shown: check it again');
  if (req.check?.status !== 'done' || req.check.hash !== hashOf(text)) fail('unchecked', 'the requirement checks have not run on this text yet');
  const answers = {};
  const skipped = [];
  for (const q of req.check.questions) {
    const a = typeof input.answers?.[q.id] === 'string' ? input.answers[q.id].trim() : '';
    if (a.length > MAX_ANSWER) fail('invalid', `the answer to "${q.name}" is longer than ${MAX_ANSWER} characters`);
    if (a) answers[q.id] = a;
    else if (!q.required && Array.isArray(input.skipped) && input.skipped.includes(q.id)) skipped.push(q.id);
    else fail('unanswered', `answer "${q.name}" first${q.required ? '' : ', or skip it'}`, { question: q.id });
  }
  const pinned = compose(text, req.check.questions, answers, skipped, input.lang);
  return { ...req, answers, skipped, pinned: { text: pinned, hash: hashOf(pinned), at: now } };
}

// The text that is pinned: the document, then the answers under a supplement heading, then the questions skipped
function compose(text, questions, answers, skipped, lang) {
  const sup = supplementText(lang);
  const label = (q) => (q.how === 'section' ? q.title : `${q.name}: ${q.text}`);
  const parts = [text.replace(/\s+$/, '')];
  const answered = questions.filter((q) => answers[q.id]);
  if (answered.length) parts.push(`## ${sup.title}`, ...answered.map((q) => `### ${label(q)}\n\n${answers[q.id]}`));
  const left = questions.filter((q) => skipped.includes(q.id));
  if (left.length) parts.push(`## ${sup.skipped}`, left.map((q) => `- ${label(q)}`).join('\n'));
  return answered.length || left.length ? `${parts.join('\n\n')}\n` : text;
}

/**
 * The check's outcome, in the list's order: a section check passes when the document has a heading of that title
 * (no AI needed); a content check is the AI's answer ({ results: [{ id, applies, covered, question, why, quote,
 * note }] }). A content check the answer leaves out is an error: the check failed, so nothing is taken as covered
 * by mistake. Returns { questions, passed }
 */
function checkOutcome(text, views, answer) {
  const results = new Map((Array.isArray(answer?.results) ? answer.results : []).filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const questions = [];
  const passed = [];
  for (const v of views) {
    if (v.how === 'section') {
      if (hasSection(text, v.check)) passed.push({ name: v.name, verdict: 'present', note: '' });
      else questions.push({ id: v.id, name: v.name, how: 'section', required: v.required, title: v.check });
      continue;
    }
    const r = results.get(v.id);
    if (!r) throw Object.assign(new Error(`the answer has no result for the check "${v.name}"`), { code: 'answer' });
    const say = (k, max) => clip(r[k], max).trim();
    if (r.applies === true && r.covered !== true && say('question', 1000)) questions.push({ id: v.id, name: v.name, how: 'content', required: v.required, text: say('question', 1000), why: say('why', 1000), quote: say('quote', 500) });
    else passed.push({ name: v.name, verdict: r.applies === true ? 'present' : 'na', note: say('note', 1000) });
  }
  return { questions, passed };
}

// What a draft may still be changed to: only before the start gate
function editDraft(req, text) {
  if (req.pinned) throw Object.assign(new Error('the requirement is pinned: put a changed one in as a new requirement'), { code: 'pinned' });
  if (typeof text !== 'string' || text.length > MAX_TEXT) throw Object.assign(new Error('not a text'), { code: 'invalid' });
  return { ...req, draft: text, check: null };
}

// The MCP step's answer: the document's body (and title), which becomes the draft. Anything else is dropped
function fromReading(req, answer) {
  const body = typeof answer?.body === 'string' ? answer.body.slice(0, MAX_TEXT) : '';
  if (!body.trim()) return { ...req, reading: { status: 'failed', error: 'the MCP step returned no text' } };
  const title = req.title === 'Requirement' || req.title === req.source.ref.slice(0, MAX_TITLE) ? (clip(answer.title, MAX_TITLE).trim() || req.title) : req.title;
  return { ...req, title, draft: body, reading: null, check: null };
}

// The list as the board shows it: everything but the job's internal paths
const view = (r) => ({ ...r, draftHash: r.draft ? hashOf(r.draft) : null, job: r.job && { ...r.job, ws: undefined },
  more: (r.more || []).map((m) => ({ ...m, job: m.job && { ...m.job, ws: undefined } })) });

module.exports = { MAX_TEXT, MAX_ANSWER, KINDS, hashOf, create, pin, compose, checkOutcome, editDraft, fromReading, firstLine, view, BRANCH };
