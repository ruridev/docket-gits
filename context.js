'use strict';

// The workspace the current request, run or timer belongs to. Each workspace is a world of its own (settings,
// board, GitHub login, clones), and the server serves all of them at once: everything started for a workspace
// runs inside inWorkspace(w, ...), and Node carries that through awaits, timers and child process callbacks.
// Outside any workspace (tests, start-up) current() is null and callers fall back to their defaults

const { AsyncLocalStorage } = require('node:async_hooks');

const store = new AsyncLocalStorage();

const current = () => store.getStore() || null;
const inWorkspace = (w, fn) => store.run(w, fn);
// For what all workspaces share (the browser gateway), so it isn't set up with one workspace's view
const outsideWorkspace = (fn) => store.exit(fn);

module.exports = { current, inWorkspace, outsideWorkspace };
