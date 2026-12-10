'use strict';

// How runs are fenced. Where this PC has an OS sandbox (sandbox-exec on macOS, a working bubblewrap on Linux), AI
// runs, setup commands, the browser for Playwright, OpenCode and Hermes run inside it. Where it has none (Windows,
// Linux where bubblewrap can't start), they run without it, as the user: there is no mode to choose. Claude Code runs
// its commands in a sandbox of its own, which on Linux also needs socat: where that is missing, Claude runs go without
// it, as where there is none, instead of every Claude run stopping. The defense rules of docket-act (act.js: the
// pending list for others' pull requests, no merging them) are the same either way.

const fs = require('node:fs');
const path = require('node:path');
const jail = require('./jail');

// Whether this PC has the OS sandbox runs are fenced with
const sandboxHere = () => jail.available();

// Whether a program is on PATH (an executable file of that name in one of its folders)
function onPath(name, env = process.env) {
  return String(env.PATH || '').split(path.delimiter).filter(Boolean).some((dir) => {
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

// Whether Claude Code's sandbox can run here: built in on macOS; on Linux it needs bubblewrap (the one jail.js checks)
// and socat (Claude Code's docs). Asked once
let claudeOk = null;
function claudeSandboxHere({ platform = process.platform, sandbox = sandboxHere(), has = onPath } = {}) {
  const ask = () => sandbox && (platform !== 'linux' || has('socat'));
  if (arguments.length) return ask();
  if (claudeOk === null) claudeOk = ask();
  return claudeOk;
}

// Whether every run here is fenced, Claude's too: what the header's "No sandbox" mark shows
const allFencedHere = () => sandboxHere() && claudeSandboxHere();

// How a step runs: { fence } (true: inside the sandbox). agent: the run's AI; a Claude run is fenced by Claude Code's
// own sandbox (claude), every other step by jail.js's (sandbox). The workspace's settings play no part
function stepOf(_cfg, { agent = null, sandbox = sandboxHere(), claude = agent === 'claude' ? claudeSandboxHere() : sandbox } = {}) {
  return { fence: agent === 'claude' ? claude : sandbox };
}

module.exports = { sandboxHere, claudeSandboxHere, allFencedHere, onPath, stepOf };
