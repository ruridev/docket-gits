'use strict';

// For Docker (compose.yaml): the folders of the host the container writes to (the working directory and the agents'
// run records). A folder that doesn't exist on the host when the container starts is made by Docker, and some engines
// (Rancher Desktop on Windows, Docker Engine on Linux) make it as root, so the server, which runs as `node`, can't
// write it: runs then have no working directory and leave no record. The server says so when it starts, with the
// command that fixes it once (the owner is kept on the host). Unset (no Docker), nothing is checked.

const fs = require('node:fs');
const path = require('node:path');

// The absolute paths in a comma-separated list
const mountList = (spec) => [...new Set(String(spec || '').split(',').map((p) => p.trim()).filter((p) => p && path.isAbsolute(p)))];

// The folders this user can't write; ones that don't exist are not mounts and are left out
function unwritable(paths) {
  return paths.filter((p) => {
    try {
      fs.accessSync(p, fs.constants.W_OK);
      return false;
    } catch (e) {
      return e.code !== 'ENOENT';
    }
  });
}

function mountWarning(paths) {
  if (!paths.length) return null;
  return `These folders of your PC can't be written in the container: ${paths.join(', ')}. Docker made them as root `
    + 'because they did not exist yet. Fix it once (it stays): '
    + `docker compose exec -u root docket-gits chown node:node ${paths.join(' ')}. See docs/setup.md#windows.`;
}

// Warns when DOCKET_WRITABLE_MOUNTS names a folder that can't be written
function checkMounts(spec = process.env.DOCKET_WRITABLE_MOUNTS) {
  const warning = mountWarning(unwritable(mountList(spec)));
  if (warning) console.warn(warning);
  return warning;
}

module.exports = { mountList, unwritable, mountWarning, checkMounts };
