'use strict';

// Where and how docket-gits runs Claude on a pull request.
// A run works in a git worktree of the pull request, made from a clone docket-gits keeps under ~/.docket-gits
// (borrowing the objects of the user's own clone, found under the working directory by its remote, so it is quick).
// The worktree stays per pull request, so dependencies installed in it are reused, and each run starts it at the
// pull request head. The user's clones and working directory are never written to.
// The run's Bash commands are in Claude Code's sandbox: it may write to its worktree, to what a commit needs in
// the clone's .git (objects, its own worktree admin folder, branches under docket/), and to a package cache;
// never to the clone's config or hooks (the server pushes from that clone), other branches or anything else. It reaches the
// Git hosting only through docket-act (act.js), pinned to its pull request, and holds no token. Publishing is done by the
// server (publish.js).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const jail = require('./jail');
const openCodeUser = require('./opencode-user');
const { current } = require('./context');

const HOME = path.resolve(process.env.DOCKET_HOME || path.join(os.homedir(), '.docket-gits'));
// The folders of the workspace being worked on (see context.js); HOME outside one
const homeNow = () => current()?.home || HOME;

// Package registries runs may reach to install dependencies, for repositories the user turned on (repos[repo].network).
// The sandbox sees hosts, not methods: a run can publish there with a token of its own, so a host here is a way out.
// Not proxy.golang.org / sum.golang.org: the Go proxy fetches any module path from any host, so it would let a run send data anywhere
const REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com', 'rubygems.org', 'index.rubygems.org', 'pypi.org', 'files.pythonhosted.org',
  'repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'services.gradle.org', 'crates.io', 'static.crates.io', 'index.crates.io'];

// Where credentials live. Bash in the sandbox can't read them, and the Read tool is denied them.
// ~/Library/Keychains: the macOS login keychain is a file, and without this `security` reads the gh token from it
const SECRET_PATHS = ['~/.ssh', '~/.config/gh', '~/Library/Keychains', '/Library/Keychains', '~/.aws', '~/.netrc', '~/.git-credentials',
  '~/.docker', '~/.kube', '~/.gnupg', '~/.npmrc', '~/.gem/credentials', '~/.pypirc', '~/.cargo/credentials.toml', '~/.codex', '~/.config/gcloud',
  '~/.claude.json', '~/.claude/.credentials.json', '~/.claude/settings.json', '~/.claude/settings.local.json',
  '~/.config/git/credentials', '~/.gitconfig', '~/.config/git/config', '~/.config/github-copilot', '~/.config/hub', '~/.config/op', '~/.azure', '~/.terraform.d', '~/.vault-token', '~/.pgpass',
  '~/.yarnrc.yml', '~/.bundle/config', '~/.m2/settings.xml', '~/.gradle/gradle.properties', '~/.composer/auth.json',
  ...(process.env.CLAUDE_CONFIG_DIR ? [path.join(path.resolve(process.env.CLAUDE_CONFIG_DIR), '.credentials.json')] : [])];

// The keys of the other agents a workspace can run: OpenCode's auth.json (in its data folder, opencode-user.js) and the
// .env and auth.json of every Hermes home Hermes could use (hermes.js userHermes), the one the settings name
// (hermesHome) included. An OpenCode run still reads its own auth.json (opencode.js lets it through), and a Hermes run
// the auth.json of the Hermes home it uses (hermes.js deniedForRun); .env no run reads
function agentKeyFiles(env = process.env, cfg = current()?.config) {
  const homes = ['~/.hermes', '~/AppData/Local/hermes', env.HERMES_HOME?.trim() && path.resolve(env.HERMES_HOME.trim()),
    env.LOCALAPPDATA?.trim() && path.join(env.LOCALAPPDATA.trim(), 'hermes'), denyPath(cfg?.hermesHome)].filter(Boolean);
  const inHome = (h, f) => (h.startsWith('~') ? `${h}/${f}` : path.join(h, f));
  return [...new Set([openCodeUser.authFile(env), ...homes.flatMap((h) => [inHome(h, '.env'), inHome(h, 'auth.json')])])];
}

// A folder the user named for runs not to read (settings: runDenyRead): an absolute path or one under ~, without
// .. parts, normalized; null when it isn't one. Not / or the home folder itself: runs work under them
function denyPath(p) {
  const s = typeof p === 'string' ? p.trim() : '';
  if (!s || s.length > 300 || /[\0\r\n]/.test(s)) return null;
  const parts = s.split(/[/\\]+/);
  if (parts.includes('..')) return null;
  if (parts[0] === '~') {
    const rest = parts.slice(1).filter((x) => x && x !== '.');
    return rest.length ? `~/${rest.join('/')}` : null;
  }
  if (!path.isAbsolute(s)) return null;
  const abs = path.resolve(s);
  return abs === path.parse(abs).root || abs === path.resolve(os.homedir()) ? null : abs;
}
const denyPaths = (list) => [...new Set((Array.isArray(list) ? list : []).map(denyPath).filter(Boolean))].slice(0, 100);

// What runs, the setup command and the browser can't read: credentials, docket-gits' data, the folders the
// workspace's settings name, the clones, worktrees and caches of the other workspaces (see workspaces.js)
// and the files workspaces' registry credentials are read from (they hold registry tokens)
const deniedPaths = (dataDir) => [...SECRET_PATHS, ...agentKeyFiles(), dataDir, ...denyPaths(current()?.config?.runDenyRead), ...(current()?.otherHomes || []), ...(current()?.registryFiles || [])].filter(Boolean);

// Env vars a run keeps. Everything else (GITHUB_TOKEN, SSH_AUTH_SOCK, other tools' secrets) is dropped.
// CLAUDECODE and the like are dropped too: claude refuses to start nested in another session. Claude's own sign-in
// is kept (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN)
const ENV_KEEP = /^(HOME|USER|LOGNAME|PATH|SHELL|LANG|LC_\w+|TERM|TMPDIR|TZ|NODE_EXTRA_CA_CERTS|(HTTPS?|NO|ALL)_PROXY|(https?|no|all)_proxy|ANTHROPIC_\w+|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR|CLAUDE_CODE_USE_\w+|RBENV_\w+|PYENV_\w+|NVM_\w+|ASDF_\w+|MISE_\w+|VOLTA_\w+|GEM_\w+|JAVA_HOME|GOPATH|GOROOT|RUBY_\w+|BUNDLE_GEMFILE)$/;

