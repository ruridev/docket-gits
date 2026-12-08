'use strict';

// OpenCode (opencode-ai, checked with 1.19.6): the other way, with Hermes (hermes.js), a workspace runs its AI work on a
// local model. It calls the model server on this PC, which docket-gits only reads the model list of. A pull request is
// text and code someone else wrote, so every OpenCode run is fenced as a whole with jail.js, and where there is no OS
// sandbox (Windows outside Docker) OpenCode is not run at all, unless the workspace is in easy mode (runmode.js:
// fence false), where it runs the same, only without the sandbox, and so without the hiding of the repository's setup:
//   - a fresh HOME per run (no keys, no settings, no sessions of the user's), removed afterwards, with OpenCode's own
//     database in it (OPENCODE_DB): nothing is shared with the user's OpenCode. The run's record is its events
//     (--format json), written as they come, by the server, to one jsonl file per run in the records folder (by default
//     <XDG_DATA_HOME or ~/.local/share>/opencode/runs/docket-gits), which the run can't read;
//   - docket-gits' own skills (skills.js) are copied into that home, read-only, as docket-gits-<name>: OpenCode can't
//     read the Claude Code plugin they come in. A skill of the user's the run calls (/<skill> ...) is found in the
//     user's Claude Code skills folders and only it is copied too. The skill goes in with --command, which puts its
//     text in the request (no skill tool needed);
//   - the repository's own OpenCode setup is not used: project config, external plugins, Claude Code's and other
//     tools' skill folders are off (OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_PURE, ...), and since 1.19.6 still
//     imports a repository's plugins with those set (its newer config loader reads .opencode/ and opencode.json
//     anyway), those files are hidden from the run (repoConfig): it can't read them, so no code of theirs starts;
//   - no update checks, model list downloads, LSP downloads, sharing or title calls (--title: one model call at a time);
//   - the network is the model server's port and the run's docket-act socket (act.js), its only way to the Git hosting;
//   - the user's own OpenCode folders, credentials, docket-gits data and other workspaces can't be read; only the run's
//     home is writable, plus the worktree (and what a commit needs in the clone) for runs that change code or test.
// OpenCode can't hold its answer to a schema either: the schema is asked for in the prompt and the last JSON object taken.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jail = require('./jail');
const { copyForHermes } = require('./skills');
const { deniedPaths, denyPath, commitWrites, commitDenies, agentEnv } = require('./workspace');
const { KINDS: TURNS, localBase, portOf, jsonIn, openRecord, skillOf, copySkill, oneAtATime } = require('./hermes');

// What a kind of run may do: compose writes text only; read may run commands but not edit files (the sandbox keeps
// the worktree read-only unless it runs tests); apply may change the worktree. The web stays off: the sandbox has no
// network but the model server anyway. --auto: OpenCode would otherwise stop at a question nobody answers
const NO_WEB = { webfetch: 'deny', websearch: 'deny', question: 'deny' };
const KINDS = {
  compose: { turns: TURNS.compose.turns, permission: { '*': 'deny' } },
  read: { turns: TURNS.read.turns, permission: { '*': 'allow', edit: 'deny', ...NO_WEB }, auto: true },
  apply: { turns: TURNS.apply.turns, permission: { '*': 'allow', ...NO_WEB }, auto: true },
};
// The repository's own OpenCode setup, hidden from runs
const PROJECT_FILES = ['.opencode', 'opencode.json', 'opencode.jsonc'];
// A request longer than this goes in a file: one argument can't be longer than 128 KB on Linux
const ARG_MAX = 64 * 1024;
const expandHome = (p, home = os.homedir()) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

// Where OpenCode keeps its data (sessions, auth.json): XDG_DATA_HOME/opencode, else ~/.local/share/opencode, on every OS
const dataDir = (env = process.env, home = os.homedir()) => path.join(env.XDG_DATA_HOME?.trim() ? path.resolve(env.XDG_DATA_HOME.trim()) : path.join(home, '.local', 'share'), 'opencode');

// Where the records of OpenCode runs go: the folder set in the settings (opencodeRuns), else runs/docket-gits in
// OpenCode's data folder
function recordsDir(opencode = {}, env = process.env, home = os.homedir()) {
  const set = denyPath(opencode.runs);
  return set ? expandHome(set, home) : path.join(dataDir(env, home), 'runs', 'docket-gits');
}

// Where a user's own OpenCode keeps its settings, keys, sessions and plugins: never readable by a run
function userOpenCode(env = process.env, home = os.homedir()) {
  const xdg = (name, fallback) => (env[name]?.trim() ? path.join(path.resolve(env[name].trim()), 'opencode') : null) || path.join(home, fallback, 'opencode');
  return [...new Set(['~/.config/opencode', '~/.local/share/opencode', '~/.cache/opencode', '~/.local/state/opencode', '~/.opencode',
    xdg('XDG_CONFIG_HOME', '.config'), dataDir(env, home), xdg('XDG_CACHE_HOME', '.cache'), xdg('XDG_STATE_HOME', path.join('.local', 'state')),
    ...(env.OPENCODE_CONFIG_DIR?.trim() ? [path.resolve(env.OPENCODE_CONFIG_DIR.trim())] : []),
    ...(env.OPENCODE_CONFIG?.trim() ? [path.resolve(env.OPENCODE_CONFIG.trim())] : [])])];
}

