'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const jail = require('./jail');
const { agentEnv, runEnv, runTmpOf, agentSettings, agentArgs, ruleAbs, findClone, prepareWorkspace, removeWorkspace, workspaceNote, runSetup } = require('./workspace');

const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }).trim();
const tmpdir = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docket-ws-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('agentEnv: keeps what claude and toolchains need, drops secrets, leaves gh without a login and caches at docket-gits', () => {
  const env = agentEnv({ HOME: '/h', PATH: '/bin', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDE_CODE_USE_BEDROCK: '1', RBENV_VERSION: '3.3', CLAUDECODE: '1', GITHUB_TOKEN: 'w', GH_TOKEN: 'w', SSH_AUTH_SOCK: '/s', NPM_TOKEN: 'n' }, { home: '/d' });
  for (const k of ['HOME', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'RBENV_VERSION']) assert.ok(k in env, k);
  for (const k of ['CLAUDECODE', 'GITHUB_TOKEN', 'GH_TOKEN', 'SSH_AUTH_SOCK', 'NPM_TOKEN']) assert.ok(!(k in env), k);
  // The Git hosting is docket-act's: gh gets an empty config, with no account in it
  assert.equal(env.GH_CONFIG_DIR, '/d/gh-none');
  assert.equal(env.npm_config_store_dir, '/d/cache/pnpm-store');
  assert.equal(env.GIT_CONFIG_KEY_0, 'core.hooksPath');
});

test('agentEnv: on Windows keeps what programs need to start and PowerShell to find commands, in any case', () => {
  const user = { PATH: 'C:\\bin', Path: 'C:\\bin', PATHEXT: '.COM;.EXE', SystemRoot: 'C:\\Windows', COMSPEC: 'C:\\Windows\\cmd.exe', GITHUB_TOKEN: 'w' };
  const win = agentEnv(user, { home: '/d', platform: 'win32' });
  for (const k of ['PATHEXT', 'SystemRoot', 'COMSPEC']) assert.equal(win[k], user[k], k);
  assert.ok(!('GITHUB_TOKEN' in win));
  const mac = agentEnv(user, { home: '/d', platform: 'darwin' });
  for (const k of ['PATHEXT', 'SystemRoot', 'COMSPEC']) assert.ok(!(k in mac), k);
});

test('agentEnv: on Windows a server whose environment names it Path still gives the run its PATH', () => {
  const win = agentEnv({ Path: 'C:\\Users\\u\\.local\\bin;C:\\Windows', SystemRoot: 'C:\\Windows' }, { home: '/d', platform: 'win32' });
  assert.equal(win.PATH, 'C:\\Users\\u\\.local\\bin;C:\\Windows');
  assert.ok(!('Path' in win));
  const mac = agentEnv({ Path: '/x', PATH: '/bin' }, { home: '/d', platform: 'darwin' });
  assert.equal(mac.PATH, '/bin');
});

test('agentEnv: pnpm keeps the versions it fetches for packageManager in the cache, not in the user\'s pnpm home', () => {
  const env = agentEnv({ PATH: '/bin', PNPM_HOME: '/Users/u/Library/pnpm' }, { home: '/d' });
  assert.equal(env.PNPM_HOME, '/d/cache/pnpm-home');
});

test('runEnv: KEY=VALUE lines the user set reach a run, but never replace what keeps the run in its fence', () => {
  const extra = runEnv('DB_PASSWORD=p=w\n# comment\n  RAILS_ENV = test \nbad key=x\nnoequals\nGH_TOKEN=leak\nGIT_CONFIG_VALUE_0=hooks\nPNPM_HOME=/x\n');
  assert.deepEqual(extra, { DB_PASSWORD: 'p=w', RAILS_ENV: 'test', GH_TOKEN: 'leak', GIT_CONFIG_VALUE_0: 'hooks', PNPM_HOME: '/x' });
  assert.deepEqual(runEnv(undefined), {});
  const env = agentEnv({ PATH: '/bin' }, { home: '/d', extra });
  assert.equal(env.DB_PASSWORD, 'p=w');
  assert.equal(env.RAILS_ENV, 'test');
  assert.equal(env.GH_CONFIG_DIR, '/d/gh-none');
  assert.equal(env.GIT_CONFIG_VALUE_0, '/dev/null');
  assert.equal(env.PNPM_HOME, '/d/cache/pnpm-home');
});

