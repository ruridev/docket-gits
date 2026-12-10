'use strict';

// Hermes Agent: the other AI a workspace can choose instead of Claude Code, and the only way docket-gits uses a
// local model. Hermes calls the model server on this PC; docket-gits only reads which models that server has loaded
// (/v1/models) and never loads or unloads one. A pull request is text someone else wrote, so every Hermes run is
// fenced as a whole with jail.js; where there is no OS sandbox (Windows) it runs the same, only without
// the sandbox (runmode.js: fence false):
//   - a fresh HOME and Hermes home per run (0700, no .env: no keys, and no gateway left from another run; Hermes'
//     gateway starts inside the sandbox and ends with it), removed afterwards. So the run's record is kept apart:
//     its events (--format stream-json) are written as they come, by the server, to one jsonl file per run in the
//     records folder (by default <the user's Hermes home>/runs/docket-gits), which the run can't read;
//   - docket-gits' own skills (skills.js) are copied into that home, read-only, as docket-gits-<name>: Hermes can't
//     read the Claude Code plugin they come in. A skill of the user's the run calls (/<skill> ...) is found in the
//     user's Hermes skills folder (<Hermes home>/skills) and only it is copied too; -s is refused one-shot. Nothing
//     else of the user's Hermes home is read;
//   - the network is the model server's port and the run's docket-act socket (act.js), its only way to the Git hosting,
//     plus what the settings give every run (network): the package registries (through an allow-list proxy of the
//     run's own, hostproxy.js), the local ports and the browser for Playwright;
//   - the user's own Hermes folder, credentials, docket-gits data and other workspaces can't be read; only the run's
//     home is writable, plus the worktree (and what a commit needs in the clone) for runs that change code or test;
//   - --ignore-user-config and --ignore-rules: the user's config, AGENTS.md, memory and skills stay out.
// Hermes can't hold its answer to a schema: the schema is asked for in the prompt and the last JSON object is taken.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jail = require('./jail');
const { copyForHermes } = require('./skills');
const { follow, takeUp, readText } = require('./runfollow');
const { startRun } = require('./detach');
const { killTree } = require('./liveruns');
const { startHostProxy } = require('./hostproxy');
const { deniedPaths, denyPath, commitWrites, commitDenies, agentEnv, windowsEnv } = require('./workspace');

