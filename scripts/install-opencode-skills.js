#!/usr/bin/env node
'use strict';

// Installs docket-gits' skills into the user's OpenCode skills folder as docket-gits-<name>: the same copies an
// OpenCode run gets (skills.js copyForHermes), with the links between the skills pointing at the installed copies.
// Earlier copies go first, so running it again after an update leaves no skill that was renamed or removed.
// `npm run install-opencode-skills -- uninstall` removes them. docket-gits' runs don't need this: each gets its own copy.

const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN, copyForHermes } = require('../skills');
const { configDir } = require('../opencode-user');

const dest = path.join(configDir(), 'skills');
fs.mkdirSync(dest, { recursive: true });
const old = fs.readdirSync(dest).filter((n) => n.startsWith(`${PLUGIN}-`));
for (const n of old) fs.rmSync(path.join(dest, n), { recursive: true, force: true });

if (process.argv[2] === 'uninstall') console.log(`Removed ${old.length} skills from ${dest}`);
else console.log(`Installed ${copyForHermes(dest).length} skills in ${dest} (as ${PLUGIN}-<name>)`);