// Cloud credentials, kept only when claude itself signs in through that cloud
const CLOUD_KEEP = { CLAUDE_CODE_USE_BEDROCK: /^AWS_\w+$/, CLAUDE_CODE_USE_VERTEX: /^(CLOUD_ML_REGION|VERTEX_\w+|GOOGLE_\w+)$/ };

// gh's config for runs: an empty folder, so a gh in the run has no login at all (the hosting is docket-act's)
const ghDirOf = (home) => path.join(home, 'gh-none');
// Where the docket-act command for runs is (act.js writeShim): put first on their PATH, written only by the server
const actBinOf = (home = homeNow()) => path.join(home, 'bin');

// Absolute paths in permission rules start with //. Claude Code matches a Windows path in its POSIX form (C:\x as
// /c/x): a rule with the drive letter as written never matches there
function ruleAbs(p, platform = process.platform) {
  if (p.startsWith('~')) return p;
  const drive = platform === 'win32' && /^([A-Za-z]):[\\/]/.exec(p);
  return `/${drive ? `/${drive[1].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}` : p}`;
}
const abs = (p) => ruleAbs(p);

// The user's env vars for runs (settings, KEY=VALUE per line), e.g. the password of a local database tests use.
// The run's commands (the pull request's code) can read them, so they are for local development values only
function runEnv(text) {
  return Object.fromEntries(String(text || '').split('\n').map((line) => line.match(/^\s*([A-Za-z_]\w*)\s*=(.*)$/)).filter(Boolean).map(([, k, v]) => [k, v.trim()]));
}

// What programs on Windows can't run without, none of it secret: without PATHEXT PowerShell finds no command by its
// name and opens an .exe it is given as a document (no output, no exit code); without SystemRoot many can't start.
// Names on Windows are any case, so they are matched so
const WINDOWS_KEEP = /^(PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|USERPROFILE|USERNAME|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramFiles\(x86\)|CommonProgramW6432|PSModulePath|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|TEMP|TMP)$/i;
function windowsEnv(env = process.env, platform = process.platform) {
  return platform === 'win32' ? Object.fromEntries(Object.entries(env).filter(([k]) => WINDOWS_KEEP.test(k))) : {};
}

// extra: runEnv(); it can't replace the values below, which keep the run away from the user's token, hooks and caches
function agentEnv(env, { home = homeNow(), extra = {}, platform = process.platform } = {}) {
  const clouds = Object.entries(CLOUD_KEEP).filter(([flag]) => env[flag]).map(([, keep]) => keep);
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => ENV_KEEP.test(k) || clouds.some((keep) => keep.test(k))));
  // Windows names it Path as often as PATH: kept as PATH, the one name the run's callers read and extend
  const pathKey = platform === 'win32' && !('PATH' in out) && Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  if (pathKey) out.PATH = env[pathKey];
  const cache = path.join(home, 'cache');
  return {
    ...windowsEnv(env, platform),
    ...out,
    // claude's Bash tool stops a command after 2 minutes by default, too short for a test suite that boots an app;
    // runEnv can change these
    BASH_DEFAULT_TIMEOUT_MS: '300000',
    BASH_MAX_TIMEOUT_MS: '600000',
    ...extra,
    // The Git hosting is reached through docket-act only; gh has no login here
    GH_CONFIG_DIR: ghDirOf(home),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GIT_TERMINAL_PROMPT: '0',
    // Package caches only runs share, never the user's own (a poisoned cache must not reach the user's tools)
    XDG_CACHE_HOME: cache,
    npm_config_cache: path.join(cache, 'npm'),
    npm_config_store_dir: path.join(cache, 'pnpm-store'),
    // Where pnpm keeps the versions it fetches for a project's packageManager (outside the sandbox by default)
    PNPM_HOME: path.join(cache, 'pnpm-home'),
    YARN_CACHE_FOLDER: path.join(cache, 'yarn'),
    PIP_CACHE_DIR: path.join(cache, 'pip'),
    // No git hooks (a run could write one and commit to run it), no automatic gc (it rewrites shared files)
    // The user's git config can hold credentials (url.<https://TOKEN@host>.insteadOf, http.extraHeader) and is
    // denied: runs get a copy with only their name and email (gitConfigOf), for commits
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: '/dev/null',
    GIT_CONFIG_KEY_1: 'gc.auto',
    GIT_CONFIG_VALUE_1: '0',
  };
}

// pnpm (12+) takes its store locks in these fixed folders under /tmp, whatever TMPDIR or the store dir say.
// Only lock files go there; agentArgs makes the folders, since a run can't create them in /tmp
const PNPM_LOCKS = ['pnpm-store-operation-locks', 'pnpm-dir-locks'].map((d) => `/tmp/${d}-${process.getuid?.() ?? 'user'}`);

// The run's own temp folder, given to claude as CLAUDE_CODE_TMPDIR (its TMPDIR is <this>/claude-<uid>).
// Dev servers make Unix sockets in TMPDIR, which the sandbox allows only in listed folders; the shared one would also
// reach other sessions' sockets, so each worktree gets its own. Short: a socket path must fit in 104 bytes
const runTmpOf = (ws) => path.join(fs.existsSync('/tmp') ? fs.realpathSync('/tmp') : os.tmpdir(), `dk-${crypto.createHash('sha256').update(ws.cwd || '').digest('hex').slice(0, 10)}`);

// What a run that commits may write in the clone (objects, its worktree's admin folder, branches under docket/), and
// what it may not: the user's git runs config and hooks later, outside the sandbox; the server trusts the admin
// folder's links. Also used by Hermes runs (hermes.js)
const commitWrites = (ws) => (ws.gitDir ? [path.join(ws.gitDir, 'objects'), ws.adminDir, path.join(ws.gitDir, 'refs', 'heads', 'docket'), path.join(ws.gitDir, 'logs', 'refs', 'heads', 'docket')] : []);
const commitDenies = (ws) => (ws.gitDir ? [path.join(ws.cwd, '.git'), path.join(ws.gitDir, 'config'), path.join(ws.gitDir, 'hooks'), path.join(ws.gitDir, 'info'), path.join(ws.gitDir, 'packed-refs'),
  path.join(ws.adminDir, 'commondir'), path.join(ws.adminDir, 'gitdir'), path.join(ws.adminDir, 'config.worktree')] : []);

