'use strict';

// docket-act, the server side: the only way a run reaches the Git hosting, for reading and for writing.
// When a run starts, the server pins its target and opens a socket for that run alone; the docket-act command in the
// run (act-cli.js) asks for actions over it. The rules are all here, outside the sandbox, and hold in every mode:
//   - only the pinned target: another repository or pull request is refused;
//   - the token stays with the server (hosting.js does the calls with the workspace's login);
//   - who the target belongs to decides what a write does. "Mine": the pull request's author is the workspace's own
//     hosting account. Mine: sent right away when the settings allow it (actMineAuto), up to actMineMax writes a run,
//     else waiting like others'. Others': every comment and push waits in the pending list and is sent, exactly as
//     stored, only after the user approves it. Merging others' is never done; merging mine is done only for a pull
//     request the requirements flow opened (flow.js), once its machine checks and the gate for risky changes passed
//     on exactly the head being merged (mergeOpen). A flow's own pull request (target.flow) is the user's work the
//     user started: its writes are sent without asking, within actMineMax, and a risky push still waits.
//   - every write, approval and refusal is recorded.
//
// Data shapes
//   Target, pinned by the server when the run starts:
//     { repo, number, url, branch: the head branch on the hosting, base, headSha: the head the run started at,
//       clone: the server's clone, local: the run's branch in it, author, mine,
//       flow: the id of the requirement whose flow opened this pull request, else absent }
//   Pending item, an outbound action waiting for the user (sent exactly as stored):
//     { id, at, key, run, action: 'comment' | 'line-comment' | 'reply' | 'push', target, body, path, line, replyId,
//       push: { tip, base, commits, files, risky }, checks: null | check results, status: 'pending' | 'failed', error }
//   Record, one per write, approval, rejection and refusal:
//     { at, run, repo, number, action, mine, outcome: 'sent' | 'queued' | 'refused' | 'approved' | 'rejected' | 'failed', id, url, reason }

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { changedFiles, RISKY_PATHS } = require('./publish');
const { subjectsOff } = require('./commitrules');

const SOCKET_DIR = path.join(os.tmpdir(), `docket-gits-${process.getuid?.() ?? 'user'}`);
// Windows: Node can't listen on a Unix socket file there, only on a named pipe (\\.\pipe\...), which has no folder or file mode
const PIPE_PREFIX = '\\\\.\\pipe\\';
// One socket per run, named by the server's port and a random id, so a second instance and other runs have their own
const socketPath = (id) => (process.platform === 'win32' ? `${PIPE_PREFIX}${path.basename(SOCKET_DIR)}-act-${process.env.PORT || 4649}-${id}`
  : path.join(SOCKET_DIR, `act-${process.env.PORT || 4649}-${id}.sock`));

const MAX_REQUEST = 1024 * 1024;
const MAX_BODY = 65536;
const READS = ['view', 'diff', 'files', 'comments', 'checks'];
const WRITES = ['comment', 'line-comment', 'reply', 'push', 'merge'];
const ACTIONS = ['target', ...READS, ...WRITES];
// Writes that post text: a run that sent or queued one has posted its review itself (see wrote in openRun)
const WORDS = ['comment', 'line-comment', 'reply'];

class Refused extends Error {}
const refuse = (message) => { throw new Refused(message); };

// What a write does: { do: 'send' | 'queue' | 'refuse', reason }. Not a setting: the same in every mode
// flow: the target is a pull request the requirements flow opened (only counts when it is mine)
function decide(action, { mine, flow = false, readOnly = false, mineAuto = false, sent = 0, mineMax = 0, risky = false, mergeOpen = false }) {
  if (readOnly) return { do: 'refuse', reason: 'this run only reads' };
  const own = Boolean(mine && flow);
  if (action === 'merge') {
    if (!mine) return { do: 'refuse', reason: "docket-gits never merges a pull request that isn't yours" };
    if (!mergeOpen) return { do: 'refuse', reason: own ? 'the requirements flow merges this pull request itself, once its checks and the gate passed on this head' : 'docket-gits merges only pull requests the requirements flow opened, once its checks and the gate passed' };
    return { do: 'send' };
  }
  if (!mine) return { do: 'queue', reason: "the target isn't yours: the user approves it first" };
  if (!mineAuto && !own) return { do: 'queue', reason: 'the settings send writes to your own pull requests only after you approve them' };
  if (sent >= mineMax) return { do: 'queue', reason: `this run already sent ${sent} writes, the most the settings allow` };
  if (risky) return { do: 'queue', reason: 'the push changes files that need a check (CI, repository settings or executables)' };
  return { do: 'send' };
}

