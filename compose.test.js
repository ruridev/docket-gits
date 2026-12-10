'use strict';

// compose.yaml and its setup notes: what the container gets from the host when nothing is set
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const compose = fs.readFileSync(path.join(__dirname, 'compose.yaml'), 'utf8');
const setup = fs.readFileSync(path.join(__dirname, 'docs', 'setup.md'), 'utf8');
// The host side of each volume line that mounts into the container's Hermes home
const hermesMounts = () => compose.split('\n').filter((l) => /:\/home\/node\/\.hermes\//.test(l)).map((l) => l.replace(/^\s*-\s*/, '').split(':/home/node/')[0]);

test('compose.yaml: the Hermes home is DOCKET_GITS_HERMES_HOME, else Hermes\' own ~/.hermes, never a Windows folder under $HOME', () => {
  const mounts = hermesMounts();
  assert.equal(mounts.length, 2);
  for (const m of mounts) {
    assert.match(m, /^\$\{DOCKET_GITS_HERMES_HOME:-\$\{HOME:-\$\{USERPROFILE\}\}\/\.hermes\}\//, m);
    assert.doesNotMatch(m, /AppData|LOCALAPPDATA/, m);
  }
  // Windows users are told how to name theirs
  assert.match(setup, /DOCKET_GITS_HERMES_HOME=\$env:LOCALAPPDATA\\hermes"/);
});

test('compose.yaml and setup: any Docker engine with Compose v2; the host\'s name in the container is checked, not assumed', () => {
  assert.doesNotMatch(setup, /You need \[Docker Desktop\]/);
  assert.match(setup, /Docker engine with Compose v2/);
  assert.match(setup, /getent hosts host\.docker\.internal/);
  assert.match(compose, /getent hosts host\.docker\.internal/);
  // An engine with another name for the host can say so
  assert.match(compose, /DOCKET_RELAY_HOST: \$\{DOCKET_RELAY_HOST:-host\.docker\.internal\}/);
});
