'use strict';

// Starts an AI run so that it outlives the server: its output goes to its log files (logBase.out / .err) and its end
// to logBase.exit, written by the run's side, so a later server reads them all (runfollow.js takeUp).
// Elsewhere a detached run leads its own process group, which stopping the server's group doesn't reach. On Windows
// there are no groups: a process stays in the tree of the one that started it, and stopping the server's tree
// (taskkill /T, as docket does on a restart) would stop the run too. There it is started by a launcher (a) that starts
// a second one (b) detached and ends at once: b and the run are then in no tree of the server's. b waits for the run
// and writes how it ended.
//   node detach.js a <spec>   the first launcher;  node detach.js b <spec>   the second one
// spec: a JSON file (logBase.spawn.json, 0600, removed once read) with { cmd, args, cwd, out, err, pidFile, exitFile };
// the env comes down from the server through both launchers as it is.

const fs = require('node:fs');
const { spawn } = require('node:child_process');

const FILES = (logBase) => ({ out: `${logBase}.out`, err: `${logBase}.err`, pidFile: `${logBase}.pid`, exitFile: `${logBase}.exit` });

// How a run started this way ended: { code } (null when no one saw it end), or null while it is not known yet
function readExit(logBase) {
  try {
    const e = JSON.parse(fs.readFileSync(FILES(logBase).exitFile, 'utf8'));
    return { code: Number.isInteger(e.code) ? e.code : null, ...(e.error && { error: String(e.error) }) };
  } catch {
    return null;
  }
}

// The files this way of starting leaves besides the output, removed once the run's log is written
const extraFiles = (logBase) => [FILES(logBase).pidFile, FILES(logBase).exitFile, `${logBase}.spawn.json`];

// The modules the server's node loads first (--require / --import, as tests stand in for an agent with), passed on to
// both launchers so the run starts as the server would start it; no other flag (a --watch would restart a launcher)
function preloads(argv = process.execArgv) {
  const kept = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--require', '-r', '--import'].includes(a) && i + 1 < argv.length) kept.push(a, argv[++i]);
    else if (/^(--require|--import)=/.test(a)) kept.push(a);
  }
  return kept;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/**
 * Starts cmd args in cwd with env, its output appended to logBase.out and logBase.err (made by the caller).
 * Resolves to { pid, ended }: pid the run's own process, ended a promise of { code, error? } once it has ended.
 * free: start it outside the server's process tree (the default on Windows).
 */
async function startRun(cmd, args, { cwd, env, logBase, windowsHide = true, free = process.platform === 'win32', everyMs = 500 }) {
  const f = FILES(logBase);
  for (const p of [f.pidFile, f.exitFile]) fs.rmSync(p, { force: true });
  if (!free) {
    const out = fs.openSync(f.out, 'a', 0o600);
    const err = fs.openSync(f.err, 'a', 0o600);
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', out, err], detached: true, windowsHide });
    } finally {
      fs.closeSync(out);
      fs.closeSync(err);
    }
    const ended = new Promise((resolve) => {
      child.on('error', (e) => resolve({ code: null, error: e.code === 'ENOENT' ? 'ENOENT' : e.message }));
      child.on('close', (code) => resolve({ code }));
    });
    if (!child.pid) return { pid: 0, ended };
    return { pid: child.pid, ended };
  }
  const spec = `${logBase}.spawn.json`;
  fs.writeFileSync(spec, JSON.stringify({ cmd, args, cwd, out: f.out, err: f.err, pidFile: f.pidFile, exitFile: f.exitFile }), { mode: 0o600 });
  const a = spawn(process.execPath, [...preloads(), __filename, 'a', spec], { env, stdio: 'ignore', windowsHide });
  a.on('error', () => {});
  // b writes the run's PID once it started it, or how it failed to start
  let pid = 0;
  // (a run that ends at once has written both: its PID first, so the PID is read first)
  for (let waited = 0; !pid && waited < 30 * 1000; waited += everyMs) {
    try { pid = Number(fs.readFileSync(f.pidFile, 'utf8')) || 0; } catch { /* not yet */ }
    if (pid) break;
    const failed = readExit(logBase);
    if (failed) return { pid: 0, ended: Promise.resolve(failed) };
    await sleep(everyMs);
  }
  if (!pid) return { pid: 0, ended: Promise.resolve({ code: null, error: 'the run did not start' }) };
  return { pid, ended: endOf(pid, logBase, everyMs) };
}

// Resolves once the run has ended: with what b wrote, or { code: null } when b is gone too and wrote nothing
async function endOf(pid, logBase, everyMs = 1000) {
  for (let gone = 0; ; ) {
    const e = readExit(logBase);
    if (e) return e;
    // b writes right after the run ends: a few looks more before taking its silence as the end
    gone = alive(pid) ? 0 : gone + 1;
    if (gone > 10) return { code: null };
    await sleep(everyMs);
  }
}

// The launchers
function launcher(mode, spec) {
  if (mode === 'a') {
    const b = spawn(process.execPath, [...preloads(), __filename, 'b', spec], { detached: true, stdio: 'ignore', windowsHide: true });
    b.unref();
    return;
  }
  const s = JSON.parse(fs.readFileSync(spec, 'utf8'));
  fs.rmSync(spec, { force: true });
  // The first end told counts: a run that couldn't start ends with an error, then also closes with a code
  let told = false;
  const end = (e) => {
    if (told) return;
    told = true;
    try { fs.writeFileSync(s.exitFile, JSON.stringify(e), { mode: 0o600 }); } catch { /* nothing to tell it to */ }
  };
  const out = fs.openSync(s.out, 'a', 0o600);
  const err = fs.openSync(s.err, 'a', 0o600);
  let child;
  try {
    child = spawn(s.cmd, s.args, { cwd: s.cwd, env: process.env, stdio: ['ignore', out, err], windowsHide: true });
  } catch (e) {
    end({ code: null, error: e.message });
    return;
  }
  child.on('error', (e) => end({ code: null, error: e.code === 'ENOENT' ? 'ENOENT' : e.message }));
  child.on('spawn', () => fs.writeFileSync(s.pidFile, String(child.pid), { mode: 0o600 }));
  child.on('close', (code) => end({ code }));
}

if (require.main === module) launcher(process.argv[2], process.argv[3]);

module.exports = { startRun, readExit, extraFiles, endOf, preloads };