const EFFORTS = ['', 'none', 'low', 'medium', 'high'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// What a kind of run may use: tools, turns, and whether it may change the worktree whatever it is asked
const KINDS = {
  compose: { tools: 'skills', turns: 4 },
  read: { tools: 'file,terminal,skills', turns: 40 },
  apply: { tools: 'file,terminal,skills', turns: 60, yolo: true },
};
// A path from the settings (absolute or under ~, see denyPath) as an absolute path
const expandHome = (p, home = os.homedir()) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

// The user's own Hermes home: the one set in the settings (hermesHome), else Hermes' own rule: HERMES_HOME, else on
// Windows %LOCALAPPDATA%\hermes (~/AppData/Local/hermes when LOCALAPPDATA is empty), elsewhere ~/.hermes.
// Like Hermes, whether the folder exists doesn't matter
function hermesHome(setting = '', env = process.env, home = os.homedir(), platform = process.platform) {
  const set = denyPath(setting);
  if (set) return expandHome(set, home);
  if (env.HERMES_HOME?.trim()) return path.resolve(env.HERMES_HOME.trim());
  if (platform !== 'win32') return path.join(home, '.hermes');
  return path.join(env.LOCALAPPDATA?.trim() || path.join(home, 'AppData', 'Local'), 'hermes');
}

// Where the records of Hermes runs go: the folder set in the settings (hermesRuns), else runs/docket-gits in the
// user's Hermes home (setting: hermesHome)
function recordsDir(hermes = {}, env = process.env, home = os.homedir()) {
  const set = denyPath(hermes.runs);
  return set ? expandHome(set, home) : path.join(hermesHome(hermes.home, env, home), 'runs', 'docket-gits');
}

// Opens a new record of a run (a jsonl file in dir) and writes its first line, what was run, in the shape every docket
// app writes, so a reader needs to know no app: { type: 'docket-run', v: 1, app, agent, skills, model, prompt (as
// sent), startedAt, meta (this app's own: kind, repository, pull request, log) }. The rest are the agent's events
// (Hermes', or OpenCode's: opencode.js) as they come. Returns { file, write(chunk), close() }
function openRecord(dir, { agent = 'hermes', skills = [], model = '', prompt = '', meta = {} } = {}, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.jsonl`);
  const fd = fs.openSync(file, 'a', 0o600);
  const head = { type: 'docket-run', v: 1, app: 'docket-gits', agent, skills, model, prompt, startedAt: now.toISOString(), meta };
  fs.writeSync(fd, `${JSON.stringify(head)}\n`);
  return { file, write: (chunk) => fs.writeSync(fd, chunk), close: () => fs.closeSync(fd) };
}

// The answer of a run from its stream-json events: the text of its result event, else the text deltas joined.
// error: what the result event reports, if anything
function streamResult(stdout) {
  const events = String(stdout || '').split('\n').flatMap((line) => {
    try {
      const ev = JSON.parse(line);
      return ev && typeof ev === 'object' ? [ev] : [];
    } catch {
      return [];
    }
  });
  const result = events.findLast((ev) => ev.type === 'result');
  const text = typeof result?.text === 'string' && result.text ? result.text : events.filter((ev) => ev.type === 'text' && typeof ev.text === 'string').map((ev) => ev.text).join('');
  return { text, error: result?.error ? String(result.error) : null, exitCode: Number.isInteger(result?.exit_code) ? result.exit_code : null };
}

// A run's result from its stream-json output. code: its exit code; null for a run taken up after a restart, whose code
// no one saw: then the one its result event reports, and without a result event it did not finish
function outcome(stdout, stderr, code, schema) {
  const { text, error, exitCode } = streamResult(stdout);
  const ended = code ?? exitCode ?? (stdout.includes('"type":"result"') ? 0 : null);
  if (ended === null) return { ok: false, result: text, error: 'The run ended before it finished its answer.' };
  if (ended !== 0) return { ok: false, result: text, error: (error || stderr || text || `exit ${ended}`).trim().split('\n').slice(-5).join('\n') };
  return { ok: true, result: text, structured: schema ? jsonIn(text, Object.keys(schema.properties || {})) : null, error: null };
}

// Takes up a run an earlier server started (runfollow.js takeUp), answering as runHermes would
async function attachHermes(run, { schema = null, kill, wait } = {}) {
  const res = await takeUp(run, { kill, wait, outcome: (stdout, stderr, code) => outcome(stdout, stderr, code, schema) });
  return res.late ? { ok: false, error: 'Hermes gave no answer in time (taken up after docket-gits restarted)' } : res;
}

// Where a user's own Hermes keeps its settings, keys and skills: never readable by a run (setting: hermesHome)
// (every place Hermes could use, whatever this OS)
const userHermes = (env = process.env, setting = '') => [...new Set(['~/.hermes', '~/AppData/Local/hermes', ...(env.HERMES_HOME ? [path.resolve(env.HERMES_HOME)] : []), ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'hermes')] : []), hermesHome(setting, env)])];

// The model server's base address without a trailing /v1, or null when it is not on this PC
function localBase(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK.has(u.hostname) || u.username || u.password || u.search || u.hash) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}
const portOf = (base) => { const u = new URL(base); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); };

// The models the server lists: [{ id, loaded }]. Asked as localhost: some servers (llama-server) refuse other Host headers
function listModels(baseUrl, timeoutMs = 15000) {
  const base = localBase(baseUrl);
  if (!base) return Promise.reject(new Error('The model server must be on this PC (127.0.0.1, localhost or [::1])'));
  const url = new URL(`${base}/v1/models`);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { agent: false, timeout: timeoutMs, headers: { host: `localhost:${portOf(base)}` } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`The model server answered HTTP ${res.statusCode}`));
        try {
          const data = JSON.parse(Buffer.concat(parts).toString('utf8')).data;
          // A server without load states serves what it lists
          resolve((Array.isArray(data) ? data : []).map((m) => ({ id: String(m.id), loaded: !m.status?.value || m.status.value === 'loaded' })));
        } catch {
          reject(new Error('The model list is not JSON'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('The model list took too long')));
    req.on('error', (e) => reject(new Error(`The model server can't be reached: ${e.code || e.message}`)));
  });
}