// A request for another repository or pull request than the pinned one: why it is refused, or null
function offTarget(target, { repo, pr } = {}) {
  if (repo != null && String(repo).toLowerCase() !== target.repo.toLowerCase()) return `this run may only reach ${target.repo}, not ${repo}`;
  if (pr != null && Number(pr) !== target.number) return `this run may only reach pull request #${target.number}, not #${pr}`;
  return null;
}

const text = (v, name, max = MAX_BODY) => {
  if (typeof v !== 'string' || !v.trim()) refuse(`${name} is empty`);
  if (v.length > max) refuse(`${name} is longer than ${max} characters`);
  return v;
};
const filePath = (p) => {
  const s = text(p, 'path', 500);
  if (/[\0\r\n\\]/.test(s) || s.startsWith('/') || s.split('/').some((x) => x === '..' || x === '.' || x === '')) refuse(`not a path in the repository: ${s}`);
  return s;
};

// The commits from..to, oldest first: [{ sha, subject, merge }] (merge: it has more than one parent)
async function commitsOf(git, clone, from, to) {
  return (await git(['-C', clone, 'log', '--reverse', '--format=%H%x1f%P%x1f%s', `${from}..${to}`])).split('\n').filter(Boolean)
    .map((l) => { const [sha, parents, subject] = l.split('\x1f'); return { sha, subject, merge: parents.trim().split(' ').length > 1 }; });
}

// The commits a run made on its branch, ready to push: on top of the head it started at, nothing rewritten
async function preparePush(target, git, riskyPaths = RISKY_PATHS) {
  const tip = (await git(['-C', target.clone, 'rev-parse', '--verify', `refs/heads/${target.local}`])).trim();
  if (tip === target.headSha) refuse('there are no new commits on this branch');
  await git(['-C', target.clone, 'merge-base', '--is-ancestor', target.headSha, tip]).catch(() => refuse('the commits do not build on the pull request head: nothing may be rewritten or dropped'));
  const commits = await commitsOf(git, target.clone, target.headSha, tip);
  // The requirements flow's own branch keeps its repository's commit rule (commitrules.js)
  const off = subjectsOff(target.commitPattern, commits);
  if (off.length) refuse(`these commits' subjects don't match the repository's commit rule ${target.commitPattern}: ${off.map((c) => `${c.sha.slice(0, 12)} ${c.subject}`).join('; ')}. Reword them before pushing`);
  const { files, risky } = changedFiles(await git(['-C', target.clone, 'diff', '--raw', '--no-renames', target.headSha, tip]), riskyPaths);
  return { tip, base: target.headSha, commits, files, risky };
}

// Pushes exactly the checked tip, never forced, and only while the branch is still where the commits start
async function sendPush(target, push, git) {
  const remote = (await git(['-C', target.clone, 'ls-remote', 'origin', `refs/heads/${target.branch}`])).split(/\s/)[0];
  if (!remote) refuse(`the branch ${target.branch} is not in ${target.repo}`);
  if (remote !== push.base) refuse(`the branch ${target.branch} moved since these commits were made`);
  await git(['-C', target.clone, 'push', '--quiet', 'origin', `${push.tip}:refs/heads/${target.branch}`]);
  return target.url || null;
}

// A ref that keeps a waiting push's commits in the clone until it is sent or rejected
const holdRef = (id) => `refs/docket/act/${id}`;