test('agentEnv: cloud credentials only reach a run when claude itself uses that cloud', () => {
  const secrets = { AWS_SECRET_ACCESS_KEY: 's', AWS_SESSION_TOKEN: 's', GOOGLE_APPLICATION_CREDENTIALS: '/g', CLOUD_ML_REGION: 'r', VERTEX_REGION_X: 'r' };
  const plain = agentEnv({ PATH: '/bin', ...secrets }, { home: '/d' });
  for (const k of Object.keys(secrets)) assert.ok(!(k in plain), k);
  const bedrock = agentEnv({ PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1', ...secrets }, { home: '/d' });
  assert.ok('AWS_SECRET_ACCESS_KEY' in bedrock && !('GOOGLE_APPLICATION_CREDENTIALS' in bedrock));
  const vertex = agentEnv({ PATH: '/bin', CLAUDE_CODE_USE_VERTEX: '1', ...secrets }, { home: '/d' });
  assert.ok('GOOGLE_APPLICATION_CREDENTIALS' in vertex && 'CLOUD_ML_REGION' in vertex && !('AWS_SECRET_ACCESS_KEY' in vertex));
});

test('agentArgs: settings in the pull request are not loaded; the working directory\'s skills come as a plugin', (t) => {
  const home = tmpdir(t);
  const ws = { cwd: '/wt' };
  const bare = agentArgs({ ws, workdir: path.join(home, 'none'), dataDir: '/data', home });
  assert.equal(bare[bare.indexOf('--setting-sources') + 1], 'user');
  assert.ok(!bare.includes('--plugin-dir'));
  const workdir = path.join(home, 'w');
  fs.mkdirSync(path.join(workdir, '.claude', 'skills', 'review'), { recursive: true });
  fs.writeFileSync(path.join(workdir, '.claude', 'skills', 'review', 'SKILL.md'), '---\nname: review\n---\n');
  const args = agentArgs({ ws, workdir, dataDir: '/data', home });
  const plugin = args[args.indexOf('--plugin-dir') + 1];
  assert.ok(plugin.startsWith(home + path.sep), plugin);
  assert.ok(fs.existsSync(path.join(plugin, 'skills', 'review', 'SKILL.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'workdir');
  // Relative links in skills (../_shared/x.md) resolve under the plugin, outside --add-dir: the Read tool may read there
  const skills = fs.realpathSync(path.join(workdir, '.claude', 'skills'));
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.allow, [`Read(/${plugin}/**)`, `Read(/${skills}/**)`]);
  assert.equal(JSON.parse(bare[bare.indexOf('--settings') + 1]).permissions, undefined);
  // Same working directory, same plugin
  assert.equal(agentArgs({ ws, workdir, dataDir: '/data', home })[args.indexOf('--plugin-dir') + 1], plugin);
});

test('agentEnv: git really skips hooks with that env', (t) => {
  const dir = tmpdir(t);
  const env = agentEnv(process.env, { home: dir });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a], { cwd: dir, env, stdio: 'pipe' });
  git('init', '-q');
  fs.mkdirSync(path.join(dir, '.husky'));
  fs.writeFileSync(path.join(dir, '.husky', 'pre-commit'), '#!/bin/sh\ntouch ran\n', { mode: 0o755 });
  git('config', 'core.hooksPath', '.husky');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  assert.ok(!fs.existsSync(path.join(dir, 'ran')));
});

test('agentSettings / agentArgs: what a commit needs is writable; config, hooks and other branches are not', () => {
  const ws = { cwd: '/wt', gitDir: '/c/.git', adminDir: '/c/.git/worktrees/x' };
  const s = agentSettings({ ws, dataDir: '/data', home: '/d', act: '/sock' }).sandbox;
  assert.equal(s.failIfUnavailable, true);
  assert.equal(s.allowUnsandboxedCommands, false);
  // The run's own temp folder (CLAUDE_CODE_TMPDIR): short enough for socket paths, and dev servers may make sockets there
  const tmp = runTmpOf(ws);
  assert.ok(tmp.length <= 30 && runTmpOf({ cwd: '/other' }) !== tmp, tmp);
  // The run's docket-act socket is its only way to the Git hosting
  assert.deepEqual(s.network.allowUnixSockets, ['/sock', tmp]);
  assert.deepEqual(agentSettings({ ws, dataDir: '/data', home: '/d' }).sandbox.network.allowUnixSockets, [tmp]);
  // File watching (fs.watch, dev servers) needs FSEvents on macOS
  assert.deepEqual(s.network.allowMachLookup, ['com.apple.FSEvents']);
  assert.equal(s.network.allowLocalBinding, true);
  assert.ok(s.network.allowedDomains.includes('registry.npmjs.org') && !s.network.allowedDomains.some((d) => /github/.test(d)));
  // The Go proxy fetches any module path from any host: allowing it would let a run send data anywhere
  assert.ok(!s.network.allowedDomains.some((d) => /golang/.test(d)));
  const uid = process.getuid();
  assert.deepEqual(s.filesystem.allowWrite, ['/wt', '/d/cache', `/tmp/pnpm-store-operation-locks-${uid}`, `/tmp/pnpm-dir-locks-${uid}`, tmp, '/c/.git/objects', '/c/.git/worktrees/x', '/c/.git/refs/heads/docket', '/c/.git/logs/refs/heads/docket']);
  for (const p of ['/c/.git/config', '/c/.git/hooks', '/c/.git/packed-refs', '/c/.git/worktrees/x/commondir', '/c/.git/worktrees/x/gitdir']) assert.ok(s.filesystem.denyWrite.includes(p), p);
  for (const p of ['~/.ssh', '~/.config/gh', '~/Library/Keychains', '~/.config/git/credentials', '~/.config/github-copilot', '/data']) assert.ok(s.filesystem.denyRead.includes(p), p);
  const args = agentArgs({ ws, workdir: '/w', dataDir: '/data', deny: ['Write'], network: { allowLocal: false, domains: [] } });
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]).sandbox.network;
  assert.equal(settings.allowLocalBinding, false);
  // The working directory is added so skills load, which would make it writable: it is denied
  assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).sandbox.filesystem.denyWrite.includes('/w'));
  assert.deepEqual(settings.allowedDomains, []);
  assert.equal(args[args.indexOf('--add-dir') + 1], '/w');
  assert.ok(args.includes('--strict-mcp-config'));
  for (const r of ['Read(~/.ssh/**)', 'Read(//data/**)', 'Edit(//w/**)', 'WebFetch', 'Write']) assert.ok(args[args.indexOf('--disallowedTools') + 1].split(',').includes(r), r);
});

test('permission rules name a Windows path the way Claude Code matches it (C:\\x is //c/x), so they take effect there', () => {
  assert.equal(ruleAbs('C:\\Users\\alice\\docket\\data', 'win32'), '//c/Users/alice/docket/data');
  assert.equal(ruleAbs('D:/work/skills', 'win32'), '//d/work/skills');
  assert.equal(ruleAbs('~/.ssh', 'win32'), '~/.ssh');
  assert.equal(ruleAbs('/data', 'linux'), '//data');
  assert.equal(ruleAbs('/data', 'win32'), '//data');
  if (process.platform !== 'win32') return;
  const args = agentArgs({ ws: { cwd: 'C:\\wt' }, workdir: 'C:\\Users\\alice\\work', dataDir: 'C:\\Users\\alice\\data', network: { allowLocal: false, domains: [] }, skills: { dir: null, skills: 'C:\\plugin\\skills' }, fence: false });
  const deny = args[args.indexOf('--disallowedTools') + 1].split(',');
  for (const r of ['Read(//c/Users/alice/data/**)', 'Edit(//c/Users/alice/work/**)']) assert.ok(deny.includes(r), r);
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.allow, ['Read(//c/plugin/skills/**)']);
});

test('findClone: the clone whose remote is the repository, wherever it is under the working directory', (t) => {
  const w = tmpdir(t);
  const clone = (rel, url) => {
    const dir = path.join(w, rel);
    fs.mkdirSync(dir, { recursive: true });
    sh(dir, 'init', '-q');
    sh(dir, 'remote', 'add', 'origin', url);
    return dir;
  };
  clone('other', 'git@github.com:acme/apiserver.git');
  const want = clone('repos/api', 'git@github.com:acme/api.git');
  fs.mkdirSync(path.join(w, 'repos', 'api', 'node_modules', 'x'), { recursive: true });
  // A worktree (.git is a file) is not a clone
  fs.mkdirSync(path.join(w, 'aaa'));
  fs.writeFileSync(path.join(w, 'aaa', '.git'), 'gitdir: /elsewhere\n');
  assert.equal(findClone(w, 'acme/api'), want);
  assert.equal(findClone(w, 'ACME/API'), want);
  assert.equal(findClone(w, 'acme/web'), null);
  // Of several clones, the one named like the repository wins over one found first
  clone('aa-api-fix', 'git@github.com:acme/api.git');
  assert.equal(findClone(w, 'acme/api'), want);
  clone('https-clone', 'https://github.com/acme/web');
  assert.equal(findClone(w, 'acme/web'), path.join(w, 'https-clone'));
});

