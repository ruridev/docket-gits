'use strict';

// A workspace's run mode (settings: runMode).
// safe (the default): AI runs, setup commands, the browser for Playwright, OpenCode and Hermes run only inside an OS sandbox.
// Where there is none (Windows outside Docker, Linux where bubblewrap can't start) the steps that need it don't run
// and their cards say why; a Claude run without tools (the text of a post) needs no fence and still runs.
// easy: no sandbox. Every step runs as in safe mode, only unfenced, as the user, at the user's own risk.
// Where the sandbox works the mode is not offered: safe always applies.
// The defense rules of docket-act (act.js: the pending list for others' pull requests, no merging them) don't
// depend on the mode.

const jail = require('./jail');

const MODES = ['safe', 'easy'];

// Whether this PC has the OS sandbox runs are fenced with (sandbox-exec on macOS, a working bubblewrap on Linux)
const sandboxHere = () => jail.available();

// The mode that applies: easy only where it was chosen and there is no sandbox to use instead
const modeOf = (cfg, sandbox = sandboxHere()) => (!sandbox && cfg?.runMode === 'easy' ? 'easy' : 'safe');

// How a step runs: { fence } (true: inside the sandbox), or { blocked: 'sandboxNeeded' } when it can't run here.
// toolless: a Claude run with no tools at all, which needs no fence
function stepOf(cfg, { toolless = false, sandbox = sandboxHere() } = {}) {
  if (sandbox) return { fence: true };
  if (modeOf(cfg, sandbox) === 'easy' || toolless) return { fence: false };
  return { blocked: 'sandboxNeeded' };
}

// Why a settings change can't be saved, or null. Turning easy mode on takes the user's explicit confirmation
// (body.runModeConfirm: true, sent by the warning's checkbox); turning it off or leaving it as it is takes none
function changeError(current, body) {
  if (!body || !('runMode' in body)) return null;
  if (!MODES.includes(body.runMode)) return 'runModeInvalid';
  if (body.runMode === 'easy' && current?.runMode !== 'easy' && body.runModeConfirm !== true) return 'easyNeedsConfirm';
  return null;
}

module.exports = { MODES, sandboxHere, modeOf, stepOf, changeError };