// Sends an approved item exactly as it was stored. Resolves to the URL of what was made, if any
function sendItem(item, { hosting, git }) {
  const t = item.target;
  if (item.action === 'comment') return hosting.comment(t, item.body);
  if (item.action === 'line-comment') return hosting.lineComment(t, { path: item.path, line: item.line, body: item.body });
  if (item.action === 'reply') return hosting.reply(t, { id: item.replyId, body: item.body });
  if (item.action === 'push') return sendPush(t, item.push, git);
  return Promise.reject(new Error(`unknown action ${item.action}`));
}

/**
 * Handles one request of a run. run: { id, target, readOnly, sent, queued, key, log } (see openRun).
 * deps: { hosting, git, settings() → { mineAuto, mineMax, riskyPaths }, mergeOpen(target), queue(item), record(entry) }.
 * Resolves to the answer for docket-act: { ok, data } for reads, { ok, status: 'sent' | 'queued', url, id, reason }
 * for writes, { ok: false, error } when refused.
 */
async function handle(run, req, deps) {
  const t = run.target;
  const base = { run: run.log, repo: t.repo, number: t.number, mine: t.mine };
  const action = req?.action;
  try {
    if (!ACTIONS.includes(action)) refuse(`unknown action: ${action}`);
    const off = offTarget(t, req);
    if (off) refuse(off);
    if (action === 'target') {
      return { ok: true, data: { repo: t.repo, number: t.number, url: t.url, branch: t.branch, base: t.base, author: t.author, mine: t.mine, hosting: deps.hosting.name,
        writes: run.readOnly ? 'none: this run only reads' : t.mine ? (deps.settings().mineAuto ? 'sent right away, up to the limit in the settings' : 'wait for the user\'s approval') : 'wait for the user\'s approval; never merged' } };
    }
    if (!deps.hosting.can.has(action)) refuse(`${action} is not available on this workspace's Git hosting (${deps.hosting.name})`);
    if (READS.includes(action)) return { ok: true, data: await deps.hosting.read(t, action) };
    const settings = deps.settings();
    const item = { action, target: t };
    if (action === 'comment' || action === 'line-comment' || action === 'reply') item.body = text(req.body, 'body');
    if (action === 'line-comment') {
      item.path = filePath(req.path);
      if (!Number.isInteger(req.line) || req.line < 1) refuse('line must be a line number');
      item.line = req.line;
    }
    if (action === 'reply') {
      const m = typeof req.to === 'string' && /^(.*)#discussion_r(\d+)$/.exec(req.to.trim());
      if (!m || m[1].replace(/\/$/, '') !== String(t.url).replace(/\/$/, '')) refuse(`reply answers a review thread of ${t.url} (its URL ends in #discussion_r<id>); for anything else use comment`);
      item.replyId = Number(m[2]);
      item.to = req.to.trim();
    }
    if (action === 'push') item.push = await preparePush(t, deps.git, settings.riskyPaths);
    const verdict = decide(action, { mine: t.mine, readOnly: run.readOnly, mineAuto: settings.mineAuto, sent: run.sent, mineMax: settings.mineMax,
      flow: Boolean(t.flow), risky: Boolean(item.push?.risky.length), mergeOpen: action === 'merge' && Boolean(await deps.mergeOpen({ ...t, headSha: run.headSha || t.headSha })) });
    if (verdict.do === 'refuse') refuse(verdict.reason);
    if (verdict.do === 'send') {
      const url = action === 'merge' ? await deps.hosting.merge(t, { sha: run.headSha || t.headSha })
        : await sendItem(item, deps);
      run.sent += 1;
      if (action === 'push') run.headSha = item.push.tip;
      if (WORDS.includes(action)) (run.wrote ||= []).push({ action, status: 'sent', url });
      deps.record({ ...base, action, outcome: 'sent', url });
      return { ok: true, status: 'sent', url };
    }
    const queued = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), key: run.key, run: run.log, ...item, checks: null, status: 'pending' };
    if (queued.push) await deps.git(['-C', t.clone, 'update-ref', holdRef(queued.id), queued.push.tip]);
    await deps.queue(queued);
    run.queued.push(queued);
    if (WORDS.includes(action)) (run.wrote ||= []).push({ action, status: 'queued', id: queued.id });
    deps.record({ ...base, action, outcome: 'queued', id: queued.id, reason: verdict.reason });
    return { ok: true, status: 'queued', id: queued.id, reason: verdict.reason };
  } catch (e) {
    if (!(e instanceof Refused)) {
      // The hosting's or git's own error, without paths or tokens: its last line
      const message = String(e.message || e).trim().split('\n').pop().slice(0, 500);
      if (WRITES.includes(action)) deps.record({ ...base, action, outcome: 'failed', reason: message });
      return { ok: false, error: message };
    }
    deps.record({ ...base, action: String(action).slice(0, 40), outcome: 'refused', reason: e.message });
    return { ok: false, error: e.message };
  }
}