// The sandbox of a run in workspace ws ({ cwd, gitDir, adminDir }). allowLocal: localhost ports (databases for tests)
// workdir: added to the run read-only (--add-dir would make it writable). act: the run's docket-act socket
// fence: false for a run without the sandbox (runmode.js: there is none here)
// Claude Code removes sessions older than cleanupPeriodDays when it starts; a run keeps them all: whether to delete
// records is the user's call (their own Claude Code still cleans up as its settings say)
const KEEP_RECORDS = { cleanupPeriodDays: 36500 };
function agentSettings({ ws, workdir, dataDir, envPath, home = homeNow(), domains = REGISTRIES, allowLocal = true, act = null, fence = true }) {
  if (!fence) return { ...KEEP_RECORDS, ...(envPath && { env: { PATH: envPath } }), sandbox: { enabled: false } };
  return {
    ...KEEP_RECORDS,
    ...(envPath && { env: { PATH: envPath } }),
    sandbox: {
      enabled: true,
      // No sandbox, no run: it is the fence
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      // FSEvents: file watching (fs.watch, dev servers) on macOS fails without it
      network: { allowedDomains: domains, allowUnixSockets: [...(act ? [act] : []), runTmpOf(ws)], allowLocalBinding: Boolean(allowLocal), allowMachLookup: ['com.apple.FSEvents'] },
      filesystem: {
        denyRead: deniedPaths(dataDir),
        allowWrite: [ws.cwd, path.join(home, 'cache'), ...PNPM_LOCKS, runTmpOf(ws), ...commitWrites(ws)],
        denyWrite: [...(workdir ? [workdir] : []), ...commitDenies(ws)],
      },
    },
  };
}

// Rules for Claude's own tools, which the sandbox does not cover: no reading credentials or docket-gits' data,
// no editing the working directory (clones of the user live there), and no web access
function agentToolDeny({ workdir, dataDir }) {
  return [
    ...deniedPaths(dataDir).map((p) => `Read(${abs(p)}/**)`),
    ...(workdir ? ['Edit', 'Write', 'NotebookEdit'].map((t) => `${t}(${abs(workdir)}/**)`) : []),
    'WebFetch', 'WebSearch',
  ];
}

// The working directory's skills as a plugin. Runs load user settings only (see agentArgs), which also skips the
// skills of an added directory; a plugin brings them back, still invoked as /<skill>. null: no skills there
function workdirPlugin(workdir, home = homeNow()) {
  const skills = path.join(workdir, '.claude', 'skills');
  if (!fs.existsSync(skills)) return null;
  const dir = path.join(home, 'plugins', crypto.createHash('sha256').update(workdir).digest('hex').slice(0, 16));
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'workdir' }));
  const link = path.join(dir, 'skills');
  let current = null;
  try {
    current = fs.readlinkSync(link);
  } catch {}
  if (current !== skills) {
    fs.rmSync(link, { force: true });
    fs.symlinkSync(skills, link);
  }
  return dir;
}

// Claude CLI options for a run. workdir: the user's working directory, added read-only so its files can be read.
// deny: more rules for the run's mode. --strict-mcp-config: the user's MCP servers run outside the sandbox
// --setting-sources user: the worktree is the pull request's code, and its .claude/ (settings, hooks, skills,
// plugins) would run outside the sandbox or widen it, so only the user's own settings load
// skills: docket-gits' own skills for the run (skills.js runPlugin): dir, the plugin to load for this run only (null:
// the user installed it), and skills, the folder composite skills read action skills from
// fence: false runs it without the sandbox (agentSettings); the rules for Claude's own tools stay
// addDir: false leaves the working directory out (a question-and-answer step, which reads no code)
function agentArgs({ ws, workdir, dataDir, envPath, deny = [], network = {}, act = null, home = homeNow(), skills = null, fence = true, addDir = true }) {
  const plugin = workdir && workdirPlugin(workdir, home);
  for (const dir of [...(fence ? PNPM_LOCKS : []), runTmpOf(ws)]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const settings = agentSettings({ ws, workdir, dataDir, envPath, act, fence, ...network });
  // Skills load from the plugin, so their relative links (../_shared/x.md) resolve there, outside --add-dir.
  // The Read tool wants a rule for the link and for where it points (the working directory's skills, which runs
  // can read already); --add-dir doesn't count for the latter
  const readable = [...(plugin ? [plugin, fs.realpathSync(path.join(workdir, '.claude', 'skills'))] : []), ...(skills?.skills ? [skills.skills] : [])];
  if (readable.length) settings.permissions = { allow: readable.map((p) => `Read(${abs(p)}/**)`) };
  return ['--settings', JSON.stringify(settings), '--setting-sources', 'user',
    ...(workdir && addDir ? ['--add-dir', workdir] : []), ...(plugin ? ['--plugin-dir', plugin] : []), ...(skills?.dir ? ['--plugin-dir', skills.dir] : []),
    '--strict-mcp-config', '--disallowedTools', [...agentToolDeny({ workdir, dataDir }), ...deny].join(',')];
}

// The env that lets gh answer git for the workspace being worked on: its token, or, when that can't be had, a gh
// with no account at all, so git never falls back to gh's active account (another workspace's login)
async function ghEnvNow() {
  const w = current();
  if (!w) return process.env;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$/.test(k)));
  try {
    return { ...env, GH_TOKEN: await w.token() };
  } catch {
    return { ...env, GH_CONFIG_DIR: path.join(w.home, 'gh-none') };
  }
}

// A failed git's message: why the hosting refused it (its "remote:" and " ! " lines) above the last line, without
// hints or blank remote lines, at most 1000 characters (the last line kept)
function gitError(stderr) {
  const lines = String(stderr || '').trim().split('\n');
  const last = lines.pop();
  const why = lines.filter((l) => /^remote: \S|^ ! /.test(l));
  return `${why.join('\n')}${why.length ? '\n' : ''}${last}`.slice(-1000);
}