// The repository's OpenCode files OpenCode would read in a run started in cwd: .opencode, opencode.json and
// opencode.jsonc in cwd and each folder above it, up to the top of its git worktree (where OpenCode stops looking)
function repoConfig(cwd) {
  const found = [];
  let dir = path.resolve(cwd);
  for (let i = 0; i < 64; i++) {
    for (const f of PROJECT_FILES) if (fs.existsSync(path.join(dir, f))) found.push(path.join(dir, f));
    if (fs.existsSync(path.join(dir, '.git'))) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found;
}

// The answer of a run from its --format json events: the text written after its last tool call (what it ends with),
// else all its text. error: the last error event's message, if any
function eventsResult(stdout) {
  const events = String(stdout || '').split('\n').flatMap((line) => {
    try {
      const ev = JSON.parse(line);
      return ev && typeof ev === 'object' ? [ev] : [];
    } catch {
      return [];
    }
  });
  const texts = (list) => list.filter((ev) => ev.type === 'text' && typeof ev.part?.text === 'string').map((ev) => ev.part.text);
  const lastTool = events.findLastIndex((ev) => ev.type === 'tool_use');
  const text = (texts(events.slice(lastTool + 1)).join('\n\n') || texts(events).join('\n\n')).trim();
  const err = events.findLast((ev) => ev.type === 'error')?.error;
  return { text, error: err ? String(err.data?.message || err.message || err.name || 'error') : null };
}

// The skill a prompt starts with (/name ...), found in the first of the user's skills folders that has it, or null
function userSkill(prompt, skillsDirs = []) {
  for (const dir of skillsDirs) {
    const found = skillOf(prompt, dir);
    if (found) return found;
  }
  return null;
}

// OpenCode's settings for a run, given as OPENCODE_CONFIG_CONTENT (nothing is read from a file): the model server as
// its only provider, the kind's turns and permissions, and nothing that downloads, shares or formats
function runConfig({ base, model, spec }) {
  const ref = `docket/${model}`;
  return {
    autoupdate: false, share: 'disabled', lsp: false, formatter: false,
    enabled_providers: ['docket'], model: ref, small_model: ref,
    provider: { docket: { npm: '@ai-sdk/openai-compatible', name: 'Model server', options: { baseURL: `${base}/v1` }, models: { [model]: { tool_call: true } } } },
    agent: { build: { steps: spec.turns } },
    permission: spec.permission,
  };
}

/**
 * One OpenCode run. opencode: the workspace's settings { bin, baseUrl, model, runs }. kind: compose / read / apply.
 * ws: the run's worktree ({ cwd, gitDir, adminDir }, or { cwd } for a folder without code); tests: a read run that may
 * run the tests (and so write its worktree). schema: asked for in the prompt, and its JSON taken from the answer.
 * skillsDirs: the user's Claude Code skills folders, where a skill the prompt calls is found. logBase: <base>.out / .err
 * get the output. meta: what the run is (kind, repository, pull request, ...), the first line of its record.
 * fence: false runs it without the sandbox (easy mode, runmode.js). onSpawn(pid): the run started. Resolves to { ok, result, structured, error } (never rejects).
 */
function runOpenCode(opts) {
  return oneAtATime(() => runOnce(opts));
}

function runOnce({ opencode = {}, kind = 'read', prompt, ws, tests = false, schema = null, skillsDirs = [], dataDir: appData, logBase, meta = {}, act = null, onSpawn = () => {}, timeoutMs = 30 * 60 * 1000, fence = true }) {
  if (fence && !jail.available()) return Promise.resolve({ ok: false, error: 'OpenCode runs only inside an OS sandbox (sandbox-exec on macOS, bubblewrap on Linux). There is none here, so it was not run. On Windows, run docket-gits in Docker.' });
  const base = localBase(opencode.baseUrl);
  if (!base) return Promise.resolve({ ok: false, error: 'Set the model server of OpenCode (an address on this PC) in Settings → This workspace.' });
  if (!opencode.model) return Promise.resolve({ ok: false, error: 'Choose the model OpenCode uses in Settings → This workspace.' });
  const spec = KINDS[kind] || KINDS.read;
  const run = path.join(os.tmpdir(), `docket-gits-opencode-${crypto.randomBytes(6).toString('hex')}`);
  const home = path.join(run, 'home');
  const dirs = { home, config: path.join(home, '.config'), data: path.join(home, '.local', 'share'), cache: path.join(home, '.cache'), state: path.join(home, '.local', 'state'), tmp: path.join(run, 'tmp'), work: path.join(run, 'work') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // OpenCode's own skills folder in the run's home: the one place it still reads skills from with the switches below
  const skillsHome = path.join(dirs.config, 'opencode', 'skills');
  const own = copyForHermes(skillsHome);
  const called = /^\/([\w.:-]+)/.exec(String(prompt))?.[1];
  const skill = own.includes(called) ? { name: called } : userSkill(prompt, skillsDirs);
  if (skill?.dir) copySkill(skill.dir, path.join(skillsHome, skill.name));
  // What OpenCode is asked, as sent (also the record's prompt); the skill's name goes to --command, the rest is its request
  const sent = `${prompt}${schema ? `\n\nAnswer with one JSON object and nothing else, as the last thing you write. It must follow this JSON schema:\n${JSON.stringify(schema)}` : ''}\n`;
  let request = skill ? sent.replace(/^\/[\w.:-]+[ \t]*\n?/, '') : sent;
  const files = [];
  if (Buffer.byteLength(request) > ARG_MAX) {
    const query = path.join(run, 'request.md');
    fs.writeFileSync(query, request, { mode: 0o600 });
    files.push('--file', query);
    request = 'The request is in the attached file request.md.';
  }
  const args = ['run', '--format', 'json', '--title', `docket-gits ${kind}`, ...(skill ? ['--command', skill.name] : []), ...(spec.auto ? ['--auto'] : []), ...files, '--', request];
  const bin = String(opencode.bin || 'opencode');
  const [cmd0, args0] = bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args];
  const cwd = ws?.cwd || dirs.work;
  const writesWorktree = Boolean(ws?.gitDir) && (kind === 'apply' || tests);
  const [cmd, cmdArgs] = !fence ? [cmd0, args0] : jail.wrap(cmd0, args0, {
    denyRead: [...deniedPaths(appData), ...userOpenCode(), recordsDir(opencode), ...repoConfig(cwd)],
    allowWrite: [dirs.home, dirs.tmp, dirs.work, ...(writesWorktree ? [ws.cwd, ...commitWrites(ws)] : [])],
    denyWrite: [skillsHome, ...(writesWorktree ? commitDenies(ws) : [])],
    ports: [portOf(base)],
    sockets: act ? [act.socket] : [],
  });
  // Commits use the run's name and email and no hooks, as for Claude runs (agentEnv)
  const gitEnv = Object.fromEntries(Object.entries(agentEnv(process.env)).filter(([k]) => /^GIT_/.test(k)));
  // act: the run's docket-act (its socket, key and the folder of its command, first on PATH)
  const env = {
    ...(act && act.env), PATH: [act?.bin, process.env.PATH].filter(Boolean).join(path.delimiter), HOME: dirs.home, TMPDIR: dirs.tmp, LANG: 'C.UTF-8',
    XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache, XDG_STATE_HOME: dirs.state,
    OPENCODE_DB: path.join(dirs.data, 'opencode', 'opencode.db'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(runConfig({ base, model: String(opencode.model), spec })),
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_PURE: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    ...gitEnv,
  };
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let done = false;
    const outFile = logBase && fs.openSync(`${logBase}.out`, 'w', 0o600);
    const errFile = logBase && fs.openSync(`${logBase}.err`, 'w', 0o600);
    // A record that can't be written doesn't stop the run; the log says so
    let record = null;
    try {
      record = openRecord(recordsDir(opencode), { agent: 'opencode', skills: skill ? [skill.name] : [], model: String(opencode.model), prompt: sent, meta: { kind, ...meta } });
    } catch (e) {
      if (errFile) fs.writeSync(errFile, `docket-gits: the run record could not be written (${e.code || e.message})\n`);
    }
    const toRecord = (c) => {
      try {
        record?.write(c);
      } catch {
        record = null;
      }
    };
    const finish = (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const f of [outFile, errFile]) if (f) fs.closeSync(f);
      try { record?.close(); } catch { /* already gone */ }
      fs.rmSync(run, { recursive: true, force: true });
      resolve(res);
    };
    let child;
    try {
      child = spawn(cmd, cmdArgs, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
    } catch (e) {
      return finish({ ok: false, error: `OpenCode could not start: ${e.message}` });
    }
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      finish({ ok: false, error: `OpenCode gave no answer in ${Math.round(timeoutMs / 60000)} minutes` });
    }, timeoutMs);
    if (child.pid) onSpawn(child.pid);
    child.stdout.on('data', (c) => { out.push(c); if (outFile) fs.writeSync(outFile, c); toRecord(c); });
    child.stderr.on('data', (c) => { err.push(c); if (errFile) fs.writeSync(errFile, c); });
    child.on('error', (e) => finish({ ok: false, error: e.code === 'ENOENT' ? `OpenCode was not found (${bin})` : e.message }));
    child.on('close', (code) => {
      const { text, error } = eventsResult(Buffer.concat(out).toString('utf8'));
      // OpenCode can end with 0 after an error event (a model server that can't be reached)
      if (code !== 0 || (error && !text)) return finish({ ok: false, result: text, error: (error || Buffer.concat(err).toString('utf8') || text || `exit ${code}`).trim().split('\n').slice(-5).join('\n') });
      finish({ ok: true, result: text, structured: schema ? jsonIn(text, Object.keys(schema.properties || {})) : null, error: null });
    });
  });
}

module.exports = { KINDS, dataDir, recordsDir, userOpenCode, repoConfig, eventsResult, runConfig, runOpenCode };
