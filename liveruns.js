'use strict';

// The AI runs nothing else keeps track of: those started for no card (requirement flow steps, requirement checks and
// readings). A run starts detached and outlives a server that stops. The file lists each such run while it runs, with
// what a later server needs to take it up (server.js attachRun). The next server keeps the runs it can take up (a
// flow step still at that step) and stops the rest (reap): it starts their work again, and a run left going would go
// on beside the new one in the same worktree.
// A PID can be reused once its process has ended: a listed one is stopped only if its process started when the run did

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// How far apart the run's start (written when spawn returned its PID) and the process's own may be
const SAME_START_MS = 10 * 1000;

// When the process pid started (ms), or null when there is none
function startOf(pid, platform = process.platform) {
  try {
    if (platform === 'win32') {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15000 });
      const at = Date.parse(out.trim());
      return Number.isNaN(at) ? null : at;
    }
    const seconds = Number(execFileSync('ps', ['-o', 'etimes=', '-p', String(Number(pid))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    return Number.isFinite(seconds) ? Date.now() - seconds * 1000 : null;
  } catch {
    return null;
  }
}

// Stops pid and every process under it. A run leads its own process group (detached) where there are groups; on
// Windows there are none, and killing the run alone would leave its shells running
function killTree(pid, platform = process.platform) {
  if (platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(Number(pid)), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    } catch { /* already gone */ }
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

function createLiveRuns(file, { now = Date.now, start = startOf, kill = killTree } = {}) {
  const read = () => {
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(list) ? list.filter((r) => Number.isInteger(r?.pid) && r.pid > 0 && Number.isFinite(r.at)) : [];
    } catch {
      return [];
    }
  };
  const write = (list) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    // A run that started; log: its log's name, to tell runs apart when reading the file. more: what taking it up needs
    add(pid, log = '', more = {}) {
      if (!Number.isInteger(pid) || pid <= 0) return;
      write([...read().filter((r) => r.pid !== pid), { ...more, pid, at: now(), log: String(log) }]);
    },
    // A run that ended
    remove(pid) {
      const list = read();
      if (list.some((r) => r.pid === pid)) write(list.filter((r) => r.pid !== pid));
    },
    // At start, before any run: the runs an earlier server left that are still going, those keep(run) keeps listed and
    // the rest stopped. Returns { kept, stopped }
    reap(keep = () => false) {
      const left = read().filter((r) => {
        const started = start(r.pid);
        return started !== null && Math.abs(started - r.at) <= SAME_START_MS;
      });
      const kept = left.filter((r) => keep(r));
      const stopped = left.filter((r) => !kept.includes(r));
      for (const r of stopped) kill(r.pid);
      write(kept);
      return { kept, stopped };
    },
    // A run kept at start that is not taken up after all: stopped, and no longer listed
    stop(pid) {
      kill(pid);
      this.remove(pid);
    },
  };
}

module.exports = { createLiveRuns, startOf, killTree, SAME_START_MS };
