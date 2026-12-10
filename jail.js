'use strict';

// An OS sandbox for what docket-gits itself starts on a pull request's behalf outside Claude Code's sandbox:
// the repository's setup command and the browser for Playwright. Both handle files the pull request controls,
// so they get the same fence as a run: no reading credentials or docket-gits' data, writing only where they must,
// and the network only through docket-gits (a proxy port) or loopback.
// macOS: sandbox-exec. Linux: bubblewrap, with the allowed ports bridged in by
// jail-bridge.js. Elsewhere available() is false and callers don't start what would run unfenced.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const BRIDGE = path.join(__dirname, 'jail-bridge.js');

// bwrap from the system, never from a folder on PATH a user or tool can write to first
const BWRAP = ['/usr/bin/bwrap', '/usr/local/bin/bwrap', '/bin/bwrap'].find((p) => fs.existsSync(p)) || null;

// Whether bwrap can make its namespaces here: installed is not enough where unprivileged user namespaces are off
// (Ubuntu 24.04's AppArmor restriction, some containers). Asked once
let bwrapWorks = null;
function bwrapAvailable() {
  if (bwrapWorks === null) {
    bwrapWorks = Boolean(BWRAP) && spawnSync(BWRAP, ['--unshare-all', '--die-with-parent', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--', '/bin/true'],
      { stdio: 'ignore', timeout: 10000 }).status === 0;
  }
  return bwrapWorks;
}

const available = () => (process.platform === 'darwin' ? fs.existsSync(SANDBOX_EXEC) : process.platform === 'linux' && bwrapAvailable());

// On Linux the sandbox has a network of its own: its loopback is not the host's, so only the bridged ports reach out,
// and a server inside is reached through a Unix socket (wrap's inward)
const ownLoopback = process.platform === 'linux';

// The loopback ports a fenced command may reach when the settings let runs use local ports (a database tests use):
// any on macOS; on Linux, whose sandbox has a loopback of its own and reaches only the ports bridged in, the TCP ports
// that listen on this PC's loopback (or on every address) as the command starts. A server started later is not covered
const LOOPBACK_HEX = /^(0{8}|[0-9A-F]{6}7F|0{32}|0{24}01000000|0{16}FFFF0000(0{8}|[0-9A-F]{6}7F))$/;
function localPorts({ platform = process.platform, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (platform === 'darwin') return '*';
  const ports = new Set();
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = read(file);
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const [, local, , state] = line.trim().split(/\s+/);
      const [addr, port] = String(local || '').split(':');
      if (state === '0A' && LOOPBACK_HEX.test(String(addr).toUpperCase()) && port) ports.add(parseInt(port, 16));
    }
  }
  return [...ports].sort((a, b) => a - b);
}

// Port lists put together: '*' (any loopback port) if one of them is
const mergePorts = (...lists) => (lists.includes('*') ? '*' : [...new Set(lists.flat().map(Number).filter((p) => p > 0 && p < 65536))]);

// The real path of p (the sandbox matches real paths: /tmp is /private/tmp on macOS), or of its nearest
// existing parent plus the rest, so a path made later is still covered
function real(p, home = os.homedir()) {
  let abs = path.resolve(p.startsWith('~') ? path.join(home, p.slice(1)) : p);
  let rest = '';
  for (;;) {
    try {
      return path.join(fs.realpathSync(abs), rest);
    } catch {
      const up = path.dirname(abs);
      if (up === abs) return path.join(abs, rest);
      rest = path.join(path.basename(abs), rest);
      abs = up;
    }
  }
}

