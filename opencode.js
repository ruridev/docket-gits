'use strict';

// OpenCode: the agent a workspace can run its AI work with besides Claude Code. It is the user's own
// OpenCode, run as they set it up (opencode-user.js): their global config, providers, model and credentials, whatever
// the provider (a model server on this PC, OpenRouter, Anthropic, ...). docket-gits gives it the skills and the work
// folder only. A pull request is text and code someone else wrote, so every run is fenced as a whole with jail.js;
// where there is no OS sandbox (Windows) it runs the same, only without the sandbox (runmode.js: fence
// false; and so without the hiding of the repository's setup, the read-only credentials and the network allow-list):
//   - the user's OpenCode config folder and their credentials (auth.json) are read where OpenCode finds them, and
//     only read: the sandbox lets the run write nothing there (OpenCode gets a config folder in the run's home that
//     links to the user's entries, for what it writes beside them: linkConfig). The rest of the user's OpenCode (sessions, cache,
//     state) can't be read. The run has a fresh home of its own for what OpenCode writes (its session database,
//     OPENCODE_DB, and logs), removed afterwards. The record of the run is its events (--format json), written as they
//     come, by the server, to one jsonl file per run in the records folder (by default
//     <XDG_DATA_HOME or ~/.local/share>/opencode/runs/docket-gits), which the run can't read. No key is ever written to
//     docket-gits' data, logs or records;
//   - skills: the user's OpenCode skill folders (its config folder's, ~/.agents/skills, its skills.paths) and Claude
//     Code's, read-only, plus docket-gits' own (skills.js), copied for the run, read-only, as docket-gits-<name>
//     (OpenCode can't read the Claude Code plugin they come in). A skill the run calls goes in with --command;
//   - the repository's own OpenCode setup is not used: project config and the repository's Claude Code and other
//     tools' skill folders are off (OPENCODE_DISABLE_PROJECT_CONFIG, ...), and since OpenCode (1.19.6) still imports
//     a repository's plugins with those set, its .opencode/ and opencode.json are hidden from the run (repoConfig):
//     it can't read them, so no code of theirs starts. This is the sandbox's, not OpenCode's, so any version is covered;
//   - the user's MCP servers are off in runs (as in Claude runs); their plugins run, inside the sandbox; no update checks, model list downloads, LSP downloads, sharing or
//     title calls (--title: one model call at a time);
//   - the network is exactly the endpoints of the providers the run's model needs: loopback ports of a model server
//     on this PC as they are, any other host only through the run's allow-list proxy (hostproxy.js). A provider whose
//     hosts can't be told is refused (fenced runs only: without the sandbox nothing is pinned), unless the user added hosts in
//     the settings (opencodeHosts), which it then reaches. Plus the run's docket-act
//     socket (act.js), its only way to the Git hosting, and what the settings give every run (network): the package
//     registries (through the same proxy), the local ports and the browser for Playwright;
//   - docket-gits data and other workspaces can't be read; only the run's home is writable, plus the worktree (and
//     what a commit needs in the clone) for runs that change code or test.
// OpenCode can't hold its answer to a schema either: the schema is asked for in the prompt and the last JSON object taken.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jail = require('./jail');
const { copyForOpenCode, parseFrontMatter, declared } = require('./skills');
const { deniedPaths, denyPath, commitWrites, commitDenies, agentEnv, windowsEnv } = require('./workspace');
const user = require('./opencode-user');
const { startHostProxy } = require('./hostproxy');
const { follow, takeUp, readText } = require('./runfollow');
const { startRun } = require('./detach');
const { killTree } = require('./liveruns');

// What a kind of run may do: compose writes text only; read may run commands but not edit files (the sandbox keeps
// the worktree read-only unless it runs tests); apply may change the worktree. The web stays off: the sandbox has no
// network but the providers' hosts anyway. --auto: OpenCode would otherwise stop at a question nobody answers
const NO_WEB = { webfetch: 'deny', websearch: 'deny', question: 'deny' };
const KINDS = {
  compose: { turns: 4, permission: { '*': 'deny' } },
  read: { turns: 40, permission: { '*': 'allow', edit: 'deny', ...NO_WEB }, auto: true },
  apply: { turns: 60, permission: { '*': 'allow', ...NO_WEB }, auto: true },
};
// The repository's own OpenCode setup, hidden from runs
const PROJECT_FILES = ['.opencode', 'opencode.json', 'opencode.jsonc'];
// A request longer than this goes in a file: one argument can't be longer than 128 KB on Linux
const ARG_MAX = 64 * 1024;
const expandHome = (p, home = os.homedir()) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