// The JSON objects in a text, outermost only, in order (matching braces outside strings)
function objectsIn(t) {
  const out = [];
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    let depth = 0;
    let inString = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (inString) {
        if (c === '\\') j++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try {
          const v = JSON.parse(t.slice(i, j + 1));
          if (v && typeof v === 'object' && !Array.isArray(v)) { out.push(v); i = j; }
        } catch { /* not JSON: try the next brace */ }
        break;
      }
    }
  }
  return out;
}

// The answer's JSON object: the whole text, or the last object in it that has one of keys (else the last one)
function jsonIn(text, keys = []) {
  const t = String(text || '');
  try {
    const v = JSON.parse(t.trim());
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* look inside */ }
  const all = objectsIn(t);
  const fits = keys.length ? all.filter((o) => keys.some((k) => k in o)) : all;
  return fits.at(-1) || all.at(-1) || null;
}

// Hermes keeps skills in folders by category (skills/<category>/<name>/SKILL.md) or directly (skills/<name>/SKILL.md).
// Like Hermes, folders starting with . (.archive, .hub, ...) and a skill's own support folders hold no skills.
// Links are not followed. Calls fn(name, dir) for each skill until it returns true
const SUPPORT = new Set(['references', 'templates', 'assets', 'scripts']);
function eachSkill(dir, fn, depth = 4) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || SUPPORT.has(e.name)) continue;
    const sub = path.join(dir, e.name);
    if (fs.existsSync(path.join(sub, 'SKILL.md'))) {
      if (fn(e.name, sub)) return true;
    } else if (depth > 1 && eachSkill(sub, fn, depth - 1)) return true;
  }
  return false;
}

// The names of the skills in a Hermes skills folder, sorted
function listSkills(skillsDir) {
  const names = new Set();
  eachSkill(skillsDir, (name) => { names.add(name); });
  return [...names].sort();
}

// The skill a prompt starts with (/name ...), found in the Hermes skills folder skillsDir, or null
function skillOf(prompt, skillsDir) {
  const name = /^\/([\w.:-]+)/.exec(String(prompt))?.[1];
  if (!name || !skillsDir) return null;
  let found = null;
  eachSkill(skillsDir, (n, dir) => n === name && (found = { name, dir }));
  return found;
}

// Copies a skill folder without its links (a link could point anywhere), at most 2 MB
function copySkill(from, to) {
  let size = 0;
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      const st = fs.lstatSync(src);
      if (st.isSymbolicLink()) return false;
      size += st.isFile() ? st.size : 0;
      return size <= 2 * 1024 * 1024;
    },
  });
}

/**
 * One Hermes run. hermes: the workspace's settings { bin, baseUrl, model, effort }. kind: compose / read / apply.
 * ws: the run's worktree ({ cwd, gitDir, adminDir }, or { cwd } for a folder without code); tests: a read run that may
 * run the tests (and so write its worktree). schema: asked for in the prompt, and its JSON taken from the answer.
 * skillsDir: the user's Hermes skills folder, where a skill the prompt calls is found. logBase: <base>.out / .err get the output.
 * meta: what the run is (kind, repository, pull request, ...), the first line of its record.
 * fence: false runs it without the sandbox (no sandbox here, runmode.js). onSpawn(pid): the run started. Resolves to { ok, result, structured, error } (never rejects).
 * network: what the settings let runs reach, as for Claude runs: { localhost (local ports), domains (package registries,
 * on 443), browser (the Playwright gateway's ws endpoint, browser.js) }.
 * How many Hermes and OpenCode runs go at once on the PC, and when, is the server's (localgate.js).
 */