// Pushes to GitHub over SSH when the user's gh does its git over SSH (gh config git_protocol), as the user's own pushes
// go: the workspace's token then only reads, so a push isn't held to its OAuth scopes (a new branch whose workflow
// files differ from the default branch's needs the workflow scope over https). BatchMode: a key that would ask for a
// passphrase fails instead of waiting. Reads (fetch, ls-remote) stay on https with the token
const pushArgs = (protocol) => (protocol === 'ssh' ? ['-c', 'url.git@github.com:.pushInsteadOf=https://github.com/', '-c', 'core.sshCommand=ssh -o BatchMode=yes'] : []);
let gitProtocol = { value: '', at: 0 };
function ghGitProtocol() {
  if (Date.now() - gitProtocol.at < 5 * 60e3) return Promise.resolve(gitProtocol.value);
  return new Promise((resolve) => execFile('gh', ['config', 'get', 'git_protocol', '-h', 'github.com'], { timeout: 10e3 }, (err, out) => {
    gitProtocol = { value: err ? '' : String(out).trim(), at: Date.now() };
    resolve(gitProtocol.value);
  }));
}

async function git(args, opts = {}) {
  const env = await ghEnvNow();
  const push = args.includes('push') ? pushArgs(await ghGitProtocol()) : [];
  return new Promise((resolve, reject) => {
    // Server-side git uses the workspace's GitHub login over https and never runs hooks
    execFile('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', '-c', 'core.hooksPath=/dev/null', ...push, ...args],
      { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 64 * 1024 * 1024, ...opts },
      (err, stdout, stderr) => (err ? reject(new Error(gitError(stderr || err.message))) : resolve(stdout)));
  });
}

// The user's clone of repo under workdir: a folder with a .git directory whose remote is github.com/<repo>.
// Of several clones, the one named like the repository, then the shallowest. Reads .git/config as text, so nothing
// in a clone runs. Skips dependency folders; looks 3 levels deep
function findClone(workdir, repo, depth = 3) {
  if (!workdir) return null;
  const want = new RegExp(`github\\.com[:/]${repo.replace(/[.]/g, '\\.')}(\\.git)?/?\\s*$`, 'im');
  const name = repo.split('/')[1].toLowerCase();
  const found = [];
  const queue = [[path.resolve(workdir), 0]];
  while (queue.length) {
    const [dir, level] = queue.shift();
    let config = null;
    try {
      if (fs.lstatSync(path.join(dir, '.git')).isDirectory()) config = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8');
    } catch { /* not a clone */ }
    if (config && want.test(config)) {
      if (path.basename(dir).toLowerCase() === name) return dir;
      found.push(dir);
    }
    if (config || level >= depth) continue;
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of names) if (d.isDirectory() && !d.name.startsWith('.') && !['node_modules', 'vendor', 'tmp', 'dist', 'build'].includes(d.name)) queue.push([path.join(dir, d.name), level + 1]);
  }
  return found[0] || null;
}

// DOCKET_CLONE_BASE: a local folder of <owner>/<name>.git repositories to clone from instead of GitHub (tests).
// The repository's remote in the settings (repos[repo].remote), else GitHub
const remoteOf = (repo) => (process.env.DOCKET_CLONE_BASE ? path.join(process.env.DOCKET_CLONE_BASE, `${repo}.git`)
  : current()?.config?.repos?.[repo]?.remote || `https://github.com/${repo}.git`);

// The clone worktrees are made from, kept by docket-gits under HOME/repos. When the user has a clone of the
// repository under workdir, its objects are borrowed (--reference), so the first clone is quick
async function ensureClone(repo, { workdir, home = homeNow() }) {
  const dir = path.join(home, 'repos', ...repo.split('/'));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    const own = findClone(workdir, repo);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await git(['clone', '--quiet', '--no-checkout', ...(own ? ['--reference-if-able', own] : []), remoteOf(repo), dir]);
  }
  return dir;
}

// Worktree runs on one clone are prepared one at a time (fetches and worktree changes share the clone)
const locks = new Map();
function withLock(key, fn) {
  const next = (locks.get(key) || Promise.resolve()).then(fn, fn);
  locks.set(key, next.catch(() => {}));
  return next;
}

// The git config of runs and the setup command (GIT_CONFIG_GLOBAL): a name and email, nothing else. The workspace's
// own (commitName, commitEmail), else the user's
async function commitIdentity() {
  const cfg = current()?.config || {};
  const get = (key, own) => (own?.trim() ? Promise.resolve(own.trim()) : git(['config', '--global', '--get', key]).then((v) => v.trim(), () => ''));
  const [name, email] = await Promise.all([get('user.name', cfg.commitName), get('user.email', cfg.commitEmail)]);
  return { name, email };
}
async function writeGitConfig(home = homeNow()) {
  const { name, email } = await commitIdentity();
  const quote = (v) => `"${v.replace(/[\\"]/g, (c) => `\\${c}`).replace(/\n/g, ' ')}"`;
  fs.writeFileSync(path.join(home, 'gitconfig'), `[user]\n${name ? `\tname = ${quote(name)}\n` : ''}${email ? `\temail = ${quote(email)}\n` : ''}`);
}

// The admin folder git keeps for a worktree (<clone>/.git/worktrees/<id>). Found from its gitdir file, which runs
// can't write, never from the worktree's own .git file, which they can
function adminDirOf(gitDir, worktree) {
  const root = path.join(gitDir, 'worktrees');
  let ids = [];
  try { ids = fs.readdirSync(root); } catch { return null; }
  const want = path.join(fs.realpathSync(worktree), '.git');
  return ids.map((id) => path.join(root, id)).find((d) => {
    try { return path.resolve(fs.readFileSync(path.join(d, 'gitdir'), 'utf8').trim()) === want; } catch { return false; }
  }) || null;
}

// What a run is told about its folder. The AI knows its stack: it copies or installs what the project needs
// browser: a Chromium for Playwright runs outside the sandbox (browser.js), its address in PW_TEST_CONNECT_WS_ENDPOINT
// checks: false for a review, which only reads the code (the author has run the tests), so the note leaves out
// how to install, test, start servers and use browsers
// How a run starts and stops the servers it needs. fence: it runs in the OS sandbox; without one (runmode.js) it runs on
// this PC as the user, beside docket-gits and the user's other programs, which it must leave alone
function serversNote(fence, platform) {
  const own = 'Stop only the processes you started, by the PID you noted when you started them. Never pick processes to stop by name, start time, port or command line: docket-gits itself and the user\'s other programs run on this PC too, and stopping one of them stops their work.';
  if (fence) return `- Start servers (dev servers, test databases) in the background with plain "command &" (nohup fails here), note their PID ($!), and stop them with kill <PID> before your final answer: ps, pkill and lsof can't see processes in this sandbox, and if kill is refused, servers left in this worktree are stopped for you when the run ends. ${own}`;
  if (platform === 'win32') return `- Commands run in PowerShell, where "command &" doesn't start a background process. Start a server (dev server, test database) with $p = Start-Process -PassThru -NoNewWindow ... (redirect its output to files outside the worktree, or remove them after), note $p.Id, and stop it with Stop-Process -Id <that Id> before your final answer. ${own}`;
  return `- Start servers (dev servers, test databases) in the background with "command &", note their PID ($!), and stop them with kill <PID> before your final answer. ${own}`;
}