// The model server's base address without a trailing /v1, or null when it is not on this PC
function localBase(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK.has(u.hostname) || u.username || u.password || u.search || u.hash) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}
const portOf = (base) => { const u = new URL(base); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); };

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

// Skills sit in folders by category (skills/<category>/<name>/SKILL.md) or directly (skills/<name>/SKILL.md).
// Folders starting with . (.archive, .hub, ...) and a skill's own support folders hold no skills.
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

// The skill a prompt starts with (/name ...), found in the skills folder skillsDir, or null
function skillOf(prompt, skillsDir) {
  const name = /^\/([\w.:-]+)/.exec(String(prompt))?.[1];
  if (!name || !skillsDir) return null;
  let found = null;
  eachSkill(skillsDir, (n, dir) => n === name && (found = { name, dir }));
  return found;
}

// Opens a new record of a run (a jsonl file in dir) and writes its first line, what was run, in the shape every docket
// app writes, so a reader needs to know no app: { type: 'docket-run', v: 1, app, agent, skills, model, prompt (as
// sent), startedAt, meta (this app's own: kind, repository, pull request, log) }. The rest are the agent's events as
// they come. Returns { file, write(chunk), close() }
function openRecord(dir, { agent = 'opencode', skills = [], model = '', prompt = '', meta = {} } = {}, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.jsonl`);
  const fd = fs.openSync(file, 'a', 0o600);
  const head = { type: 'docket-run', v: 1, app: 'docket-gits', agent, skills, model, prompt, startedAt: now.toISOString(), meta };
  fs.writeSync(fd, `${JSON.stringify(head)}\n`);
  return { file, write: (chunk) => fs.writeSync(fd, chunk), close: () => fs.closeSync(fd) };
}

// Where OpenCode keeps its data (sessions, auth.json): XDG_DATA_HOME/opencode, else ~/.local/share/opencode, on every OS
const { dataDir } = user;

// Where the records of OpenCode runs go: the folder set in the settings (opencodeRuns), else runs/docket-gits in
// OpenCode's data folder
function recordsDir(opencode = {}, env = process.env, home = os.homedir()) {
  const set = denyPath(opencode.runs);
  return set ? expandHome(set, home) : path.join(dataDir(env, home), 'runs', 'docket-gits');
}

// What of the user's own OpenCode a run can't read: its sessions, cache and state, and everything in its data folder
// but the credentials (auth.json, read-only). Its config folder stays readable: that is the setup the run uses.
// Listed as the folder's entries now (a file OpenCode adds there during the run is not covered: it is the user's
// OpenCode's, written outside the run)
function hiddenUserOpenCode(env = process.env, home = os.homedir()) {
  const data = dataDir(env, home);
  let entries = [];
  try {
    entries = fs.readdirSync(data).filter((n) => n !== 'auth.json').map((n) => path.join(data, n));
  } catch {}
  return [...new Set([...entries, user.cacheDir(env, home), user.stateDir(env, home)])];
}

// What every run can't read (workspace.js deniedPaths) but the user's OpenCode credentials, which no other run can read
// and which are an OpenCode run's own
function deniedForRun(appData, env = process.env, home = os.homedir()) {
  const own = [user.authFile(env, home), user.authFile()].map((p) => jail.real(p, home));
  return deniedPaths(appData).filter((p) => !own.includes(jail.real(p, home)));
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

// Whether OpenCode finished its answer: its last step ended on its own (stop), not cut off in a tool call
function finished(stdout) {
  const ends = String(stdout || '').split('\n').filter((l) => l.includes('"step_finish"'));
  try {
    return JSON.parse(ends.at(-1) || 'null')?.part?.reason === 'stop';
  } catch {
    return false;
  }
}

// A run's result from its output. code: its exit code; null for a run taken up after a restart, whose code no one saw:
// it counts as ended well only when it finished its answer
function outcome(stdout, stderr, code, schema) {
  const { text, error } = eventsResult(stdout);
  const ended = code === null ? (finished(stdout) ? 0 : null) : code;
  if (ended === null && !error) return { ok: false, result: text, error: 'The run ended before it finished its answer.' };
  // OpenCode can end with 0 after an error event (a provider that can't be reached)
  if (ended !== 0 || (error && !text)) return { ok: false, result: text, error: (error || stderr || text || `exit ${ended}`).trim().split('\n').slice(-5).join('\n') };
  return { ok: true, result: text, structured: schema ? jsonIn(text, Object.keys(schema.properties || {})) : null, error: null };
}

// Takes up a run an earlier server started (runfollow.js takeUp), answering as runOpenCode would. run: what its
// onSpawn told, with its pid and logBase. kill(pid): how to stop it at its deadline
async function attachOpenCode(run, { schema = null, kill, wait } = {}) {
  const res = await takeUp(run, { kill, wait, outcome: (stdout, stderr, code) => outcome(stdout, stderr, code, schema) });
  return res.late ? { ok: false, error: 'OpenCode gave no answer in time (taken up after docket-gits restarted)' } : res;
}

// The skill a prompt starts with (/name ...), when one of the folders has it, or null
function userSkill(prompt, skillsDirs = []) {
  for (const dir of skillsDirs) {
    const found = skillOf(prompt, dir);
    if (found) return found;
  }
  return null;
}

/**
 * What docket-gits adds to the user's config for a run, given as OPENCODE_CONFIG_CONTENT (merged over the user's own,
 * nothing written to a file): the kind's turns and permissions, the skill folders, the user's MCP servers off, no
 * updates or sharing. model: the run's model when it isn't the config's own (a step's, or the override's).
 * override: { base, model } kept from older settings: a model server on this PC as the only provider.
 */
function runConfig({ spec, skillPaths = [], mcp = {}, model = null, override = null }) {
  // The user's MCP servers, each turned off, in the shape their config uses (mcp.servers in newer versions, which
  // also read the older shape)
  const { servers = {}, nested = false } = mcp || {};
  const off = Object.fromEntries(Object.entries(servers).filter(([, v]) => v && typeof v === 'object').map(([name, v]) => [name, {
    type: v.type === 'remote' ? 'remote' : 'local', ...(v.type === 'remote' ? { url: String(v.url || 'http://127.0.0.1') } : { command: Array.isArray(v.command) ? v.command : ['true'] }),
    ...(nested ? { disabled: true } : { enabled: false }) }]));
  return {
    autoupdate: false, share: 'disabled',
    skills: { paths: skillPaths },
    ...(Object.keys(off).length && { mcp: nested ? { servers: off } : off }),
    ...(override && {
      enabled_providers: ['docket'], small_model: `docket/${override.model}`,
      provider: { docket: { npm: '@ai-sdk/openai-compatible', name: 'Model server', options: { baseURL: `${override.base}/v1` }, models: { [override.model]: { tool_call: true } } } },
    }),
    ...(model && { model }),
    agent: { build: { steps: spec.turns } },
    permission: spec.permission,
  };
}

// A link in the run's own data folder to the user's credentials, so OpenCode finds them where it looks, without a
// copy. The sandbox lets the run read the file but not write it. A hard link where links can't be made (Windows
// without the right), else none: the run then has only the keys the env gives
function linkAuth(from, to) {
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    fs.symlinkSync(from, to, 'file');
    return true;
  } catch {
    try {
      fs.linkSync(from, to);
      return true;
    } catch {
      return false;
    }
  }
}

// The arguments of `opencode run` for what this version offers (opencode-user.js parseRunHelp): its own server where
// it has a background service, the skill by --command, a title so no second model call names the session
function runArgs(caps, { kind, skill = null, auto = false, files = [], request }) {
  return ['run', ...(caps.standalone ? ['--standalone'] : []), '--format', 'json', ...(caps.title ? ['--title', `docket-gits ${kind}`] : []),
    ...(skill ? ['--command', skill] : []), ...(auto && caps.auto ? ['--auto'] : []), ...files, '--', request];
}

// A skill's text as --command puts it in the message: its body, and the folder its relative paths start from
function skillText(dir) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  } catch {}
  return `${text}\n\nBase directory for this skill: ${dir.replaceAll('\\', '/')}`;
}

// The skills a skill uses (docket-gits-uses), and the ones they use, as text for a run that can't read files (compose:
// every tool is off): a step skill says to follow another's SKILL.md, so their instructions go in the request. A used
// skill is looked for next to the skill, then among docket-gits' own copies for the run (named docket-gits-<name>)
function usedSkillsText(dir, ownDir) {
  const seen = new Set([path.basename(dir)]);
  const parts = [];
  const visit = (from, depth) => {
    let uses = [];
    try {
      uses = declared(parseFrontMatter(fs.readFileSync(path.join(from, 'SKILL.md'), 'utf8')).meta)?.uses || [];
    } catch {}
    for (const name of uses) {
      const found = [path.join(path.dirname(from), name), path.join(ownDir, `docket-gits-${name}`), path.join(ownDir, name)].find((d) => fs.existsSync(path.join(d, 'SKILL.md')));
      if (!found || seen.has(path.basename(found))) continue;
      seen.add(path.basename(found));
      parts.push(`### ${path.basename(found)}\n\n${skillText(found)}`);
      if (depth < 4) visit(found, depth + 1);
    }
  };
  visit(dir, 0);
  return parts.length ? `\n\n## The skills it uses\n\nThis run can't read files, so the instructions of the skills it says to follow are here: follow them from this text.\n\n${parts.join('\n\n')}\n` : '';
}

