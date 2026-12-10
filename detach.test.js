'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startRun, readExit, extraFiles, preloads } = require('./detach');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-detach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const prepare = (dir) => {
  const logBase = path.join(dir, 'req-a-code-1');
  for (const ext of ['out', 'err']) fs.writeFileSync(`${logBase}.${ext}`, '');
  return logBase;
};

for (const free of [false, true]) {
  test(`startRun (${free ? 'outside the server\'s tree' : 'as a child'}): output to the files, and how it ended`, { timeout: 60000 }, async (t) => {
    const logBase = prepare(tmp(t));
    const run = await startRun(process.execPath, ['-e', "process.stdout.write('said');process.stderr.write('warn');process.exit(3)"], { cwd: os.tmpdir(), env: process.env, logBase, free, everyMs: 50 });
    assert.ok(run.pid > 0);
    assert.deepEqual(await run.ended, { code: 3 });
    assert.equal(fs.readFileSync(`${logBase}.out`, 'utf8'), 'said');
    assert.equal(fs.readFileSync(`${logBase}.err`, 'utf8'), 'warn');
    if (free) assert.deepEqual(readExit(logBase), { code: 3 });
    for (const f of extraFiles(logBase)) fs.rmSync(f, { force: true });
  });
}

test('startRun outside the tree: a command that is not there ends with ENOENT', { timeout: 60000 }, async (t) => {
  const logBase = prepare(tmp(t));
  const run = await startRun('docket-no-such-command', [], { cwd: os.tmpdir(), env: process.env, logBase, free: true, everyMs: 50 });
  const end = await run.ended;
  assert.equal(end.code, null);
  assert.equal(end.error, 'ENOENT');
});

test('startRun outside the tree on Windows: the run is not under this process, so stopping its tree leaves the run', { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
  const logBase = prepare(tmp(t));
  const run = await startRun(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { cwd: os.tmpdir(), env: process.env, logBase, free: true, everyMs: 50 });
  t.after(() => { try { process.kill(run.pid); } catch {} });
  const parentOf = (pid) => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`], { encoding: 'utf8', windowsHide: true }).trim());
  // The run's parent is the second launcher, whose own parent (the first launcher) has ended
  const b = parentOf(run.pid);
  assert.notEqual(b, process.pid);
  const a = parentOf(b);
  assert.notEqual(a, process.pid);
  let aAlive = true;
  try { process.kill(a, 0); } catch { aAlive = false; }
  assert.equal(aAlive, false);
  process.kill(run.pid);
  const end = await run.ended;
  assert.ok(end.code !== 0);
});

test('preloads: only the modules node loads first are passed on to the launchers', () => {
  assert.deepEqual(preloads(['--require', '/t/mock.cjs', '--watch', '--import=/t/a.mjs', '-r', 'x', '--inspect']), ['--require', '/t/mock.cjs', '--import=/t/a.mjs', '-r', 'x']);
  assert.deepEqual(preloads([]), []);
});