// A path as an SBPL string literal
const lit = (p) => `"${String(p).replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const subpaths = (list, home) => [...new Set(list.filter(Boolean).map((p) => real(p, home)))].map((p) => `(subpath ${lit(p)})`).join(' ');

/**
 * The sandbox profile.
 * denyRead: paths (files or folders, ~ allowed) that can't be read.
 * allowWrite: the only paths that can be written (/dev is always writable: /dev/null, ttys); denyWrite: exceptions in them.
 * ports: loopback ports that may be reached, or '*' for any loopback port. sockets: Unix socket files that may be
 * reached (a run's docket-act). Nothing else on the network, not even name lookups, is reachable.
 */
function profile({ denyRead = [], allowWrite = [], denyWrite = [], ports = [], sockets = [], home = os.homedir() }) {
  const reach = [...(ports === '*' ? ['(remote ip "localhost:*")'] : ports.map((p) => `(remote ip "localhost:${Number(p)}")`)),
    ...sockets.map((p) => `(remote unix-socket (path-literal ${lit(real(p, home))}))`)];
  return [
    '(version 1)',
    '(allow default)',
    ...(denyRead.length ? [`(deny file-read* ${subpaths(denyRead, home)})`] : []),
    '(deny file-write*)',
    `(allow file-write* ${subpaths(['/dev', ...allowWrite], home)})`,
    ...(denyWrite.length ? [`(deny file-write* ${subpaths(denyWrite, home)})`] : []),
    '(deny network-outbound)',
    ...(reach.length ? [`(allow network-outbound ${reach.join(' ')})`] : []),
    // Ways to have something start outside the sandbox: opening apps and documents (open x.command runs it in
    // Terminal), Apple events to other apps, and login items
    '(deny lsopen)',
    '(deny appleevent-send)',
    // Preferences are written by cfprefsd, not by the process, so the file rules above don't cover them
    // (a Terminal profile's CommandString runs in the next Terminal window); and no signals to other processes
    '(deny user-preference-write)',
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    // ... registering an app as the handler of a link type (lsd), the pasteboard (reading a copied password, or
    // planting a command to paste), the window server and posting key events
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name "com.apple.coreservices.appleevents") (global-name "com.apple.coreservices.sharedfilelistd") (global-name-prefix "com.apple.backgroundtaskmanagement") (global-name-prefix "com.apple.lsd.") (global-name-prefix "com.apple.windowserver") (global-name-prefix "com.apple.pasteboard") (global-name "com.apple.pbs.fetch_services"))',
    '(deny hid-control)',
  ].join('\n');
}

/**
 * bwrap's arguments for the same fence (Linux): the whole system read-only, a fresh /dev and /proc; then the
 * writable paths, the read-only exceptions in them, and last the unreadable paths, so a denied path inside a
 * writable one stays denied: an empty read-only folder over a folder, /dev/null over a file (binds are nodev, so
 * opening it fails, like the macOS sandbox's denial). Own namespaces for everything: no network but its own
 * loopback, no other processes to see or signal, a new session (no typing into the caller's terminal).
 * Paths that don't exist yet are left out: one can't be mounted over, and the sandbox can create one only where it
 * may write. binds: more folders bound writable (jail-bridge.js's sockets).
 */
function bwrapArgs({ denyRead = [], allowWrite = [], denyWrite = [], home = os.homedir(), binds = [] }) {
  const reals = (list) => [...new Set(list.filter(Boolean).map((p) => real(p, home)))];
  const exists = (p) => fs.existsSync(p);
  const out = ['--unshare-all', '--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  for (const p of [...reals(allowWrite), ...binds]) {
    if (!exists(p)) fs.mkdirSync(p, { recursive: true, mode: 0o700 });
    out.push('--bind', p, p);
  }
  for (const p of reals(denyWrite).filter(exists)) out.push('--ro-bind', p, p);
  // A path inside an unreadable folder is hidden with it, and can't be mounted over: the folder is a read-only tmpfs
  // by then, where bwrap can't make the mount point
  const denied = reals(denyRead).filter(exists);
  const dirs = denied.filter((p) => fs.statSync(p).isDirectory());
  const inside = (p) => dirs.some((d) => d !== p && p.startsWith(d.endsWith(path.sep) ? d : d + path.sep));
  for (const p of denied.filter((x) => !inside(x))) {
    if (fs.statSync(p).isDirectory()) out.push('--tmpfs', p, '--remount-ro', p);
    else out.push('--ro-bind', '/dev/null', p);
  }
  return out;
}

/**
 * [command, args] that run cmd with args inside the sandbox.
 * inward (Linux only): [{ port, socket }]: a server the command starts on 127.0.0.1:<port> in the sandbox's own
 * loopback is reached from outside through the Unix socket at socket (in an allowWrite folder).
 * sockets: Unix socket files outside it may connect to. On Linux the files are in the read-only view of the system and
 * reachable from the sandbox's own network as they are; on macOS the profile lets them through.
 */
function wrap(cmd, args, opts = {}) {
  if (process.platform === 'darwin') return [SANDBOX_EXEC, ['-p', profile(opts), cmd, ...args]];
  if (opts.ports === '*') throw new Error('the Linux sandbox has its own loopback: name the ports');
  // ~ is this process's home: jail-bridge.js runs with the command's env, whose HOME is often a run's own
  const spec = { bwrap: BWRAP, fence: { denyRead: opts.denyRead, allowWrite: opts.allowWrite, denyWrite: opts.denyWrite, home: opts.home || os.homedir() },
    ports: (opts.ports || []).map(Number), inward: opts.inward || [] };
  return [process.execPath, [BRIDGE, 'outside', JSON.stringify(spec), cmd, ...args]];
}

module.exports = { available, ownLoopback, localPorts, mergePorts, profile, bwrapArgs, wrap, real, SANDBOX_EXEC, BRIDGE };