// OpenCode's config folder for a fenced run: one in the run's home, linking to each entry of the user's (read where it
// is, read-only in the sandbox), their plugins included. OpenCode writes beside its config (a .gitignore, and 1.19.6 stops
// when it can't), so those writes land in the run's home, not in the user's folder. Returns what XDG_CONFIG_HOME is
// set to, or null when the links can't be made: then the user's own folder is used, as without the sandbox
const NOT_LINKED = ['.gitignore'];
function linkConfig(home, env = process.env, userHome = os.homedir()) {
  const from = user.configDir(env, userHome);
  const base = path.join(home, '.config');
  const to = path.join(base, 'opencode');
  try {
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    let names = [];
    try {
      names = fs.readdirSync(from);
    } catch {}
    for (const name of names) if (!NOT_LINKED.includes(name)) fs.symlinkSync(path.join(from, name), path.join(to, name));
    return base;
  } catch {
    return null;
  }
}

/**
 * One OpenCode run, with the user's OpenCode. opencode: the workspace's settings { bin, baseUrl, model (the override
 * kept from older settings), runs, hosts (the user's own, opencode-user.js plan) }. stepModel: a step's own model (provider/model of the user's config). kind:
 * compose / read / apply. ws: the run's worktree ({ cwd, gitDir, adminDir }, or { cwd } for a folder without code);
 * tests: a read run that may run the tests (and so write its worktree). schema: asked for in the prompt, and its JSON
 * taken from the answer. skillsDirs: the user's Claude Code skills folders (the user's OpenCode ones are added here).
 * logBase: <base>.out / .err get the output. meta: what the run is (kind, repository, pull request, ...), the first
 * line of its record. fence: false runs it without the sandbox (no sandbox here, runmode.js). onSpawn(pid): the run started.
 * network: what the settings let runs reach, as for Claude runs: { localhost (local ports), domains (package registries,
 * on 443), browser (the Playwright gateway's ws endpoint, browser.js) }.
 * userEnv / userHome: where the user's OpenCode is looked for (tests). Resolves to { ok, result, structured, error }
 * (never rejects). How many run at once on the PC, and when, is the server's (localgate.js).
 */