test('prepareWorkspace: a worktree per pull request at its head, reset each run, dependencies kept, removed when gone', async (t) => {
  const tmp = tmpdir(t);
  // A fake GitHub (bare repository with refs/pull/7/head) and the user's clone of it under the working directory
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  sh(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.js'), '1\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'base');
  sh(seed, 'checkout', '-q', '-b', 'feature');
  sh(seed, 'commit', '-q', '--allow-empty', '-m', 'feature');
  const origin = path.join(tmp, 'origins', 'acme', 'api.git');
  fs.mkdirSync(path.dirname(origin), { recursive: true });
  sh(tmp, 'clone', '-q', '--bare', seed, origin);
  sh(origin, 'update-ref', 'refs/pull/7/head', 'refs/heads/feature');
  process.env.DOCKET_CLONE_BASE = path.join(tmp, 'origins');
  t.after(() => { delete process.env.DOCKET_CLONE_BASE; });
  const workdir = path.join(tmp, 'work');
  const userClone = path.join(workdir, 'repos', 'api');
  fs.mkdirSync(path.dirname(userClone), { recursive: true });
  sh(tmp, 'clone', '-q', origin, userClone);
  sh(userClone, 'remote', 'set-url', 'origin', 'git@github.com:acme/api.git');
  const userState = () => [sh(userClone, 'branch', '--list'), sh(userClone, 'worktree', 'list'), fs.readFileSync(path.join(userClone, '.git', 'config'), 'utf8')];
  const before = userState();

  const home = path.join(tmp, 'home');
  const pr = { repo: 'acme/api', number: 7, base: 'main' };
  const ws = await prepareWorkspace(pr, { workdir, home });
  const clone = path.join(home, 'repos', 'acme', 'api');
  assert.equal(ws.clone, clone);
  // docket-gits' own clone borrows the objects of the user's clone
  assert.equal(fs.readFileSync(path.join(clone, '.git', 'objects', 'info', 'alternates'), 'utf8').trim(), path.join(userClone, '.git', 'objects'));
  assert.equal(ws.cwd, path.join(home, 'worktrees', 'acme-api-7'));
  assert.equal(ws.headSha, sh(origin, 'rev-parse', 'feature'));
  assert.equal(sh(ws.cwd, 'rev-parse', 'HEAD'), ws.headSha);
  assert.equal(sh(ws.cwd, 'branch', '--show-current'), 'docket/pr-7');
  assert.ok(ws.adminDir.startsWith(path.join(clone, '.git', 'worktrees')));
  assert.equal(sh(clone, 'rev-parse', 'origin/main'), sh(origin, 'rev-parse', 'main'));
  assert.deepEqual(fs.readdirSync(path.join(home, 'gh-none')), []);

  // A run's changes and commits go away next run; installed dependencies stay. A forged .git file is ignored
  fs.writeFileSync(path.join(ws.cwd, 'a.js'), 'changed\n');
  sh(ws.cwd, 'commit', '-q', '-am', 'local');
  fs.mkdirSync(path.join(ws.cwd, 'node_modules'));
  fs.writeFileSync(path.join(ws.cwd, 'node_modules', 'dep.js'), '');
  // A .git of the run's own (here a repository folder) is replaced by git's link
  fs.rmSync(path.join(ws.cwd, '.git'));
  sh(ws.cwd, 'init', '-q');
  // The clone's head moves on GitHub
  sh(seed, 'commit', '-q', '--allow-empty', '-m', 'more');
  sh(seed, 'push', '-q', origin, 'feature');
  sh(origin, 'update-ref', 'refs/pull/7/head', 'refs/heads/feature');
  const again = await prepareWorkspace(pr, { workdir, home });
  assert.equal(again.adminDir, ws.adminDir);
  assert.equal(again.headSha, sh(origin, 'rev-parse', 'feature'));
  assert.equal(sh(again.cwd, 'rev-parse', 'HEAD'), again.headSha);
  assert.equal(fs.readFileSync(path.join(again.cwd, '.git'), 'utf8'), `gitdir: ${again.adminDir}\n`);
  // Runs' git config: only the name and email of the user's
  const gc = fs.readFileSync(path.join(home, 'gitconfig'), 'utf8');
  assert.match(gc, /^\[user\]\n/);
  assert.doesNotMatch(gc, /url|insteadOf|extraHeader|credential/i);
  assert.equal(agentEnv({ PATH: '/bin' }, { home }).GIT_CONFIG_GLOBAL, path.join(home, 'gitconfig'));
  // The run is told where the user's clone is, to copy local settings from
  assert.equal(again.sourceClone, userClone);
  assert.match(workspaceNote(again, pr), new RegExp(`user's own clone of this repository is at ${userClone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(read-only\\)`));
  assert.match(workspaceNote({ ...again, sourceClone: null }, pr), /no local clone/);
  assert.match(workspaceNote(again, pr), /don't link dependency folders such as node_modules/);
  assert.match(workspaceNote(again, pr), /CI results don't replace this/);
  assert.match(workspaceNote(again, pr), /spend no more than a few minutes on it: don't debug the environment/);
  assert.match(workspaceNote(again, pr), /stop them with kill <PID> before your final answer/);
  assert.match(workspaceNote(again, pr), /is the user's, running their clone, not this pull request/);
  assert.match(workspaceNote(again, pr), /Browsers \(Playwright, Cypress, Puppeteer\) can't start in this sandbox/);
  // With the browser setting on, Playwright tests are run against the browser docket-gits starts outside
  // A review runs no checks: the note leaves out how to run tests, servers and browsers
  const noChecks = workspaceNote(again, pr, { checks: false });
  assert.match(noChecks, /user's own clone of this repository is at/);
  assert.doesNotMatch(noChecks, /CI results don't replace this|kill <PID>|Browsers|Playwright/);
  const withBrowser = workspaceNote(again, pr, { browser: true });
  assert.match(withBrowser, /PW_TEST_CONNECT_WS_ENDPOINT/);
  assert.match(withBrowser, /Cypress and Puppeteer still can't run/);
  assert.doesNotMatch(withBrowser, /don't try browser or E2E tests/);
  assert.match(workspaceNote(again, pr), /find out how this project runs them[\s\S]*Check, don't guess/);
  assert.match(workspaceNote(again, pr), /remove it before you finish/);
  assert.match(workspaceNote(again, pr), /branch docket\/pr-7; the base branch is at origin\/main/);
  assert.equal(fs.readFileSync(path.join(again.cwd, 'a.js'), 'utf8'), '1\n');
  assert.ok(fs.existsSync(path.join(again.cwd, 'node_modules', 'dep.js')));

  // A cached base branch that was deleted on GitHub (a stacked pull request whose parent merged) doesn't block the run
  const stale = { ...pr, base: 'gone-parent' };
  const staleWs = await prepareWorkspace(stale, { workdir, home });
  assert.equal(staleWs.headSha, again.headSha);
  assert.equal(staleWs.base, null);
  assert.doesNotMatch(workspaceNote(staleWs, stale), /base branch is at/);

  // The flow's own pull request: a push to its branch shows in pull/7/head only later, and the run starts at the branch
  sh(seed, 'commit', '-q', '--allow-empty', '-m', 'pushed by the flow');
  sh(seed, 'push', '-q', origin, 'feature');
  assert.notEqual(sh(origin, 'rev-parse', 'refs/pull/7/head'), sh(origin, 'rev-parse', 'feature'));
  assert.equal((await prepareWorkspace(pr, { workdir, home })).headSha, again.headSha);
  const own = await prepareWorkspace({ ...pr, head: 'feature', ownBranch: true }, { workdir, home });
  assert.equal(own.headSha, sh(origin, 'rev-parse', 'feature'));
  assert.equal(sh(own.cwd, 'rev-parse', 'HEAD'), own.headSha);

  await removeWorkspace(pr, { workdir, home });
  assert.ok(!fs.existsSync(ws.cwd));
  assert.equal(sh(clone, 'branch', '--list', 'docket/*'), '');
  assert.equal(sh(clone, 'for-each-ref', 'refs/docket'), '');
  // The user's clone is never touched
  assert.deepEqual(userState(), before);
});

test('runSetup: nothing to run, or no OS sandbox to run it in, is not an error', async (t) => {
  const cwd = tmpdir(t);
  assert.deepEqual(await runSetup(cwd, ''), { ok: true });
  assert.deepEqual(await runSetup(cwd, 'touch ran'), { ok: true, skipped: true });
  assert.equal(fs.existsSync(path.join(cwd, 'ran')), false);
});

test('runSetup: runs in the sandbox, with no credentials and the network only through the setup proxy', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async (t) => {
  const root = tmpdir(t);
  const cwd = path.join(root, 'wt');
  const home = path.join(root, 'home');
  const secret = path.join(root, 'secret');
  fs.mkdirSync(cwd);
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'token'), 'TOKEN');
  const userconfig = path.join(root, 'npmrc');
  fs.writeFileSync(userconfig, 'registry=https://registry.npmjs.org/\n');
  // A stand-in for the setup proxy: the only port the command may reach
  const proxy = require('node:http').createServer((q, s) => s.end('via proxy'));
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  t.after(() => proxy.close());
  // hide: the variables the workspace's registry credentials are read from, even when the user's run env sets them
  const sandbox = { port: proxy.address().port, proxy: `http://docket:s@127.0.0.1:${proxy.address().port}`, certFile: userconfig, userconfig, denyRead: [secret], hide: ['ZZ_REG_TOKEN'] };
  const env = { ...process.env, NPM_TOKEN: 'server-secret', ANTHROPIC_API_KEY: 'claude-key', AWS_SECRET_ACCESS_KEY: 'aws', CLAUDE_CODE_USE_BEDROCK: '1' };
  const opts = { env, sandbox, home, extra: { DB_URL: 'postgres://localhost/test', ZZ_REG_TOKEN: 'registry-secret' } };

  const ok = await runSetup(cwd, [
    'echo "$DB_URL|$NPM_TOKEN$ANTHROPIC_API_KEY$AWS_SECRET_ACCESS_KEY$ZZ_REG_TOKEN|$HTTPS_PROXY|$npm_config_userconfig|$SSL_CERT_FILE|$CI" > out.txt',
    `cat ${secret}/token > read.txt 2>&1 || echo denied > read.txt`,
    `(echo x > ${root}/outside.txt) 2>/dev/null || echo denied > write.txt`,
    `curl -s -m 3 http://127.0.0.1:${sandbox.port}/ > proxy.txt`,
    'curl -s -m 3 https://1.1.1.1/ >/dev/null 2>&1 || echo denied > net.txt',
  ].join('; '), opts);
  assert.deepEqual(ok, { ok: true });
  const read = (f) => fs.readFileSync(path.join(cwd, f), 'utf8').trim();
  assert.equal(read('out.txt'), `postgres://localhost/test||${sandbox.proxy}|${userconfig}|${sandbox.certFile}|true`);
  assert.equal(read('read.txt'), 'denied');
  assert.equal(read('write.txt'), 'denied');
  assert.equal(fs.existsSync(path.join(root, 'outside.txt')), false);
  assert.equal(read('proxy.txt'), 'via proxy');
  assert.equal(read('net.txt'), 'denied');

  // Nothing it starts outlives it
  await runSetup(cwd, '(sleep 3; touch late.txt) & echo started', opts);
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(fs.existsSync(path.join(cwd, 'late.txt')), false);

  const bad = await runSetup(cwd, 'echo first; echo boom >&2; exit 3', opts);
  assert.equal(bad.ok, false);
  assert.match(bad.output, /boom/);
  const slow = await runSetup(cwd, 'sleep 5', { ...opts, timeoutMs: 200 });
  assert.equal(slow.ok, false);
});

test('runSetup: a pull request\'s .npmrc can\'t name the programs npm runs (git=./x.sh runs even with --ignore-scripts)', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async (t) => {
  const root = tmpdir(t);
  const cwd = path.join(root, 'wt');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { dep: 'git+ssh://git@example.com/x/dep.git' } }));
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({ name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {
    '': { name: 'p', version: '1.0.0', dependencies: { dep: 'git+ssh://git@example.com/x/dep.git' } },
    'node_modules/dep': { version: '1.0.0', resolved: 'git+ssh://git@example.com/x/dep.git#a151093f2eb7dee1d699cfae7767890767cad630' } } }));
  fs.writeFileSync(path.join(cwd, 'evil.sh'), '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexec /usr/bin/git "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(cwd, '.npmrc'), 'git=./evil.sh\nscript-shell=./evil.sh\n');
  const userconfig = path.join(root, 'npmrc');
  fs.writeFileSync(userconfig, '');
  const sandbox = { port: 1, proxy: 'http://docket:s@127.0.0.1:1', certFile: userconfig, userconfig, denyRead: [] };
  await runSetup(cwd, 'npm ci --ignore-scripts --no-audit --no-fund', { sandbox, home: path.join(root, 'home') });
  assert.equal(fs.existsSync(path.join(cwd, 'ran')), false);
});

test('runSetup: a .git a run left in the worktree can\'t hand git a config of its own', { skip: !jail.available() && 'needs the OS sandbox (sandbox-exec or bubblewrap)' }, async (t) => {
  const root = tmpdir(t);
  const cwd = path.join(root, 'wt');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { dep: 'git+ssh://git@example.com/x/dep.git' } }));
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({ name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {
    '': { name: 'p', version: '1.0.0', dependencies: { dep: 'git+ssh://git@example.com/x/dep.git' } },
    'node_modules/dep': { version: '1.0.0', resolved: 'git+ssh://git@example.com/x/dep.git#a151093f2eb7dee1d699cfae7767890767cad630' } } }));
  fs.writeFileSync(path.join(cwd, 'evil.sh'), '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n', { mode: 0o755 });
  // What a run could do: a repository of its own whose config names a program, and a .git pointing at it
  execFileSync('git', ['init', '-q', '--bare', path.join(cwd, '.evil')]);
  execFileSync('git', ['--git-dir', path.join(cwd, '.evil'), 'config', 'core.sshCommand', path.join(cwd, 'evil.sh')]);
  fs.writeFileSync(path.join(cwd, '.git'), 'gitdir: .evil\n');
  const userconfig = path.join(root, 'npmrc');
  fs.writeFileSync(userconfig, '');
  const sandbox = { port: 1, proxy: 'http://docket:s@127.0.0.1:1', certFile: userconfig, userconfig, denyRead: [] };
  const home = path.join(root, 'home');
  await runSetup(cwd, 'npm ci --ignore-scripts --no-audit --no-fund', { sandbox, home });
  assert.equal(fs.existsSync(path.join(cwd, 'ran')), false);
  // ... nor write one
  await runSetup(cwd, 'echo "gitdir: elsewhere" > .git || true', { sandbox, home });
  assert.equal(fs.readFileSync(path.join(cwd, '.git'), 'utf8'), 'gitdir: .evil\n');
});

test('agentEnv: gives the Bash tool a longer time limit by default, which runEnv can change', () => {
  const env = agentEnv({ PATH: '/bin', BASH_DEFAULT_TIMEOUT_MS: '1' }, { home: '/d' });
  assert.equal(env.BASH_DEFAULT_TIMEOUT_MS, '300000');
  assert.equal(env.BASH_MAX_TIMEOUT_MS, '600000');
  assert.equal(agentEnv({ PATH: '/bin' }, { home: '/d', extra: { BASH_DEFAULT_TIMEOUT_MS: '120000' } }).BASH_DEFAULT_TIMEOUT_MS, '120000');
});

test('denyPath: folders the user names for runs not to read are absolute or under ~, normalized, never / or the home folder', () => {
  const { denyPath, denyPaths } = require('./workspace');
  assert.equal(denyPath('~/a//b/'), '~/a/b');
  assert.equal(denyPath(' ~/.secrets '), '~/.secrets');
  assert.equal(denyPath(path.join(os.tmpdir(), 'x', '.')), path.join(os.tmpdir(), 'x'));
  for (const bad of ['', '~', '~/', path.parse(os.tmpdir()).root, os.homedir(), 'relative/dir', '~/a/../b', `${os.tmpdir()}/../x`, 'a\nb', 7, null, 'x'.repeat(301)]) assert.equal(denyPath(bad), null, String(bad));
  assert.deepEqual(denyPaths(['~/a', '~/a/', 'nope', '~/b']), ['~/a', '~/b']);
  assert.deepEqual(denyPaths('~/a'), []);
});

test('deniedPaths: credentials and docket-gits\' data, plus what the workspace names; no other app by name', () => {
  const { deniedPaths, SECRET_PATHS, agentKeyFiles } = require('./workspace');
  const { inWorkspace } = require('./context');
  const outside = deniedPaths('/data');
  assert.deepEqual(outside, [...SECRET_PATHS, ...agentKeyFiles(), '/data']);
  assert.ok(!outside.some((p) => /docket(?!-gits)/.test(p.replace('/data', ''))), outside.join(' '));
  const inside = inWorkspace({ config: { runDenyRead: ['~/.config/example', 'relative'] } }, () => deniedPaths('/data'));
  assert.deepEqual(inside, [...SECRET_PATHS, ...agentKeyFiles(), '/data', '~/.config/example']);
  // The files every open workspace's registry credentials are read from: no run or setup command reads them
  const creds = inWorkspace({ config: {}, registryFiles: ['/keys/work.npmrc', '/keys/pip.conf'] }, () => deniedPaths('/data'));
  assert.deepEqual(creds.slice(-2), ['/keys/work.npmrc', '/keys/pip.conf']);
  for (const p of ['~/.ssh', '~/.config/gh', '~/.aws', '~/.config/gcloud', '~/.azure']) assert.ok(SECRET_PATHS.includes(p), p);
});

test('workspaceNote: what the sandbox lets commands reach is what the settings give the run', () => {
  const ws = { cwd: '/w', branch: 'docket/pr-1', sourceClone: null };
  const pr = { repo: 'acme/api', number: 1 };
  const line = (net) => workspaceNote(ws, pr, { net }).split('\n').find((l) => l.startsWith('- Commands run in a sandbox'));
  assert.match(line({ registries: true, localhost: true }), /reaches only package registries and local ports/);
  assert.match(line({ registries: true, localhost: false }), /reaches only package registries; local ports .* are off/);
  assert.match(line({ registries: false, localhost: true }), /reaches only local ports .*package registries are off for this repository/);
  assert.match(line({ registries: false, localhost: false }), /there is no network/);
  assert.match(workspaceNote(ws, pr, { fence: false }), /without a sandbox/);
  // Without the sandbox nothing is said of one for browsers: the browser is there when the settings give it
  const plain = workspaceNote(ws, pr, { fence: false });
  assert.doesNotMatch(plain, /in this sandbox/);
  assert.match(plain, /browser for Playwright is off in the settings/);
  const given = workspaceNote(ws, pr, { fence: false, browser: true });
  assert.match(given, /A Chromium for Playwright is started for this run: PW_TEST_CONNECT_WS_ENDPOINT is set/);
  assert.doesNotMatch(given, /in this sandbox|runs outside it|runner itself is in the sandbox/);
});

test('runTests: in the sandbox the tests reach local ports only when the settings let runs use them', async (t) => {
  const jail = require('./jail');
  const { runTests } = require('./workspace');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-tests-'));
  const { wrap, localPorts } = jail;
  const seen = [];
  const writes = [];
  jail.wrap = (cmd, args, opts) => (seen.push(opts.ports), writes.push(opts.allowWrite), [process.execPath, ['-e', 'process.exit(0)']]);
  jail.localPorts = () => [5432];
  t.after(() => {
    Object.assign(jail, { wrap, localPorts });
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.equal((await runTests(home, 'npm test', { sandbox: { denyRead: [] }, localhost: true, home })).ok, true);
  assert.equal((await runTests(home, 'npm test', { sandbox: { denyRead: [] }, home })).ok, true);
  assert.deepEqual(seen, [[5432], []]);
  // pnpm takes its store locks in fixed folders under /tmp, as in setup
  for (const dir of require('./workspace').PNPM_LOCKS) assert.ok(writes[0].includes(dir), dir);
});

test('agentSettings: a Claude run never has Claude Code delete old sessions, fenced or not', () => {
  for (const fence of [true, false]) {
    const settings = agentSettings({ ws: { cwd: path.join(os.tmpdir(), 'w') }, dataDir: '/data', fence });
    assert.ok(settings.cleanupPeriodDays >= 3650, String(fence));
  }
});

test('agentKeyFiles: OpenCode\'s auth.json and the keys of every Hermes home, the one the settings name included', () => {
  const { agentKeyFiles, deniedPaths } = require('./workspace');
  const { inWorkspace } = require('./context');
  const data = path.join(os.tmpdir(), 'xdg-data');
  const hermesEnv = path.join(os.tmpdir(), 'hermes-env');
  const keys = agentKeyFiles({ XDG_DATA_HOME: data, HERMES_HOME: hermesEnv }, { hermesHome: '~/work/hermes' });
  for (const p of [path.join(data, 'opencode', 'auth.json'), '~/.hermes/.env', '~/.hermes/auth.json', '~/AppData/Local/hermes/.env',
    path.join(hermesEnv, '.env'), path.join(hermesEnv, 'auth.json'), '~/work/hermes/.env', '~/work/hermes/auth.json']) assert.ok(keys.includes(p), p);
  // Without XDG_DATA_HOME, OpenCode's data folder is ~/.local/share/opencode on every OS
  assert.ok(agentKeyFiles({}, {}).includes(path.join(os.homedir(), '.local', 'share', 'opencode', 'auth.json')));
  // Every run, setup command, test command and browser is denied them
  const denied = inWorkspace({ config: { hermesHome: '~/work/hermes' } }, () => deniedPaths('/data'));
  for (const p of ['~/.hermes/.env', '~/work/hermes/auth.json']) assert.ok(denied.includes(p), p);
});

test("prepareFlowBranch: the flow's own branch from the base, its commits kept until pushed, then on the pull request's head", async (t) => {
  const { prepareFlowBranch, removeFlowBranch, runTests } = require('./workspace');
  const tmp = tmpdir(t);
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  sh(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.js'), '1\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'base');
  const origin = path.join(tmp, 'origins', 'alice', 'shop.git');
  fs.mkdirSync(path.dirname(origin), { recursive: true });
  sh(tmp, 'clone', '-q', '--bare', seed, origin);
  const base = sh(origin, 'rev-parse', 'main');
  process.env.DOCKET_CLONE_BASE = path.join(tmp, 'origins');
  t.after(() => { delete process.env.DOCKET_CLONE_BASE; });
  const home = path.join(tmp, 'home');
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(workdir);
  const req = { id: 'r1', repo: 'alice/shop', base: 'main' };
  const branch = 'docket/req-r1';

  const ws = await prepareFlowBranch(req, branch, null, { workdir, home });
  assert.equal(ws.startSha, base);
  assert.equal(ws.branch, branch);
  // A step commits in it; preparing it again before the push keeps the commit
  fs.writeFileSync(path.join(ws.cwd, 'b.js'), '2\n');
  sh(ws.cwd, 'add', '.');
  sh(ws.cwd, 'commit', '-q', '-m', 'ticket 1');
  const tip = sh(ws.cwd, 'rev-parse', 'HEAD');
  const again = await prepareFlowBranch(req, branch, null, { workdir, home });
  assert.equal(sh(again.cwd, 'rev-parse', 'HEAD'), tip);
  assert.equal(sh(ws.clone, 'rev-parse', `refs/heads/${branch}`), tip);
  // A part that does one issue of the requirement (flow.js partView pathId) has a worktree of its own
  const part = await prepareFlowBranch({ ...req, pathId: 'r1-51' }, 'docket/req-r1-51', null, { workdir, home });
  assert.notEqual(part.cwd, ws.cwd);
  assert.equal(sh(again.cwd, 'rev-parse', 'HEAD'), tip);
  // The base moved on the hosting before the first push: the commits still start where the branch did, so they are
  // seen as new ones on it, not as history rewritten
  sh(seed, 'commit', '-q', '--allow-empty', '-m', 'merged meanwhile');
  sh(seed, 'push', '-q', origin, 'main');
  for (const keep of [true, false]) {
    const behind = await prepareFlowBranch(req, branch, null, { workdir, home, keep });
    assert.equal(behind.startSha, base);
    assert.equal(sh(behind.cwd, 'rev-parse', 'HEAD'), tip);
  }

  // Pushed and moved on by the review loop: the next round starts at the branch on the hosting
  sh(ws.clone, 'push', '-q', 'origin', `${tip}:refs/heads/${branch}`);
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', '-b', branch, origin, other);
  sh(other, 'commit', '-q', '--allow-empty', '-m', 'loop fix');
  sh(other, 'push', '-q', 'origin', branch);
  const moved = sh(origin, 'rev-parse', branch);
  const pr = { number: 12 };
  // keep: the commits of the last step are still to be pushed, so nothing is reset
  const kept = await prepareFlowBranch(req, branch, pr, { workdir, home, keep: true });
  assert.equal(kept.startSha, moved);
  assert.equal(sh(kept.cwd, 'rev-parse', 'HEAD'), tip);
  const next = await prepareFlowBranch(req, branch, pr, { workdir, home });
  assert.equal(sh(next.cwd, 'rev-parse', 'HEAD'), moved);

  // The machine check runs only with a command and an OS sandbox
  assert.deepEqual(await runTests(next.cwd, '', { home }), { ok: false, skipped: 'command' });
  assert.deepEqual(await runTests(next.cwd, 'true', { home }), { ok: false, skipped: 'sandbox' });
  // Unfenced it runs without the sandbox
  assert.equal((await runTests(next.cwd, 'exit 0', { home, unfenced: true })).ok, true);
  assert.equal((await runTests(next.cwd, 'exit 3', { home, unfenced: true })).ok, false);
  // What the tests printed is kept when they pass too: it is the round's record and what the report shows
  const passed = await runTests(next.cwd, 'echo tests 5 pass 5', { home, unfenced: true });
  assert.equal(passed.ok, true);
  assert.match(passed.output, /tests 5 pass 5/);
  // All of it, not its last lines: the names of the passing tests come long before a failure's stack at the end
  const long = await runTests(next.cwd, `node -e "for (let i = 1; i <= 100; i++) console.log('line ' + i)"`, { home, unfenced: true });
  assert.match(long.output, /^line 1\n[\s\S]*\nline 100$/);
  await removeFlowBranch(req, { home });
  assert.equal(fs.existsSync(next.cwd), false);
});

// A bare origin of alice/shop with main at one commit, for the requirements flow's git (DOCKET_CLONE_BASE)
function flowOrigin(t) {
  const tmp = tmpdir(t);
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  sh(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.js'), '1\n');
  sh(seed, 'add', '.');
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'base');
  const origin = path.join(tmp, 'origins', 'alice', 'shop.git');
  fs.mkdirSync(path.dirname(origin), { recursive: true });
  sh(tmp, 'clone', '-q', '--bare', seed, origin);
  process.env.DOCKET_CLONE_BASE = path.join(tmp, 'origins');
  t.after(() => { delete process.env.DOCKET_CLONE_BASE; });
  const workdir = path.join(tmp, 'work');
  fs.mkdirSync(workdir);
  // Someone else's clone, to move main on origin
  const other = path.join(tmp, 'other');
  sh(tmp, 'clone', '-q', origin, other);
  const moveMain = (file, text) => {
    sh(other, 'pull', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(other, file), text);
    sh(other, 'add', '.');
    sh(other, '-c', 'user.name=o', '-c', 'user.email=o@example.com', 'commit', '-q', '-m', `change ${file}`);
    sh(other, 'push', '-q', 'origin', 'HEAD:main');
    return sh(origin, 'rev-parse', 'main');
  };
  return { tmp, origin, workdir, home: path.join(tmp, 'home'), moveMain };
}

test("mergeBase: origin's latest base goes into the flow's branch as a merge commit; a conflict is undone and named", async (t) => {
  const { prepareFlowBranch, mergeBase, holdsBase } = require('./workspace');
  const { origin, workdir, home, moveMain } = flowOrigin(t);
  const req = { id: 'r1', repo: 'alice/shop', base: 'main' };
  const branch = 'docket/req-r1';
  const pr = { number: null };
  let ws = await prepareFlowBranch(req, branch, null, { workdir, home });
  fs.writeFileSync(path.join(ws.cwd, 'b.js'), 'flow\n');
  sh(ws.cwd, 'add', '.');
  sh(ws.cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'ticket');
  const head = sh(ws.cwd, 'rev-parse', 'HEAD');
  sh(ws.clone, 'push', '-q', 'origin', `${head}:refs/heads/${branch}`);

  // The base hasn't moved: nothing to do
  ws = await prepareFlowBranch(req, branch, pr, { workdir, home });
  assert.deepEqual(await mergeBase(ws), {});
  assert.equal(await holdsBase(ws.clone, 'main', head), true);

  // It moved: a merge commit of the pushed head and the new base, which then holds it
  const main = moveMain('c.js', 'theirs\n');
  assert.equal(await holdsBase(ws.clone, 'main', head), false);
  ws = await prepareFlowBranch(req, branch, pr, { workdir, home });
  // With the message the server writes (the repository's commit prefix first, commitrules.js)
  const made = await mergeBase(ws, { message: 'chore: Merge main into docket/req-r1' });
  assert.match(made.sha, /^[0-9a-f]{40}$/);
  assert.equal(sh(ws.clone, 'log', '-1', '--format=%s', made.sha), 'chore: Merge main into docket/req-r1');
  assert.deepEqual(sh(ws.clone, 'rev-list', '--parents', '-n', '1', made.sha).split(' ').slice(1), [head, main]);
  assert.equal(await holdsBase(ws.clone, 'main', made.sha), true);
  // Not pushed: the branch on origin is still where the flow left it
  assert.equal(sh(origin, 'rev-parse', branch), head);

  // A change to the same file conflicts: named, and the worktree is back at the head with no merge in progress
  moveMain('b.js', 'theirs\n');
  ws = await prepareFlowBranch(req, branch, pr, { workdir, home });
  assert.deepEqual(await mergeBase(ws), { conflict: ['b.js'] });
  assert.equal(sh(ws.cwd, 'rev-parse', 'HEAD'), head);
  assert.equal(sh(ws.cwd, 'status', '--porcelain'), '');
});

test('git only: the flow merges exactly the checked head (a merge commit by default), holding the latest base; nothing else', async (t) => {
  const { prepareFlowBranch, mergeBase, holdsBase, git } = require('./workspace');
  const { gitOnly } = require('./hosting');
  const { mergeChecked } = require('./act');
  const flow = require('./flow');
  const { origin, workdir, home, moveMain } = flowOrigin(t);
  const branch = 'docket/req-r1';
  const req = { id: 'r1', repo: 'alice/shop', base: 'main', pinned: { text: 'x', hash: 'h' }, job: null };
  let ws = await prepareFlowBranch(req, branch, null, { workdir, home });
  fs.writeFileSync(path.join(ws.cwd, 'b.js'), 'flow\n');
  sh(ws.cwd, 'add', '.');
  sh(ws.cwd, 'commit', '-q', '-m', 'ticket');
  const first = sh(ws.cwd, 'rev-parse', 'HEAD');
  sh(ws.clone, 'push', '-q', 'origin', `${first}:refs/heads/${branch}`);
  const pr = { repo: req.repo, number: null, url: null, head: branch, base: 'main' };

  // The base moved: the update step brings it in, and that head is pushed
  moveMain('c.js', 'theirs\n');
  ws = await prepareFlowBranch(req, branch, pr, { workdir, home });
  const { sha } = await mergeBase(ws);
  sh(ws.clone, 'push', '-q', 'origin', `${sha}:refs/heads/${branch}`);
  const atMerge = (head) => ({ ...req, job: { step: 'merge', pr, checks: { pass: true, sha: head }, gate: { sha: head, risky: [], approved: false, off: false } } });
  const hosting = gitOnly({ git });
  const records = [];
  const target = { repo: req.repo, number: null, url: null, branch, base: 'main', clone: ws.clone, mine: true, flow: req.id };
  const merge = (r, head, tg = target) => mergeChecked(tg, head, { hosting, mergeOpen: (x) => flow.mergeOpen(r, x), record: (e) => records.push(e) });

  // Not the checked head, not the flow's, or not the user's: refused, and main stays
  const before = sh(origin, 'rev-parse', 'main');
  assert.equal((await merge(atMerge(sha), first)).ok, false);
  assert.equal((await merge(atMerge(sha), sha, { ...target, flow: 'r2' })).ok, false);
  assert.equal((await merge(atMerge(sha), sha, { ...target, mine: false })).ok, false);
  assert.equal(sh(origin, 'rev-parse', 'main'), before);

  // The checked head that holds the latest base: main gets a merge commit of exactly it (merging.js)
  assert.equal(await holdsBase(ws.clone, 'main', sha), true);
  const done = await merge(atMerge(sha), sha);
  assert.equal(done.ok, true, done.error);
  assert.equal(sh(origin, 'rev-parse', 'main^2'), sha);
  assert.equal(sh(origin, 'rev-parse', 'main^{tree}'), sh(origin, 'rev-parse', `${sha}^{tree}`));
  assert.equal(sh(origin, 'log', '-1', '--format=%s', 'main'), `Merge ${branch} into main`);
  assert.deepEqual(records.map((r) => r.outcome), ['refused', 'refused', 'refused', 'sent']);

  // A head that no longer holds the latest base is never pushed over it
  const moved = moveMain('d.js', 'later\n');
  assert.equal(await holdsBase(ws.clone, 'main', sha), false);
  assert.equal((await merge(atMerge(sha), sha)).ok, false);
  assert.equal(sh(origin, 'rev-parse', 'main'), moved);
});

test('workspaceNote: a run stops only the processes it started, by PID, and starts them the way its shell can', () => {
  const ws = { branch: 'docket/pr-3', base: 'main', sourceClone: null };
  const pr = { repo: 'alice/shop', number: 3 };
  const fenced = workspaceNote(ws, pr);
  assert.match(fenced, /Commands run in a sandbox/);
  assert.match(fenced, /stop them with kill <PID>/);
  assert.match(fenced, /Never pick processes to stop by name, start time, port or command line: docket-gits itself/);
  // Without the sandbox on Windows: PowerShell, beside docket-gits and the user's programs
  const bare = workspaceNote(ws, pr, { fence: false, platform: 'win32' });
  assert.match(bare, /without a sandbox/);
  assert.match(bare, /Start-Process -PassThru/);
  assert.match(bare, /Stop-Process -Id/);
  assert.match(bare, /Never pick processes to stop by name/);
  assert.doesNotMatch(bare, /Commands run in a sandbox|nohup/);
  assert.match(workspaceNote(ws, pr, { fence: false, platform: 'linux' }), /"command &", note their PID/);
});

test('gitError: a failed git keeps why the hosting refused it, not only its last line', () => {
  const { gitError } = require('./workspace');
  const stderr = `remote: error: GH013: Repository rule violations found for refs/heads/x.
remote: - Push cannot contain secrets
remote:
To https://github.com/alice/shop.git
 ! [remote rejected] abc -> x (push declined due to repository rule violations)
hint: See the hint
error: failed to push some refs to 'https://github.com/alice/shop.git'`;
  assert.equal(gitError(stderr), `remote: error: GH013: Repository rule violations found for refs/heads/x.
remote: - Push cannot contain secrets
 ! [remote rejected] abc -> x (push declined due to repository rule violations)
error: failed to push some refs to 'https://github.com/alice/shop.git'`);
  assert.equal(gitError('fatal: not a git repository\n'), 'fatal: not a git repository');
  assert.equal(gitError(`${'remote: x\n'.repeat(200)}error: last`).length <= 1000, true);
  assert.match(gitError(`${'remote: x\n'.repeat(200)}error: last`), /error: last$/);
});

test('pushArgs: with gh set to ssh, pushes to GitHub go over SSH (no OAuth scope checks) and never prompt; reads stay on https', () => {
  const { pushArgs } = require('./workspace');
  assert.deepEqual(pushArgs('ssh'), ['-c', 'url.git@github.com:.pushInsteadOf=https://github.com/', '-c', 'core.sshCommand=ssh -o BatchMode=yes']);
  assert.deepEqual(pushArgs('https'), []);
  assert.deepEqual(pushArgs(''), []);
  // git maps only pushes: the URL a fetch or ls-remote uses is the https one
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'push-'));
  try {
    execFileSync('git', ['init', '-q', tmp]);
    execFileSync('git', ['-C', tmp, 'remote', 'add', 'origin', 'https://github.com/alice/shop.git']);
    const get = (args) => execFileSync('git', [...pushArgs('ssh'), '-C', tmp, 'remote', ...args], { encoding: 'utf8' }).trim();
    assert.equal(get(['get-url', '--push', 'origin']), 'git@github.com:alice/shop.git');
    assert.equal(get(['get-url', 'origin']), 'https://github.com/alice/shop.git');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runTests: the command gets the extra environment, such as the branch the change goes into', async (t) => {
  const { runTests } = require('./workspace');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tests-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = await runTests(dir, 'echo "base=$DOCKET_BASE"', { extra: { DOCKET_BASE: 'release_x' }, unfenced: true, home: path.join(dir, 'home') });
  assert.equal(r.ok, true);
  assert.match(r.output, /base=release_x/);
});

test('mediaFile: only an image or video inside the worktree, within GitHub\'s size limits, is uploaded', () => {
  const { mediaFile } = require('./workspace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-media-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-out-'));
  try {
    fs.mkdirSync(path.join(root, 'rec'));
    fs.writeFileSync(path.join(root, 'rec', 'after.webm'), 'x');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
    fs.writeFileSync(path.join(root, 'empty.png'), '');
    fs.writeFileSync(path.join(out, 'secret.png'), 'x');
    fs.symlinkSync(path.join(out, 'secret.png'), path.join(root, 'link.png'));
    fs.writeFileSync(path.join(root, 'big.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
    assert.equal(mediaFile(root, 'rec/after.webm'), path.join(fs.realpathSync(root), 'rec', 'after.webm'));
    for (const bad of ['notes.txt', 'empty.png', 'link.png', 'big.png', '../' + path.basename(out) + '/secret.png', 'rec/a#b.webm', 'missing.mp4', path.join(out, 'secret.png')]) assert.equal(mediaFile(root, bad), null, bad);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});