// What the sandbox lets a run's commands reach, as the settings give it (net: { registries, localhost })
function sandboxNetNote({ registries = true, localhost = true } = {}) {
  if (registries && localhost) return 'the network reaches only package registries and local ports (for example a database the tests use)';
  if (registries) return 'the network reaches only package registries; local ports (a database, a service) are off in the settings';
  if (localhost) return 'the network reaches only local ports (for example a database the tests use); package registries are off for this repository, so dependencies that are missing can\'t be installed';
  return 'there is no network: package registries and local ports are off in the settings, so dependencies that are missing can\'t be installed';
}

// net: what the settings let the run's commands reach in the sandbox ({ registries, localhost }, sandboxNetNote)
function workspaceNote(ws, pr, { browser = false, checks = true, fence = true, platform = process.platform, net = {} } = {}) {
  const head = `## The folder of this run
- The current directory is a git worktree of the pull request at its head, on branch ${ws.branch}${ws.base ? `; the base branch is at origin/${ws.base}` : ''}.
- Files that are not in git (local settings such as .env files, installed dependencies, build output) are not here. ${ws.sourceClone ? `The user's own clone of this repository is at ${ws.sourceClone} (read-only)${checks ? ': copy from it what you need to build or test, only files that are not in git (the tracked ones are already here, at this pull request\'s version).' : '.'}` : 'There is no local clone of this repository to copy them from.'}`;
  if (!checks) return `${head}
- This run only reads the code: don't install dependencies or run tests, linters, servers or browsers.`;
  return `${head} Install missing dependencies here (for example pnpm install / bundle install): don't link dependency folders such as node_modules from the user's clone, since tools write into them and the clone can't be written.
- Run the tests that cover the changed code here, installing dependencies first if they are missing. CI results don't replace this: a missing node_modules or vendor/bundle is a reason to install, not to skip.
- If a check fails because of this folder or sandbox rather than the pull request (a file that is not in git, a denied command, a service that is not running, an app that won't start here), spend no more than a few minutes on it: don't debug the environment, and don't edit tracked files to work around it. Put a time limit on commands that may hang (tests, servers), and say in the summary which checks the user should run themselves.
- Before running tests, find out how this project runs them and what they connect to (README, bin/ and scripts, config files, and the local settings in the user's clone). Services such as databases may already be running on local ports. Check, don't guess; if something still can't run, say exactly what you tried and what failed.
- Use the project's usual test setup (for example its usual test database) rather than creating new ones. If you do create anything outside this worktree (a database, files elsewhere), remove it before you finish; if you can't, list what is left in the summary.
${fence ? `- Commands run in a sandbox: ${sandboxNetNote(net)}, and only this worktree is writable.` : '- Commands run on this PC as the user, without a sandbox: write only in this worktree all the same.'}
${serversNote(fence, platform)}
- A dev server already answering on the project's usual port is the user's, running their clone, not this pull request: don't test against it (turn off any reuse of an existing server). Start this worktree's own on a free port and point the tests at that port.
- Reach local servers by 127.0.0.1, not by a hostname: names don't resolve in the sandbox, and names that point to 127.0.0.1 (such as a dev server's local.* host) are refused. Start servers on 127.0.0.1 (curl --resolve maps a name if a Host header matters).
${browser
    ? `- ${fence ? 'Browsers can\'t start in this sandbox on macOS, but a Chromium for Playwright runs outside it' : 'A Chromium for Playwright is started for this run'}: PW_TEST_CONNECT_WS_ENDPOINT is set, so playwright test connects to it by itself (don't install browsers). Run the Playwright tests that cover the change. That browser reaches only loopback: 127.0.0.1, localhost, *.localhost, and names /etc/hosts maps to 127.0.0.1 (so a dev server's local.* host set up there works from the page; names only DNS knows don't)${fence ? '; the test runner itself is in the sandbox, so where it checks a URL (webServer url, health checks) point it at 127.0.0.1, for example through the env var the config reads' : ''}. Cypress and Puppeteer ${fence ? 'still can\'t run here' : 'are not run here'}: if the project uses them, say so in the summary.`
    : fence
      ? '- Browsers (Playwright, Cypress, Puppeteer) can\'t start in this sandbox on macOS, so don\'t try browser or E2E tests: run unit and component tests, and say in the summary that browser tests were not run for this reason.'
      : '- The browser for Playwright is off in the settings, so don\'t try browser or E2E tests (Playwright, Cypress, Puppeteer): run unit and component tests, and say in the summary that browser tests were not run for this reason.'}`;
}

const worktreeOf = (pr, home = homeNow()) => path.join(home, 'worktrees', `${pr.repo.replace('/', '-')}-${pr.number}`);
const branchOf = (pr) => `docket/pr-${pr.number}`;

