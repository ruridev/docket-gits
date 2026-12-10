'use strict';

// How much memory one AI run takes on this PC, measured instead of guessed.
// While runs go, every SAMPLE_MS the server lists the PC's processes once and adds up each run's process tree (the
// agent and what it started: test suites, builds, servers). When a run ends, the most its tree held is kept, the last
// KEEP of them in a file of the PC. The memory wait (localgate.js) counts a run that just started as the estimate:
// what three runs in four took at most. Until MIN_RUNS runs were measured it uses DEFAULT_GB.
// Windows counts pages processes share (libraries) once per process, so a tree there reads a little high: a run waits
// a bit sooner, never later.

const fs = require('node:fs');
const { execFile } = require('node:child_process');

const GB = 1024 ** 3;
const SAMPLE_MS = 15 * 1000;
const KEEP = 20;
const MIN_RUNS = 3;
const DEFAULT_GB = 1;

const WIN_LIST = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize }";

/** Every process as [pid, ppid, bytes in memory]; [] when the list can't be read. */
function listProcesses() {
  const win = process.platform === 'win32';
  const [cmd, args] = win
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_LIST]]
    : ['ps', ['-A', '-o', 'pid=,ppid=,rss=']];
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20 * 1000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      resolve(parseList(out, win ? 1 : 1024));
    });
  });
}

// Lines of "pid ppid size"; ps gives the size in KB, Windows in bytes
function parseList(out, unit) {
  const rows = [];
  for (const line of String(out).split('\n')) {
    const [pid, ppid, size] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isFinite(size)) rows.push([pid, ppid, size * unit]);
  }
  return rows;
}

/** The bytes pid and all its descendants hold, 0 when pid is gone. */
function treeBytes(rows, pid) {
  const children = new Map();
  const size = new Map();
  for (const [p, pp, b] of rows) {
    size.set(p, b);
    if (p !== pp) children.set(pp, [...(children.get(pp) || []), p]);
  }
  if (!size.has(pid)) return 0;
  let total = 0;
  const seen = new Set();
  for (const stack = [pid]; stack.length; ) {
    const p = stack.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    total += size.get(p) || 0;
    stack.push(...(children.get(p) || []));
  }
  return total;
}

/** The memory in GB to count for a run that just started: what three runs in four took at most, one decimal. */
function estimateOf(peaks) {
  if (peaks.length < MIN_RUNS) return DEFAULT_GB;
  const sorted = [...peaks].sort((a, b) => a - b);
  const p75 = sorted[Math.ceil(sorted.length * 0.75) - 1];
  return Math.max(0.1, Math.round(p75 * 10) / 10);
}

function readPeaks(file) {
  try {
    const peaks = JSON.parse(fs.readFileSync(file, 'utf8')).peaks;
    return Array.isArray(peaks) ? peaks.filter((n) => typeof n === 'number' && n > 0 && n < 1024).slice(-KEEP) : [];
  } catch {
    return [];
  }
}

/**
 * file: where the measured runs are kept (the PC's data folder). list(): the processes (listProcesses); every(fn, ms)
 * / stop(t): the sampling timer, replaced in tests.
 */
function createRunMemory({ file, list = listProcesses, sampleMs = SAMPLE_MS, every = setInterval, stop = clearInterval }) {
  let peaks = readPeaks(file);
  // pid of each run going -> the most its tree held so far, in bytes
  const watching = new Map();
  let timer = null;
  let busy = false;

  async function sample() {
    if (busy || !watching.size) return;
    busy = true;
    try {
      const rows = await list();
      for (const [pid, peak] of watching) {
        const now = treeBytes(rows, pid);
        if (now > peak) watching.set(pid, now);
      }
    } finally {
      busy = false;
    }
  }

  function save() {
    try {
      fs.writeFileSync(file, JSON.stringify({ peaks }), { mode: 0o600 });
    } catch (e) {
      console.error(`run memory: ${e.message}`);
    }
  }

  return {
    /** Starts measuring the run whose agent process is pid. */
    watch(pid) {
      if (!Number.isInteger(pid) || pid <= 0 || watching.has(pid)) return;
      watching.set(pid, 0);
      if (!timer) {
        timer = every(() => { sample().catch(() => {}); }, sampleMs);
        timer?.unref?.();
      }
    },
    /** The run ended: keeps the most it held. A run too short to be sampled leaves nothing. */
    done(pid) {
      if (!watching.has(pid)) return;
      const peak = watching.get(pid);
      watching.delete(pid);
      if (!watching.size && timer) {
        stop(timer);
        timer = null;
      }
      if (peak > 0) {
        peaks = [...peaks, Math.round((peak / GB) * 100) / 100].slice(-KEEP);
        save();
      }
    },
    /** GB to count for a run that just started. */
    estimateGB: () => estimateOf(peaks),
    /** How many runs the estimate comes from (0: none yet, DEFAULT_GB is used). */
    measured: () => (peaks.length >= MIN_RUNS ? peaks.length : 0),
    sample,
  };
}

module.exports = { createRunMemory, listProcesses, parseList, treeBytes, estimateOf, DEFAULT_GB, MIN_RUNS, KEEP };