/**
 * Opens the docket-act socket of one run. target: the pinned target. readOnly: the run may only read.
 * again: { id, secret } of a run an earlier server opened the socket for, opened again at the same place with the same
 * key so the run, still going, reaches it (the server keeps them while the run runs: liveruns.js).
 * Resolves to { socket, env (for the run: where to connect and its key), target, queued (items it queued),
 * wrote (the comments, line comments and replies it sent or queued: [{ action, status: 'sent' | 'queued', url | id }]),
 * again ({ id, secret }), close() }.
 */
function openRun({ target, readOnly = false, key = null, log = '', again = null, ...deps }) {
  if (again && !(/^[0-9a-f]{16}$/.test(again.id) && /^[0-9a-f]{48}$/.test(again.secret))) return Promise.reject(new Error('not a docket-act socket of a run'));
  const id = again?.id || crypto.randomBytes(8).toString('hex');
  const secret = again?.secret || crypto.randomBytes(24).toString('hex');
  const socket = socketPath(id);
  const run = { id, target: { ...target }, readOnly, key, log, sent: 0, queued: [], wrote: [], headSha: null };
  const pipe = socket.startsWith(PIPE_PREFIX);
  if (!pipe) {
    fs.mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(socket), 0o700);
    fs.rmSync(socket, { force: true });
  }
  const answer = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size <= MAX_REQUEST) chunks.push(d);
    });
    req.on('end', async () => {
      if (size > MAX_REQUEST) return answer(res, 413, { ok: false, error: 'request too large' });
      const given = Buffer.from(String(req.headers['x-docket-act-key'] || ''));
      if (req.method !== 'POST' || req.url !== '/act' || given.length !== secret.length || !crypto.timingSafeEqual(given, Buffer.from(secret))) {
        return answer(res, 403, { ok: false, error: 'not this run' });
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return answer(res, 400, { ok: false, error: 'not JSON' });
      }
      answer(res, 200, await handle(run, body, deps));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, () => {
      if (!pipe) fs.chmodSync(socket, 0o600);
      resolve({
        socket,
        env: { DOCKET_ACT_SOCKET: socket, DOCKET_ACT_KEY: secret },
        queued: run.queued,
        wrote: run.wrote,
        target: run.target,
        again: { id, secret },
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections?.();
          if (!pipe) fs.rmSync(socket, { force: true });
        }),
      });
    });
  });
}

// The requirements flow's merge, done by the server once the flow's checks and gate passed (flow.js): the same rule
// as a run's docket-act merge, on exactly the head sha that was checked. deps: { hosting, mergeOpen(target), record }.
// Resolves to { ok, url } or { ok: false, error }
async function mergeChecked(target, sha, deps) {
  const t = { ...target, headSha: sha };
  const base = { run: 'flow', repo: t.repo, number: t.number, action: 'merge', mine: t.mine };
  const verdict = decide('merge', { mine: t.mine, flow: Boolean(t.flow), mergeOpen: Boolean(await deps.mergeOpen(t)) });
  if (verdict.do !== 'send') {
    deps.record({ ...base, outcome: 'refused', reason: verdict.reason });
    return { ok: false, error: verdict.reason };
  }
  try {
    const url = await deps.hosting.merge(t, { sha });
    deps.record({ ...base, outcome: 'sent', url });
    return { ok: true, url };
  } catch (e) {
    const error = String(e.message || e).trim().split('\n').pop().slice(0, 500);
    deps.record({ ...base, outcome: 'failed', reason: error });
    return { ok: false, error };
  }
}