// The workspace of a run on pr: its worktree at the pull request head (headSha), on branch docket/pr-<n>.
// The base branch is fetched too, so the run can diff against it. pr.ownBranch: the head is a branch of pr.repo that
// docket-gits pushes itself (the requirements flow's), read from that branch: the hosting's pull/<n>/head ref follows
// a push only after a while, and a run started at the old head would build on commits the branch has left behind
async function prepareWorkspace(pr, { workdir, home = homeNow() }) {
  const clone = await ensureClone(pr.repo, { workdir, home });
  const gitDir = path.join(clone, '.git');
  const cwd = worktreeOf(pr, home);
  return withLock(clone, async () => {
    const pull = `refs/docket/pull/${pr.number}`;
    const head = pr.ownBranch && pr.head ? `refs/heads/${pr.head}` : `refs/pull/${pr.number}/head`;
    await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+${head}:${pull}`]);
    // Separate fetch: the cached base may be gone on GitHub (a stacked pull request whose parent merged)
    const base = pr.base && await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${pr.base}:refs/remotes/origin/${pr.base}`])
      .then(() => pr.base, () => null);
    const headSha = (await git(['-C', clone, 'rev-parse', pull])).trim();
    // Split branches a previous run left (its result was published or discarded)
    const splits = (await git(['-C', clone, 'for-each-ref', '--format=%(refname)', `refs/heads/${branchOf(pr)}-*`])).split('\n').filter(Boolean);
    for (const ref of splits) await git(['-C', clone, 'update-ref', '-d', ref]);
    let adminDir = fs.existsSync(cwd) ? adminDirOf(gitDir, cwd) : null;
    if (!adminDir) {
      fs.rmSync(cwd, { recursive: true, force: true });
      await git(['-C', clone, 'worktree', 'prune']);
      fs.mkdirSync(path.dirname(cwd), { recursive: true });
      await git(['-C', clone, 'worktree', 'add', '--quiet', '--force', '-B', branchOf(pr), cwd, headSha]);
      adminDir = adminDirOf(gitDir, cwd);
    } else {
      // Every run starts at the head; untracked files (installed dependencies) stay. The server names the
      // admin folder itself instead of reading the worktree's .git file
      await git([`--git-dir=${adminDir}`, `--work-tree=${cwd}`, 'checkout', '--quiet', '--force', '-B', branchOf(pr), headSha]);
      await git([`--git-dir=${adminDir}`, `--work-tree=${cwd}`, 'reset', '--quiet', '--hard', headSha]);
    }
    // A run could leave its own .git here (a folder, or a link to a repository it made), and any git started in the
    // worktree would take that repository's config (core.sshCommand, ...). Put back the link git made
    const dotGit = path.join(cwd, '.git');
    fs.rmSync(dotGit, { recursive: true, force: true });
    fs.writeFileSync(dotGit, `gitdir: ${adminDir}\n`);
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true });
    await writeGitConfig(home);
    fs.mkdirSync(ghDirOf(home), { recursive: true, mode: 0o700 });
    // sourceClone: the user's own clone, which the run may read (local settings, dependencies that aren't in git)
    return { cwd, clone, gitDir, adminDir, headSha, base: base || null, branch: branchOf(pr), sourceClone: findClone(workdir, pr.repo) };
  });
}

// The requirements flow's own branch (flow.js) in a worktree the server keeps between its steps, so commits a step
// made wait there until they are pushed. branch: the flow's branch in the clone.
// pr: the flow's pull request once it is open: the worktree then follows its head (the loop pushes there), unless
// keep (the commits of the last step are still to be pushed). Without pr it starts at origin's base branch, and once
// made, startSha is where the branch left that base, even when the base moved on since. branch: its name in the clone;
// on the hosting, pr.head once the pull request is open
// Returns ws like prepareWorkspace, with startSha: the commit on the hosting the new commits build on
async function prepareFlowBranch(req, branch, pr, { workdir, home = homeNow(), keep = false }) {
  const clone = await ensureClone(req.repo, { workdir, home });
  const gitDir = path.join(clone, '.git');
  const cwd = path.join(home, 'flows', `${req.repo.replace('/', '-')}-${req.pathId || req.id}`);
  return withLock(clone, async () => {
    await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${req.base}:refs/remotes/origin/${req.base}`]);
    // Its name on the hosting is the pull request's head (the repository's pattern), in the clone docket-gits' own
    const remote = pr?.head || branch;
    if (pr) await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${remote}:refs/remotes/origin/${remote}`]);
    let startSha = (await git(['-C', clone, 'rev-parse', `refs/remotes/origin/${pr ? remote : req.base}`])).trim();
    let adminDir = fs.existsSync(cwd) ? adminDirOf(gitDir, cwd) : null;
    // Before the first push the branch's commits start where it left the base, which may have moved on the hosting since
    if (adminDir && !pr) {
      const fork = await git(['-C', clone, 'merge-base', `refs/heads/${branch}`, startSha]).catch(() => '');
      if (fork.trim()) startSha = fork.trim();
    }
    if (!adminDir) {
      fs.rmSync(cwd, { recursive: true, force: true });
      await git(['-C', clone, 'worktree', 'prune']);
      fs.mkdirSync(path.dirname(cwd), { recursive: true });
      await git(['-C', clone, 'worktree', 'add', '--quiet', '--force', '-B', branch, cwd, startSha]);
      adminDir = adminDirOf(gitDir, cwd);
    } else if (pr && !keep) {
      await git([`--git-dir=${adminDir}`, `--work-tree=${cwd}`, 'checkout', '--quiet', '--force', '-B', branch, startSha]);
      await git([`--git-dir=${adminDir}`, `--work-tree=${cwd}`, 'reset', '--quiet', '--hard', startSha]);
    }
    // As in prepareWorkspace: the link git made, whatever a run left in its place
    const dotGit = path.join(cwd, '.git');
    fs.rmSync(dotGit, { recursive: true, force: true });
    fs.writeFileSync(dotGit, `gitdir: ${adminDir}\n`);
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true });
    await writeGitConfig(home);
    fs.mkdirSync(ghDirOf(home), { recursive: true, mode: 0o700 });
    return { cwd, clone, gitDir, adminDir, headSha: startSha, startSha, base: req.base, branch, sourceClone: findClone(workdir, req.repo) };
  });
}

