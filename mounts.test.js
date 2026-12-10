'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mountList, unwritable, mountWarning } = require('./mounts');

test('mountList: the comma-separated absolute paths, nothing else', () => {
  assert.deepEqual(mountList(' /work, /home/node/.claude/projects ,,relative,/work'), ['/work', '/home/node/.claude/projects']);
  assert.deepEqual(mountList(''), []);
  assert.deepEqual(mountList(undefined), []);
});

const asUser = { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'POSIX permissions, not as root' };

test('unwritable: the folders this user can\'t write; missing ones are left out', asUser, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-mounts-'));
  t.after(() => {
    fs.chmodSync(path.join(dir, 'locked'), 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = path.join(dir, 'open');
  const locked = path.join(dir, 'locked');
  fs.mkdirSync(open);
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o555);
  assert.deepEqual(unwritable([open, locked, path.join(dir, 'none')]), [locked]);
});

test('mountWarning: names the folders and the one command that fixes them for good, or nothing', () => {
  assert.equal(mountWarning([]), null);
  const w = mountWarning(['/work', '/home/node/.local/share/opencode/runs/docket-gits']);
  assert.match(w, /can't be written/);
  assert.match(w, /docker compose exec -u root docket-gits chown node:node \/work \/home\/node\/\.local\/share\/opencode\/runs\/docket-gits/);
  assert.match(w, /docs\/setup\.md/);
});
