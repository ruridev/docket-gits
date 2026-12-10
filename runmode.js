'use strict';

// How runs are fenced. Where this PC has an OS sandbox (sandbox-exec on macOS, a working bubblewrap on Linux, or
// Linux in Docker), AI runs, setup commands, the browser for Playwright, OpenCode and Hermes run inside it. Where it
// has none (Windows outside Docker, Linux where bubblewrap can't start), they run without it, as the user: there is
// no mode to choose. The defense rules of docket-act (act.js: the pending list for others' pull requests, no merging
// them) are the same either way.

const jail = require('./jail');

// Whether this PC has the OS sandbox runs are fenced with
const sandboxHere = () => jail.available();

// How a step runs: { fence } (true: inside the sandbox). The workspace's settings play no part
function stepOf(_cfg, { sandbox = sandboxHere() } = {}) {
  return { fence: sandbox };
}

module.exports = { sandboxHere, stepOf };