// Whether sha already holds origin's latest base branch (fetched first). The caller holds the clone's lock
async function holdsBaseNow(clone, base, sha) {
  await git(['-C', clone, 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  return git(['-C', clone, 'merge-base', '--is-ancestor', `refs/remotes/origin/${base}`, sha]).then(() => true, () => false);
}
const holdsBase = (clone, base, sha) => withLock(clone, () => holdsBaseNow(clone, base, sha));

// Just before the requirements flow merges (flow.js update step): origin's latest base into the flow's branch.
// ws: prepareFlowBranch at the pushed head (its startSha). Resolves to {} when that head already holds the base, else
// to { sha }, a merge commit made in the worktree (not pushed), or { conflict: [files] } with the merge undone.
// The server makes it with the workspace's commit name and email, else the user's; never signed, never with hooks.
// message: its message (the repository's commit prefix before it, commitrules.js)
async function mergeBase(ws, { message = `Merge ${ws.base} into ${ws.branch}` } = {}) {
  const who = await commitIdentity();
  return withLock(ws.clone, async () => {
    if (await holdsBaseNow(ws.clone, ws.base, ws.startSha)) return {};
    const wt = [`--git-dir=${ws.adminDir}`, `--work-tree=${ws.cwd}`];
    const opts = { cwd: ws.cwd };
    try {
      await git(['-c', `user.name=${who.name || 'docket-gits'}`, '-c', `user.email=${who.email || 'docket-gits@localhost'}`, '-c', 'commit.gpgsign=false', ...wt,
        'merge', '--no-ff', '--no-edit', '-m', message, `refs/remotes/origin/${ws.base}`], opts);
    } catch (e) {
      const files = (await git([...wt, 'diff', '--name-only', '--diff-filter=U'], opts).catch(() => '')).split('\n').filter(Boolean);
      await git([...wt, 'merge', '--abort'], opts).catch(() => {});
      if (!files.length) throw e;
      return { conflict: files };
    }
    return { sha: (await git([...wt, 'rev-parse', 'HEAD'], opts)).trim() };
  });
}

// Removes the flow's worktree once it is done (its branch stays in the clone; the runs' records are never removed)
async function removeFlowBranch(req, { home = homeNow() }) {
  const clone = path.join(home, 'repos', ...req.repo.split('/'));
  const cwd = path.join(home, 'flows', `${req.repo.replace('/', '-')}-${req.pathId || req.id}`);
  if (!fs.existsSync(path.join(clone, '.git'))) return;
  await withLock(clone, async () => {
    await git(['-C', clone, 'worktree', 'remove', '--force', cwd]).catch(() => fs.rmSync(cwd, { recursive: true, force: true }));
    await git(['-C', clone, 'worktree', 'prune']).catch(() => {});
  });
}

// The repository's test command (config repos[repo].test), the requirements flow's machine check: run by the server in
// jail.js's sandbox in the worktree, with no network but local ports when the settings let runs use them (localhost:
// a database the tests use; what a run without the sandbox reaches too) and nothing writable but the worktree, the
// package cache and its own temp folder. Its exit code decides. sandbox: { denyRead }; without it (no OS sandbox here) nothing runs,
// unless unfenced (runmode.js: no sandbox here).
// Resolves to { ok, code, output (all it printed, up to its last 64 KB: the passing tests' names are often far above
// the end, docket-gits reads them, donechecks.js), skipped }
function runTests(cwd, command, { env = process.env, extra = {}, timeoutMs = 20 * 60 * 1000, sandbox = null, unfenced = false, localhost = false, home = homeNow() } = {}) {
  if (!command || !command.trim()) return Promise.resolve({ ok: false, skipped: 'command' });
  if (!sandbox && !unfenced) return Promise.resolve({ ok: false, skipped: 'sandbox' });
  const tmp = path.join(home, 'tmp', 'tests');
  for (const dir of [tmp, path.join(home, 'cache'), ...(sandbox ? PNPM_LOCKS : [])]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = Object.fromEntries(Object.entries(agentEnv(env, { home, extra })).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_|VERTEX_|CLOUD_ML_)/.test(k) || k in extra));
  // unfenced: run it without the sandbox, as the user (runmode.js: none here), as a setup command does
  if (!sandbox) return runCommand(shellOf(command), { cwd, env: { ...base, CI: 'true', TMPDIR: tmp, TEMP: tmp, TMP: tmp }, timeoutMs, lines: Infinity });
  const [cmd, args] = jail.wrap('/bin/sh', ['-c', command], { denyRead: sandbox.denyRead, allowWrite: [cwd, path.join(home, 'cache'), tmp, ...PNPM_LOCKS], denyWrite: [path.join(cwd, '.git')], ports: localhost ? jail.localPorts() : [] });
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...base, CI: 'true', TMPDIR: tmp }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const keep = (d) => { output = (output + d).slice(-64 * 1024); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => { output += '\ntimed out'; killGroup(); }, timeoutMs);
    child.on('error', (e) => { output += e.message; });
    let code = null;
    child.on('exit', (c) => {
      code = c;
      clearTimeout(timer);
      killGroup();
    });
    child.on('close', () => resolve({ ok: code === 0, code, output: output.trim() }));
  });
}

// The environment of a setup command: a run's without what only claude needs (its API keys, cloud credentials), and
// never the variables the workspace's registry credentials are read from (sandbox.hide), even when the user's run env
// sets them. With the setup proxy (sandbox) every https request ends there, so tools trust its authority only; also
// where there is no OS sandbox (runSetup unfenced), so registry sign-in works the same
function setupEnvOf({ env = process.env, extra = {}, home = homeNow(), tmp, sandbox = null, platform = process.platform }) {
  const base = Object.fromEntries(Object.entries(agentEnv(env, { home, extra })).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_|VERTEX_|CLOUD_ML_)/.test(k) || k in extra));
  if (!sandbox) return { ...base, CI: 'true', TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  for (const k of sandbox.hide || []) delete base[k];
  const { proxy } = sandbox;
  const ca = sandbox.certFile;
  const windows = platform === 'win32';
  const shell = windows ? env.ComSpec || 'cmd.exe' : '/bin/sh';
  // CI: no terminal to answer prompts. pnpm asks before replacing a node_modules installed with another store
  // (and pnpm 10 reads its confirmModulesPurge setting from no env var or user config), then gives up
  const setupEnv = { ...base, CI: 'true', TMPDIR: tmp, ...(windows && { TEMP: tmp, TMP: tmp }), npm_config_userconfig: sandbox.userconfig,
    NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, CURL_CA_BUNDLE: ca, GIT_SSL_CAINFO: ca, REQUESTS_CA_BUNDLE: ca, PIP_CERT: ca,
    ...Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'npm_config_proxy', 'npm_config_https_proxy'].map((k) => [k, proxy])),
    NO_PROXY: '', no_proxy: '', ALL_PROXY: '', all_proxy: '',
    // Settings that name a program npm runs while installing: env outranks the pull request's .npmrc
    // (git=./x.sh would run for a git dependency even with --ignore-scripts)
    npm_config_git: !windows && fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git', npm_config_script_shell: shell, npm_config_node_options: '', npm_config_shell: shell };
  // git settings that name a program, over any repository config git finds (env outranks it)
  const gitPins = { 'core.hooksPath': '/dev/null', 'gc.auto': '0', 'core.sshCommand': 'ssh', 'core.fsmonitor': 'false', 'core.askPass': '', 'core.gitProxy': '',
    'credential.helper': '', 'protocol.ext.allow': 'never', 'diff.external': '', 'core.pager': 'cat', 'uploadpack.packObjectsHook': '' };
  return Object.assign(setupEnv, { GIT_CONFIG_COUNT: String(Object.keys(gitPins).length), GIT_CONFIG_NOSYSTEM: '1',
    ...Object.fromEntries(Object.entries(gitPins).flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) });
}