// The requirements flow's issues (flow.js): its tickets opened as issues of its repository, the report commented on
// them, and closing them. Written by the server for the flow, never by a run, and only within the flow's own:
// its repository (target.flowRepo) only, and comments and closing only on issues this flow opened (target.issues).
// A hosting without issues (git only) has none. target: { repo, flow: the requirement's id, flowRepo, issues: [numbers] }
const ISSUE_ACTIONS = ['issue-open', 'issue-comment', 'issue-close'];
function decideIssue(action, target, can) {
  if (!ISSUE_ACTIONS.includes(action)) return { do: 'refuse', reason: `unknown action: ${action}` };
  if (!can) return { do: 'refuse', reason: "this workspace's Git hosting has no issues" };
  if (!target?.flow || !target.flowRepo) return { do: 'refuse', reason: 'only the requirements flow writes issues' };
  if (String(target.repo).toLowerCase() !== String(target.flowRepo).toLowerCase()) return { do: 'refuse', reason: `the flow may only write issues in ${target.flowRepo}` };
  if (action !== 'issue-open' && !(target.issues || []).includes(target.number)) return { do: 'refuse', reason: `issue #${target.number} was not opened by this flow` };
  return { do: 'send' };
}

// Does one issue action for the flow under decideIssue. input: { title, body } (open), { body } (comment).
// deps: { hosting, record }. Resolves to { ok, number, url } or { ok: false, error }
async function issueChecked(action, target, input, deps) {
  const base = { run: 'flow', repo: target.repo, number: target.number ?? null, action, mine: true };
  const verdict = decideIssue(action, target, deps.hosting.can.has('issues'));
  if (verdict.do !== 'send') {
    deps.record({ ...base, outcome: 'refused', reason: verdict.reason });
    return { ok: false, error: verdict.reason };
  }
  const body = String(input?.body || '').slice(0, MAX_BODY);
  try {
    let made = { number: target.number, url: null };
    if (action === 'issue-open') made = await deps.hosting.openIssue(target.repo, { title: String(input?.title || '').slice(0, 256) || 'Ticket', body });
    if (action === 'issue-comment') made.url = await deps.hosting.commentIssue(target.repo, target.number, body);
    if (action === 'issue-close') await deps.hosting.closeIssue(target.repo, target.number);
    deps.record({ ...base, number: made.number, outcome: 'sent', url: made.url || undefined });
    return { ok: true, number: made.number, url: made.url || null };
  } catch (e) {
    const error = String(e.message || e).trim().split('\n').pop().slice(0, 500);
    deps.record({ ...base, outcome: 'failed', reason: error });
    return { ok: false, error };
  }
}

// The docket-act command for runs: a small script in a folder only the server writes, put first on the run's PATH.
// It runs act-cli.js with this server's node, so the run needs nothing of its own
function writeShim(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const file = path.join(dir, 'docket-act');
  const body = `#!/bin/sh\nexec ${q(process.execPath)} ${q(path.join(__dirname, 'act-cli.js'))} "$@"\n`;
  let current = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* not written yet */ }
  if (current !== body) fs.writeFileSync(file, body, { mode: 0o755 });
  // Windows (no sandbox, runmode.js): Git Bash runs the one above; cmd and PowerShell need a .cmd
  if (process.platform === 'win32') {
    const cmd = `@"${process.execPath}" "${path.join(__dirname, 'act-cli.js')}" %*
`;
    const cmdFile = `${file}.cmd`;
    let now = null;
    try { now = fs.readFileSync(cmdFile, 'utf8'); } catch { /* not written yet */ }
    if (now !== cmd) fs.writeFileSync(cmdFile, cmd);
  }
  return dir;
}

module.exports = { commitsOf, SOCKET_DIR, PIPE_PREFIX, socketPath, READS, WRITES, WORDS, ACTIONS, ISSUE_ACTIONS, MAX_BODY, decide, decideIssue, issueChecked, mergeChecked, offTarget, preparePush, sendPush, sendItem, holdRef, handle, openRun, writeShim };
