'use strict';

// The PC-wide gate for AI runs that use a local model (OpenCode or Hermes Agent whose provider is a model server on
// this PC: server.js usesLocalModel).
// The model server shares one PC's memory and graphics card with everything else, so however many workspaces queue
// such runs, at most `limit` of them run at once (the PC-wide settings localMax), and none starts while the PC has
// less free memory than the settings ask for (localMinFreeGB, 0: no check). Runs wait in the order they came; the
// one at the head waiting for memory looks again every so often. Claude runs never pass here: they keep the general
// limit of the run queue (maxConcurrent), and pass a gate of their own made here too: one with no limit of its own
// that only lets a run start while the PC has the free memory the settings ask for (minFreeGB).

const os = require('node:os');
const { execFile } = require('node:child_process');

const GB = 1024 ** 3;
const RECHECK_MS = 30 * 1000;
const LOCAL_AGENTS = ['hermes', 'opencode'];
// The agents that can use a local model (whether a run does is server.js usesLocalModel's)
const usesLocalModel = (agent) => LOCAL_AGENTS.includes(agent);

// Windows and Linux report the memory programs can get (os.freemem). macOS counts only pages nobody uses, which
// leaves out the cache it gives back on demand, so there vm_stat's free, inactive and speculative pages are added up
function macFree() {
  return new Promise((resolve) => {
    execFile('vm_stat', [], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(os.freemem());
      const size = Number(/page size of (\d+)/.exec(out)?.[1]) || 4096;
      const pages = (name) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1]) || 0;
      resolve((pages('free') + pages('inactive') + pages('speculative')) * size);
    });
  });
}

/** The PC's free memory in GB, one decimal. */
async function freeMemoryGB() {
  const free = process.platform === 'darwin' ? await macFree() : os.freemem();
  return Math.round((free / GB) * 10) / 10;
}

// The settings as numbers the gate can use: at least one run at a time, and no negative memory
const limitOf = (n) => Math.max(1, Math.floor(Number(n)) || 1);
const minFreeOf = (n) => Math.max(0, Number(n) || 0);

/**
 * limit(), minFreeGB(): read the PC-wide settings each time, so a change applies to the next run that waits.
 * freeGB(): the free memory now (freeMemoryGB). onChange(): called when a run gives its place back, so a queue that
 * holds runs back for the gate can look again. later(fn, ms) / cancelLater(t): the timer, replaced in tests.
 */
/**
 * kind: what a run waits for when no memory is short ({ kind, limit }). startGB: the memory a run takes in its first
 * settleMs, a number or a function read at each look (0: none; runmemory.js measures it). A run that just started hasn't taken it yet, so free memory read then still looks like before;
 * each run started that recently counts as that much more needed, so a burst of starts can't all pass one reading.
 */
function createGate({ limit, minFreeGB, freeGB = freeMemoryGB, onChange = () => {}, recheckMs = RECHECK_MS, later = setTimeout, cancelLater = clearTimeout, kind = 'local', startGB = 0, settleMs = 60 * 1000, now = Date.now }) {
  const waiting = [];
  // When each run of the last settleMs started (only kept when startGB is set)
  let started = [];
  const perStart = () => Math.max(0, Number(typeof startGB === 'function' ? startGB() : startGB) || 0);
  let active = 0;
  let busy = false;
  let again = false;
  let timer = null;
  // Why the head can't start: { kind: 'memory', free, need } while memory is short, else null
  let short = null;

  const reason = () => short || { kind, limit: limitOf(limit()) };
  // The memory not yet taken by runs that just started
  const settling = () => {
    if (!startGB) return 0;
    const t = now();
    started = started.filter((s) => t - s < settleMs);
    return Math.round(started.length * perStart() * 10) / 10;
  };

  function release() {
    active--;
    grant();
    onChange();
  }

  // Lets waiting runs in, in order, while there is room and memory. Only one pass runs at a time; a call during a pass
  // makes it look once more at the end (a run may have finished while the memory was being read)
  async function grant() {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    let granted = false;
    try {
      do {
        again = false;
        for (let i = waiting.length - 1; i >= 0; i--) {
          if (waiting[i].cancelled?.()) waiting.splice(i, 1)[0].resolve(null);
        }
        while (waiting.length && active < limitOf(limit())) {
          const min = minFreeOf(minFreeGB());
          const need = min > 0 ? Math.round((min + settling()) * 10) / 10 : 0;
          const free = need > 0 ? await freeGB() : Infinity;
          if (!waiting.length) break;
          if (free < need) {
            short = { kind: 'memory', free, need };
            if (!timer) timer = later(() => { timer = null; grant(); }, recheckMs);
            break;
          }
          short = null;
          const w = waiting.shift();
          if (w.cancelled?.()) {
            w.resolve(null);
            continue;
          }
          active++;
          granted = true;
          if (startGB) started.push(now());
          let done = false;
          w.resolve(() => {
            if (done) return;
            done = true;
            release();
          });
        }
        if (!waiting.length) short = null;
      } while (again);
    } finally {
      busy = false;
    }
    for (const w of waiting) w.onWait?.(reason());
    // A queue that held runs back while this gate had runs waiting can go on
    if (granted) onChange();
  }

  return {
    /**
     * Waits for a place. who: { ws, key } to tell which card waits (waits()); onWait(reason) is called while it waits;
     * cancelled(): true once the run is no longer wanted. Resolves to release(), to call once when the run ends, or
     * to null when the run was cancelled while it waited.
     */
    acquire({ who = null, onWait = null, cancelled = null } = {}) {
      return new Promise((resolve) => {
        waiting.push({ who, onWait, cancelled, resolve });
        grant();
      });
    },
    /**
     * A place for a run that is already running (one an earlier server started, taken up after a restart): taken at once,
     * past the limit and the memory check, since the run uses the PC either way. Returns its release.
     */
    take() {
      active++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        release();
      };
    },
    /** True when a new run would have to wait: every place taken, or runs already waiting (they go first). */
    full: () => active >= limitOf(limit()) || waiting.length > 0,
    /** Why a run waits now: { kind: 'local', limit } or { kind: 'memory', free, need }. */
    reason,
    /** The waiting runs' who, each with its reason. */
    waits: () => waiting.filter((w) => w.who && !w.cancelled?.()).map((w) => ({ ...w.who, reason: reason() })),
    get active() { return active; },
    /** Looks again now (the settings changed): a run waiting for memory or a place may start. */
    poke: () => grant(),
    /** Stops the memory timer (tests). */
    close() {
      if (timer) cancelLater(timer);
      timer = null;
    },
  };
}

module.exports = { createGate, usesLocalModel, freeMemoryGB, limitOf, minFreeOf, LOCAL_AGENTS, RECHECK_MS };
