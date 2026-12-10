'use strict';

// Workspaces: separate worlds on one PC (for example work and personal). Each has its own settings, board,
// GitHub login, runs, logs and clones; nothing is shared between them but the PC-wide settings below.
//
// data/workspaces.json         the list: { list: [{ id, name }] }
// data/app.json                PC-wide settings (APP_KEYS)
// data/workspaces/<id>/        config.json, state.json, logs/, results/, sprint-cache.json, plan-sync.json
// <home>/workspaces/<id>/      clones, worktrees, caches and gh config of its runs (the default workspace keeps
//                              <home> itself: git worktrees can't move without breaking their links)

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// The same on every workspace: the UI language, how many AI runs the PC runs at once (all of them, and those on a local
// model with the free memory one needs), how often the page refreshes, and the accepted "before you use" notice
const APP_KEYS = ['uiLang', 'maxConcurrent', 'localMax', 'localMinFreeGB', 'refreshSeconds', 'consentVersion'];
// What used to live directly under data/ and now belongs to the default workspace
const MOVED = ['config.json', 'state.json', 'sprint-cache.json', 'plan-sync.json', 'logs', 'results'];
const DEFAULT_ID = 'default';
const NAME_MAX = 40;

const registryFile = (dataDir) => path.join(dataDir, 'workspaces.json');
const appFile = (dataDir) => path.join(dataDir, 'app.json');
const dataOf = (dataDir, id) => path.join(dataDir, 'workspaces', id);
const homeOf = (home, id) => (id === DEFAULT_ID ? home : path.join(home, 'workspaces', id));

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

const pick = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k)));
const omit = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

// Moves the settings and data of a docket-gits without workspaces into the default workspace. The list is written
// last, so a start that stops midway finishes the move next time; nothing is deleted. Returns whether it ran
function migrate(dataDir, name = 'Default') {
  if (fs.existsSync(registryFile(dataDir))) return false;
  const dir = dataOf(dataDir, DEFAULT_ID);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of MOVED) {
    const from = path.join(dataDir, f);
    if (fs.existsSync(from) && !fs.existsSync(path.join(dir, f))) fs.renameSync(from, path.join(dir, f));
  }
  const configFile = path.join(dir, 'config.json');
  const config = readJson(configFile, null);
  if (config) {
    if (!fs.existsSync(appFile(dataDir))) writeJson(appFile(dataDir), pick(config, APP_KEYS));
    writeJson(configFile, omit(config, APP_KEYS));
  }
  writeJson(registryFile(dataDir), { list: [{ id: DEFAULT_ID, name }] });
  return true;
}

function list(dataDir) {
  const reg = readJson(registryFile(dataDir), null);
  const items = Array.isArray(reg?.list) ? reg.list.filter((w) => validId(w?.id) && typeof w.name === 'string') : [];
  return items.length ? items : [{ id: DEFAULT_ID, name: 'Default' }];
}

const validId = (id) => typeof id === 'string' && /^[a-z0-9]{1,12}$/.test(id);

// A name shown in the header: trimmed, one line, not empty
function cleanName(name) {
  const n = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return n && n.length <= NAME_MAX ? n : null;
}

// copyFrom: the id of a workspace whose settings the new one starts with (its board, runs and data are not copied).
// A new workspace shows review requests only from its own repositories, so it shows nothing of another on the same login.
// It starts in safe mode whatever the other's run mode (runmode.js): easy mode is turned on only by its own confirmation,
// and with no registry credentials, whatever the other's
function create(dataDir, { name, copyFrom } = {}) {
  const clean = cleanName(name);
  if (!clean) throw new Error('invalid name');
  const items = list(dataDir);
  let id;
  do id = `w${crypto.randomBytes(3).toString('hex')}`; while (items.some((w) => w.id === id));
  const dir = dataOf(dataDir, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const config = copyFrom && items.some((w) => w.id === copyFrom) ? readJson(path.join(dataOf(dataDir, copyFrom), 'config.json'), null) : null;
  // Registry credentials stay the workspace's own: a new one starts with none (and has no earlier settings to move)
  writeJson(path.join(dir, 'config.json'), { ...omit(config || {}, [...APP_KEYS, 'runMode', 'registryAuth', 'registryNotice']), registryAuth: [], setupMoved: true, reviewReposOnly: true });
  const item = { id, name: clean };
  writeJson(registryFile(dataDir), { list: [...items, item] });
  return item;
}

function rename(dataDir, id, name) {
  const clean = cleanName(name);
  if (!clean) throw new Error('invalid name');
  const items = list(dataDir);
  if (!items.some((w) => w.id === id)) throw new Error('not found');
  writeJson(registryFile(dataDir), { list: items.map((w) => (w.id === id ? { ...w, name: clean } : w)) });
}

// What a run of workspace id must not read of the others: their clones, worktrees, caches and run settings.
// The default workspace's home holds the others' folders, so for it only its own parts are named
function otherHomes(home, ids, id, port = process.env.PORT || 4649) {
  return ids.filter((other) => other !== id).flatMap((other) => (other === DEFAULT_ID
    ? ['repos', 'worktrees', 'cache', 'plugins', 'tmp', 'empty', 'setup', 'gitconfig', `gh-${port}`].map((p) => path.join(home, p))
    : [homeOf(home, other)]));
}

module.exports = { APP_KEYS, DEFAULT_ID, MOVED, migrate, list, create, rename, validId, cleanName, dataOf, homeOf, otherHomes, appFile, readJson, writeJson };
