'use strict';

// What lets a server take up a run an earlier server started (liveruns.js, server.js attachRun): the run writes its
// output to files itself, not through the server, so it goes on when the server stops; the server follows those files
// and waits for the run's process to end, whether it started it or not.

const fs = require('node:fs');
const { readExit } = require('./detach');

// Calls onChunk with what is added to file from offset on, every everyMs, and once more when stopped. Returns
// { stop() }: the last read, after which nothing is called
function follow(file, onChunk, { offset = 0, everyMs = 1000 } = {}) {
  let at = offset;
  const read = () => {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      if (size <= at) return;
      const chunk = Buffer.alloc(size - at);
      const n = fs.readSync(fd, chunk, 0, chunk.length, at);
      at += n;
      if (n) onChunk(chunk.subarray(0, n));
    } catch { /* not there yet, or gone: the next read tries again */ } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
  const timer = setInterval(read, everyMs);
  timer.unref?.();
  return { stop: () => (clearInterval(timer), read()) };
}

// Whether a process pid is there (it may be someone else's after the run's has ended: liveruns.js checks its start)
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Resolves 'gone' once pid has ended, or 'late' at deadline (ms, 0: none) with it still running
function waitGone(pid, { deadline = 0, everyMs = 2000, isAlive = alive, now = Date.now } = {}) {
  return new Promise((resolve) => {
    const look = () => {
      if (!isAlive(pid)) return resolve('gone');
      if (deadline && now() >= deadline) return resolve('late');
      setTimeout(look, everyMs);
    };
    look();
  });
}

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

// How much of a run's output its record holds: the record is its header line, then the output as it came
function recordBytes(record) {
  const text = readText(record);
  const nl = text.indexOf('\n');
  return nl < 0 ? 0 : Buffer.byteLength(text.slice(nl + 1));
}

/**
 * Takes up a run an earlier server started: follows the rest of its output into its record, waits for it to end
 * (stopping it at its deadline), removes its run folder, and answers with outcome(stdout, stderr, code), or { late: true }.
 * code: what the run's launcher wrote of its end (detach.js), else null: no one saw it end.
 * run: { pid, logBase, record, runDir, deadline }, as the runner's onSpawn gave them. kill(pid): how to stop it.
 */
async function takeUp({ pid, logBase, record = null, runDir = null, deadline = 0 }, { outcome, kill, wait = waitGone, exitWaitMs = 500 }) {
  const out = `${logBase}.out`;
  let rec = null;
  try {
    rec = record ? fs.openSync(record, 'a', 0o600) : null;
  } catch { /* the record is for reading; the run goes on without it */ }
  // What the earlier server had put in the record is there already
  const tail = follow(out, (c) => {
    try { if (rec !== null) fs.writeSync(rec, c); } catch { /* the same */ }
  }, { offset: rec !== null ? recordBytes(record) : 0 });
  const how = await wait(pid, { deadline });
  if (how === 'late') kill(pid);
  tail.stop();
  if (rec !== null) fs.closeSync(rec);
  if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
  if (how === 'late') return { late: true };
  // The launcher writes the end right after the run's process is gone
  let end = null;
  for (let i = 0; i < 10 && !(end = readExit(logBase)); i++) await new Promise((r) => setTimeout(r, exitWaitMs));
  return outcome(readText(out), readText(`${logBase}.err`), end ? end.code : null);
}

module.exports = { follow, alive, waitGone, takeUp, readText, recordBytes };