function runHermes({ hermes = {}, kind = 'read', prompt, ws, tests = false, schema = null, skillsDir = null, dataDir, logBase, meta = {}, act = null, onSpawn = () => {}, timeoutMs = 30 * 60 * 1000, fence = true, network = {} }) {
  const base = localBase(hermes.baseUrl);
  if (!base) return Promise.resolve({ ok: false, error: 'Set the model server of Hermes (an address on this PC) in Settings → This workspace.' });
  if (!hermes.model) return Promise.resolve({ ok: false, error: 'Choose the model Hermes uses in Settings → This workspace.' });
  const spec = KINDS[kind] || KINDS.read;
  // In the system's temp folder: Hermes needs its home to be 0700
  const run = path.join(os.tmpdir(), `docket-gits-hermes-${crypto.randomBytes(6).toString('hex')}`);
  const dirs = { home: path.join(run, 'home'), hermes: path.join(run, 'hermes'), tmp: path.join(run, 'tmp'), work: path.join(run, 'work'), skills: path.join(run, 'hermes', 'skills', 'docket') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // Hermes refuses a home that other users can write
  for (const d of [run, ...Object.values(dirs), path.join(run, 'hermes', 'skills')]) fs.chmodSync(d, 0o700);
  const own = copyForHermes(path.join(run, 'hermes', 'skills', 'docket-gits'));
  const called = /^\/([\w.:-]+)/.exec(String(prompt))?.[1];
  const skill = own.includes(called) ? { name: called } : skillOf(prompt, skillsDir);
  if (skill?.dir) copySkill(skill.dir, path.join(dirs.skills, skill.name));
  const query = path.join(run, 'query.md');
  // What Hermes is asked, as sent (also the record's prompt)
  const sent = `${prompt}${schema ? `\n\nAnswer with one JSON object and nothing else, as the last thing you write. It must follow this JSON schema:\n${JSON.stringify(schema)}` : ''}\n`;
  fs.writeFileSync(query, sent, { mode: 0o600 });
  const args = ['chat', '--query-file', query, '--quiet', '--format', 'stream-json', '--source', 'tool', '--ignore-user-config', '--ignore-rules',
    '--provider', 'custom', '--base-url', `${base}/v1`, '-m', String(hermes.model), '-t', spec.tools, '--max-turns', String(spec.turns),
    ...(hermes.effort && EFFORTS.includes(hermes.effort) ? ['--reasoning', hermes.effort] : []),
    ...(spec.yolo ? ['--yolo'] : [])];
  const bin = String(hermes.bin || 'hermes');
  const [cmd0, args0] = bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args];
  const writesWorktree = Boolean(ws?.gitDir) && (kind === 'apply' || tests);
  const fenced = (proxy) => jail.wrap(cmd0, args0, {
    denyRead: [...deniedPaths(dataDir), ...userHermes(process.env, hermes.home), recordsDir(hermes)],
    allowWrite: [dirs.home, dirs.hermes, dirs.tmp, dirs.work, ...(writesWorktree ? [ws.cwd, ...commitWrites(ws)] : [])],
    denyWrite: [path.join(dirs.hermes, 'skills'), ...(writesWorktree ? commitDenies(ws) : [])],
    ports: jail.mergePorts([portOf(base)], proxy ? [proxy.port] : [], network.localhost ? jail.localPorts() : [], network.browser ? [portOf(network.browser)] : []),
    sockets: act ? [act.socket] : [],
  });
  // Commits use the run's name and email and no hooks, as for Claude runs (agentEnv)
  const gitEnv = Object.fromEntries(Object.entries(agentEnv(process.env)).filter(([k]) => /^GIT_/.test(k)));
  // act: the run's docket-act (its socket, key and the folder of its command, first on PATH)
  const env = { ...windowsEnv(), ...(process.platform === 'win32' && { TEMP: dirs.tmp, TMP: dirs.tmp }), ...(act && act.env), PATH: [act?.bin, process.env.PATH].filter(Boolean).join(path.delimiter), HOME: dirs.home, HERMES_HOME: dirs.hermes, TMPDIR: dirs.tmp, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1',
    ...(network.browser && { PW_TEST_CONNECT_WS_ENDPOINT: network.browser }), ...gitEnv };
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let done = false;
    const outFile = logBase && fs.openSync(`${logBase}.out`, 'w', 0o600);
    const errFile = logBase && fs.openSync(`${logBase}.err`, 'w', 0o600);
    const toFiles = Boolean(outFile && errFile);
    let tail = null;
    // A record that can't be written doesn't stop the run; the log says so
    let record = null;
    try {
      record = openRecord(recordsDir(hermes), { skills: skill ? [skill.name] : [], model: String(hermes.model), prompt: sent, meta: { kind, ...meta } });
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
    let proxy = null;
    let timer = null;
    const finish = async (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      tail?.stop();
      await proxy?.close().catch(() => {});
      for (const f of [outFile, errFile]) if (f) fs.closeSync(f);
      try { record?.close(); } catch { /* already gone */ }
      fs.rmSync(run, { recursive: true, force: true });
      resolve(res);
    };
    const launch = async () => {
      // The registries: only through the run's own allow-list proxy (unfenced, nothing is held back anyway)
      if (fence && network.domains?.length) {
        proxy = await startHostProxy(network.domains.map((h) => ({ host: h, port: 443 })), {
          log: (line) => { try { if (errFile) fs.writeSync(errFile, `docket-gits: ${line}\n`); } catch {} } });
        const url = `http://127.0.0.1:${proxy.port}`;
        Object.assign(env, { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1' });
      }
      const [cmd, cmdArgs] = fence ? fenced(proxy) : [cmd0, args0];
      // What a later server needs to take the run up: none through a proxy or browser of this one (they would be gone)
      const takeUp = { resumable: toFiles && !proxy && !network.browser, runDir: run, record: record?.file || null, deadline: Date.now() + timeoutMs };
      // With log files the run writes its output there itself and is started apart from the server (detach.js), so it
      // goes on if the server stops and a later one takes it up (runfollow.js)
      if (toFiles) {
        const { pid, ended } = await startRun(cmd, cmdArgs, { cwd: ws?.cwd || dirs.work, env, logBase });
        timer = setTimeout(() => {
          if (pid) killTree(pid);
          finish({ ok: false, error: `Hermes gave no answer in ${Math.round(timeoutMs / 60000)} minutes` });
        }, timeoutMs);
        if (pid) onSpawn(pid, takeUp);
        tail = follow(`${logBase}.out`, (c) => { out.push(c); toRecord(c); });
        ended.then((e) => {
          tail?.stop();
          if (e.code === null && e.error) return finish({ ok: false, error: e.error === 'ENOENT' ? `Hermes was not found (${bin})` : e.error });
          finish(outcome(Buffer.concat(out).toString('utf8'), readText(`${logBase}.err`), e.code, schema));
        });
        return;
      }
      let child;
      try {
        child = spawn(cmd, cmdArgs, { cwd: ws?.cwd || dirs.work, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
      } catch (e) {
        return finish({ ok: false, error: `Hermes could not start: ${e.message}` });
      }
      timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        finish({ ok: false, error: `Hermes gave no answer in ${Math.round(timeoutMs / 60000)} minutes` });
      }, timeoutMs);
      if (child.pid) onSpawn(child.pid, takeUp);
      child.stdout.on('data', (c) => { out.push(c); toRecord(c); });
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', (e) => finish({ ok: false, error: e.code === 'ENOENT' ? `Hermes was not found (${bin})` : e.message }));
      child.on('close', (code) => finish(outcome(Buffer.concat(out).toString('utf8'), Buffer.concat(err).toString('utf8'), code, schema)));
    };
    launch().catch((e) => finish({ ok: false, error: `Hermes could not start: ${e.message}` }));
  });
}

module.exports = { EFFORTS, KINDS, localBase, portOf, listModels, jsonIn, hermesHome, recordsDir, openRecord, streamResult, listSkills, skillOf, copySkill, userHermes, runHermes, attachHermes, outcome };