function runOpenCode({ opencode = {}, stepModel = '', kind = 'read', prompt, ws, tests = false, schema = null, skillsDirs = [], dataDir: appData, logBase, meta = {}, act = null, onSpawn = () => {}, timeoutMs = 30 * 60 * 1000, fence = true, network = {}, userEnv = process.env, userHome = os.homedir() }) {
  const settings = { opencodeBin: opencode.bin, opencodeBaseUrl: opencode.baseUrl, opencodeModel: opencode.model, opencodeHosts: opencode.hosts };
  const u = user.read(settings, userEnv, userHome);
  if (!u.bin) return Promise.resolve({ ok: false, error: `OpenCode was not found (${String(opencode.bin || 'opencode on PATH')}). Install it, or set its path in Settings → This workspace.` });
  const net = user.plan({ config: u.config, auth: u.auth, wellknown: u.wellknown, settings, stepModel, env: userEnv });
  // The hosts of the providers matter only to the sandbox: without it OpenCode reaches them as it would anyway
  if (net.problem && fence) return Promise.resolve({ ok: false, error: net.problem });
  // What this version of opencode run offers (opencode-user.js capabilities): a missing need is refused, said so
  return user.capabilities(u.bin, { fence }).then((c) => (c.problem ? { ok: false, error: c.problem } : runWith(c.caps)));

  function runWith(caps) {
  const spec = KINDS[kind] || KINDS.read;
  const run = path.join(os.tmpdir(), `docket-gits-opencode-${crypto.randomBytes(6).toString('hex')}`);
  const home = path.join(run, 'home');
  const dirs = { home, data: path.join(home, '.local', 'share'), cache: path.join(home, '.cache'), state: path.join(home, '.local', 'state'), tmp: path.join(run, 'tmp'), work: path.join(run, 'work'), skills: path.join(run, 'skills') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // docket-gits' own skills, read-only for the run, beside the user's OpenCode and Claude Code skill folders
  const own = copyForOpenCode(dirs.skills);
  const userDirs = [...user.skillDirs(u.config, userEnv, userHome), ...skillsDirs];
  const called = /^\/([\w.:-]+)/.exec(String(prompt))?.[1];
  const skill = own.includes(called) ? { name: called } : userSkill(prompt, userDirs);
  linkAuth(user.authFile(userEnv, userHome), path.join(dirs.data, 'opencode', 'auth.json'));
  // What OpenCode is asked, as sent (also the record's prompt); the skill's name goes to --command, the rest is its
  // request. An OpenCode without --command gets the skill's text in the message instead, as --command would put it
  const sent = `${prompt}${schema ? `\n\nAnswer with one JSON object and nothing else, as the last thing you write. It must follow this JSON schema:\n${JSON.stringify(schema)}` : ''}\n`;
  let request = skill ? sent.replace(/^\/[\w.:-]+[ \t]*\n?/, '') : sent;
  if (skill && !caps.command) request = `${skillText(skill.dir || path.join(dirs.skills, skill.name))}\n\n${request}`;
  if (skill && spec === KINDS.compose) request += usedSkillsText(skill.dir || path.join(dirs.skills, skill.name), dirs.skills);
  const files = [];
  if (Buffer.byteLength(request) > ARG_MAX) {
    if (!caps.file) {
      fs.rmSync(run, { recursive: true, force: true });
      return Promise.resolve({ ok: false, error: 'This request is too long for one argument, and this OpenCode lacks `opencode run --file`. Update OpenCode to a version that has it.' });
    }
    const query = path.join(run, 'request.md');
    fs.writeFileSync(query, request, { mode: 0o600 });
    files.push('--file', query);
    request = 'The request is in the attached file request.md.';
  }
  const args = runArgs(caps, { kind, skill: skill && caps.command ? skill.name : null, auto: spec.auto, files, request });
  const bin = u.bin;
  const [cmd0, args0] = bin.endsWith('.js') ? [process.execPath, [bin, ...args]] : [bin, args];
  const cwd = ws?.cwd || dirs.work;
  const writesWorktree = Boolean(ws?.gitDir) && (kind === 'apply' || tests);
  const config = runConfig({
    spec, mcp: user.mcpServers(u.config),
    // OpenCode reads its own config folder's skills by itself; the other folders are given
    skillPaths: [...new Set([...userDirs.filter((d) => d !== path.join(user.configDir(userEnv, userHome), 'skills')), dirs.skills])],
    model: net.override ? net.model : stepModel ? net.model : null,
    override: net.override ? { base: localBase(net.base), model: net.model.slice('docket/'.length) } : null,
  });
  // Commits use the run's name and email and no hooks, as for Claude runs (agentEnv)
  const gitEnv = Object.fromEntries(Object.entries(agentEnv(process.env)).filter(([k]) => /^GIT_/.test(k)));
  // The keys the run's providers take from the env (only those), and the user's own pointers to their config
  const keys = Object.fromEntries(net.env.filter((n) => userEnv[n]).map((n) => [n, userEnv[n]]));
  const pointers = Object.fromEntries(['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR'].filter((n) => userEnv[n]?.trim()).map((n) => [n, path.resolve(userEnv[n].trim())]));
  const env = {
    ...windowsEnv(), ...(process.platform === 'win32' && { TEMP: dirs.tmp, TMP: dirs.tmp }),
    ...keys, ...pointers, ...(act && act.env), PATH: [act?.bin, process.env.PATH].filter(Boolean).join(path.delimiter), HOME: dirs.home, TMPDIR: dirs.tmp, LANG: 'C.UTF-8',
    ...(network.browser && { PW_TEST_CONNECT_WS_ENDPOINT: network.browser }),
    XDG_CONFIG_HOME: (fence && linkConfig(home, userEnv, userHome)) || user.configBase(userEnv, userHome), XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache, XDG_STATE_HOME: dirs.state,
    OPENCODE_DB: path.join(dirs.data, 'opencode', 'opencode.db'),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    // The names of these switches differ between OpenCode versions; each version reads the ones it knows
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    ...gitEnv,
  };
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let done = false;
    let proxy = null;
    let timer = null;
    const outFile = logBase && fs.openSync(`${logBase}.out`, 'w', 0o600);
    const errFile = logBase && fs.openSync(`${logBase}.err`, 'w', 0o600);
    const toFiles = Boolean(outFile && errFile);
    let tail = null;
    const note = (line) => {
      try {
        if (errFile) fs.writeSync(errFile, `docket-gits: ${line}\n`);
      } catch {}
    };
    // A record that can't be written doesn't stop the run; the log says so
    let record = null;
    try {
      record = openRecord(recordsDir(opencode, userEnv, userHome), { agent: 'opencode', skills: skill ? [skill.name] : [], model: net.model, prompt: sent, meta: { kind, ...meta } });
    } catch (e) {
      note(`the run record could not be written (${e.code || e.message})`);
    }
    const toRecord = (c) => {
      try {
        record?.write(c);
      } catch {
        record = null;
      }
    };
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
      // The providers off this PC and the registries: only through the run's own allow-list proxy (unfenced, nothing is
      // held back anyway)
      const hosts = [...net.remote, ...(network.domains || []).map((h) => ({ host: h, port: 443 }))];
      if (fence && hosts.length) {
        proxy = await startHostProxy(hosts, { log: note });
        const url = `http://127.0.0.1:${proxy.port}`;
        Object.assign(env, { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1' });
      }
      const [cmd, cmdArgs] = !fence ? [cmd0, args0] : jail.wrap(cmd0, args0, {
        denyRead: [...deniedForRun(appData, userEnv, userHome), ...hiddenUserOpenCode(userEnv, userHome), recordsDir(opencode, userEnv, userHome), ...repoConfig(cwd)],
        allowWrite: [dirs.home, dirs.tmp, dirs.work, ...(writesWorktree ? [ws.cwd, ...commitWrites(ws)] : [])],
        denyWrite: [dirs.skills, ...(writesWorktree ? commitDenies(ws) : [])],
        ports: jail.mergePorts(net.local, proxy ? [proxy.port] : [], network.localhost ? jail.localPorts() : [], network.browser ? [portOf(network.browser)] : []),
        sockets: act ? [act.socket] : [],
      });
      // What a later server needs to take the run up: none through a proxy or browser of this one (they would be gone)
      const takeUp = { resumable: toFiles && !proxy && !network.browser, runDir: run, record: record?.file || null, deadline: Date.now() + timeoutMs };
      // With log files the run writes its output there itself and is started apart from the server (detach.js), so it
      // goes on if the server stops and a later one takes it up (runfollow.js)
      if (toFiles) {
        const { pid, ended } = await startRun(cmd, cmdArgs, { cwd, env, logBase });
        timer = setTimeout(() => {
          if (pid) killTree(pid);
          finish({ ok: false, error: `OpenCode gave no answer in ${Math.round(timeoutMs / 60000)} minutes` });
        }, timeoutMs);
        if (pid) onSpawn(pid, takeUp);
        tail = follow(`${logBase}.out`, (c) => { out.push(c); toRecord(c); });
        ended.then((e) => {
          tail?.stop();
          if (e.code === null && e.error) return finish({ ok: false, error: e.error === 'ENOENT' ? `OpenCode was not found (${bin})` : e.error });
          finish(outcome(Buffer.concat(out).toString('utf8'), readText(`${logBase}.err`), e.code, schema));
        });
        return;
      }
      let child;
      try {
        child = spawn(cmd, cmdArgs, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true, windowsHide: true });
      } catch (e) {
        return finish({ ok: false, error: `OpenCode could not start: ${e.message}` });
      }
      timer = setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        finish({ ok: false, error: `OpenCode gave no answer in ${Math.round(timeoutMs / 60000)} minutes` });
      }, timeoutMs);
      if (child.pid) onSpawn(child.pid, takeUp);
      child.stdout.on('data', (c) => { out.push(c); toRecord(c); });
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', (e) => finish({ ok: false, error: e.code === 'ENOENT' ? `OpenCode was not found (${bin})` : e.message }));
      child.on('close', (code) => finish(outcome(Buffer.concat(out).toString('utf8'), Buffer.concat(err).toString('utf8'), code, schema)));
    };
    launch().catch((e) => finish({ ok: false, error: `OpenCode could not start: ${e.message}` }));
  });
  }
}

module.exports = { KINDS, localBase, portOf, jsonIn, skillOf, openRecord, dataDir, recordsDir, hiddenUserOpenCode, deniedForRun, runArgs, skillText, repoConfig, eventsResult, runConfig, runOpenCode, attachOpenCode, outcome, finished };