// The repository's setup command (config repos[repo].setup), run by the server in the worktree before the run.
// The command is the user's, but what it installs and how is up to the pull request (lockfile, .npmrc, install
// code), so it runs in jail.js's sandbox like a run: it can't read credentials or docket-gits' data, writes only the
// worktree, the package cache and its own temp folder, and reaches the network only through setup-proxy.js,
// which lets it read registries (adding the user's registry tokens itself) and nothing else.
// sandbox: { port, proxy (its URL with this command's secret), certFile, userconfig, denyRead, hide } from the server; without it (no OS sandbox here) the command
// is not run, and the run goes on without it. extra: the user's env vars for runs (runEnv).
// unfenced: run it without the sandbox, as the user (runmode.js: none here); still through the setup proxy when the
// server gives one, so registry credentials are added as in the sandbox
// ponytail: runs every time; pnpm/bundle are quick when installed
function runSetup(cwd, command, { env = process.env, extra = {}, timeoutMs = 10 * 60 * 1000, sandbox = null, unfenced = false, home = homeNow() } = {}) {
  if (!command || !command.trim()) return Promise.resolve({ ok: true });
  if (!sandbox && !unfenced) return Promise.resolve({ ok: true, skipped: true });
  const tmp = path.join(home, 'tmp', 'setup');
  for (const dir of [tmp, path.join(home, 'cache'), ...(sandbox && !unfenced ? PNPM_LOCKS : [])]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const setupEnv = setupEnvOf({ env, extra, home, tmp, sandbox });
  if (unfenced || !sandbox) return runCommand(shellOf(command), { cwd, env: setupEnv, timeoutMs });
  const [cmd, args] = jail.wrap('/bin/sh', ['-c', command], { denyRead: sandbox.denyRead, allowWrite: [cwd, path.join(home, 'cache'), tmp, ...PNPM_LOCKS],
    denyWrite: [path.join(cwd, '.git')], ports: [sandbox.port] });
  return runCommand({ cmd, args }, { cwd, env: setupEnv, timeoutMs });
}

// The user's shell for their setup command: cmd.exe on Windows (as Node's shell option runs it), /bin/sh elsewhere
const shellOf = (command) => (process.platform === 'win32'
  ? { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true }
  : { cmd: '/bin/sh', args: ['-c', command] });

// Runs a command to its end: { ok, code, output } with the last lines it wrote (a test run keeps them when it passes too)
// lines: how many of its last lines to give back (Infinity: all it kept)
function runCommand({ cmd, args, verbatim = false }, { cwd, env, timeoutMs, lines = 20 }) {
  const windows = process.platform === 'win32';
  return new Promise((resolve) => {
    // Its own process group, so nothing it starts in the background outlives it (on Windows, taskkill /t stops the tree)
    const child = spawn(cmd, args, { cwd, env, detached: !windows, windowsVerbatimArguments: verbatim, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const keep = (d) => { output = (output + d).slice(-64 * 1024); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const killGroup = () => {
      if (windows) return void (child.pid && execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => {}));
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => { output += '\ntimed out'; killGroup(); }, timeoutMs);
    child.on('error', (e) => { output += e.message; });
    let code = null;
    // On exit, not on close: something left in the background holds the output open
    child.on('exit', (c) => {
      code = c;
      clearTimeout(timer);
      killGroup();
    });
    child.on('close', () => {
      const tail = output.trim().split('\n').slice(-lines).join('\n');
      resolve(code === 0 ? { ok: true, code, output: tail } : { ok: false, code, output: tail || `exit ${code}` });
    });
  });
}

// Removes the worktree and docket-gits' branches of a pull request that is gone from the board
async function removeWorkspace(pr, { workdir, home = homeNow() }) {
  const clone = path.join(home, 'repos', ...pr.repo.split('/'));
  if (!fs.existsSync(path.join(clone, '.git'))) return;
  await withLock(clone, async () => {
    await git(['-C', clone, 'worktree', 'remove', '--force', worktreeOf(pr, home)]).catch(() => fs.rmSync(worktreeOf(pr, home), { recursive: true, force: true }));
    await git(['-C', clone, 'worktree', 'prune']).catch(() => {});
    const refs = (await git(['-C', clone, 'for-each-ref', '--format=%(refname)', `refs/heads/docket/pr-${pr.number}`, `refs/heads/docket/pr-${pr.number}-*`, `refs/docket/pull/${pr.number}`])).split('\n').filter(Boolean);
    for (const ref of refs) await git(['-C', clone, 'update-ref', '-d', ref]).catch(() => {});
  });
}

// An image or video a run made, to upload to its pull request: a file inside root (after links are resolved), of a
// type GitHub shows, within its size limit (MB). Its absolute path, or null. A # would be read by gh as alt text
const MEDIA_MB = { '.png': 10, '.jpg': 10, '.jpeg': 10, '.gif': 10, '.webm': 100, '.mp4': 100, '.mov': 100 };
function mediaFile(root, rel) {
  const limit = MEDIA_MB[path.extname(String(rel)).toLowerCase()];
  if (!limit || String(rel).includes('#') || path.isAbsolute(String(rel))) return null;
  try {
    const base = fs.realpathSync(root);
    const file = fs.realpathSync(path.resolve(base, String(rel)));
    if (!file.startsWith(base + path.sep)) return null;
    const st = fs.statSync(file);
    return st.isFile() && st.size > 0 && st.size <= limit * 1024 * 1024 ? file : null;
  } catch {
    return null;
  }
}

module.exports = { mediaFile, gitError, pushArgs, setupEnvOf, windowsEnv, commitIdentity, prepareFlowBranch, removeFlowBranch, mergeBase, holdsBase, runTests, HOME, shellOf, ghEnvNow, actBinOf, commitWrites, commitDenies, REGISTRIES, SECRET_PATHS, agentKeyFiles, denyPath, denyPaths, deniedPaths, PNPM_LOCKS, workspaceNote, agentEnv, runEnv, runTmpOf, agentSettings, agentToolDeny, agentArgs, ruleAbs, findClone, ensureClone, adminDirOf, prepareWorkspace, removeWorkspace, runSetup, withLock, worktreeOf, branchOf, git };
