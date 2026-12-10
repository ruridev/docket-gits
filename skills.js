'use strict';

// docket-gits' own skills: skills/ in this repository, the single source of the docket-gits Claude Code plugin
// (.claude-plugin/; called /docket-gits:<name>). Each SKILL.md declares its layer and its input and output under
// metadata (layers.js): function skills (one action each; those that are a docket-act action are the same in every
// run, never copied, and disable-model-invocation keeps an AI from calling them on its own, so skills of the layers
// above follow them by reading their file, ${CLAUDE_SKILL_DIR}/../<name>/SKILL.md), module skills (function skills
// bundled) and step skills (one step of a flow, made of function and module skills). Each step of the two flows runs
// a step skill (layers.js SLOTS, setting steps): the plugin's by default, or one of the user's own that declares the
// same input and output.
// Claude runs load the plugin with --plugin-dir unless the user installed the same one; Hermes and OpenCode can't read
// Claude plugins, so their runs get a copy (copyForHermes). docket-gits never writes a skills folder on its own: "copy to
// customise" writes a new skill there only when the user asks.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PLUGIN = 'docket-gits';
const ROOT = __dirname;
const SKILLS_DIR = path.join(ROOT, 'skills');
const LAYERS = ['function', 'module', 'step'];
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
// How a skill names another of the plugin's: its file, next to its own folder
const SIBLING = /\$\{CLAUDE_SKILL_DIR\}\/\.\.\/([a-z0-9-]+)\//g;

const unquote = (v) => v.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

// Front matter (key: value lines between --- lines, one level of nesting) and the text after it
function parseFrontMatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(src));
  if (!m) return { meta: {}, body: String(src).trim() };
  const meta = {};
  let parent = null;
  for (const line of m[1].split(/\r?\n/)) {
    const nested = parent && /^\s+([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (nested) {
      meta[parent][nested[1]] = unquote(nested[2]);
      continue;
    }
    const kv = /^([\w-]+):\s*(.*?)\s*$/.exec(line);
    parent = null;
    if (!kv) continue;
    if (kv[2] === '') {
      meta[kv[1]] = {};
      parent = kv[1];
    } else meta[kv[1]] = unquote(kv[2]);
  }
  return { meta, body: m[2].trim() };
}

// What a SKILL.md's metadata declares: { layer, input, output, uses: [names] } (and command: the shell command of a
// setup skill that runs without a model, docket-gits-command), or null when it declares no layer
function declared(meta = {}) {
  const m = meta.metadata && typeof meta.metadata === 'object' ? meta.metadata : {};
  const layer = m['docket-gits-layer'];
  if (!LAYERS.includes(layer)) return null;
  const command = typeof m['docket-gits-command'] === 'string' && m['docket-gits-command'].trim() ? m['docket-gits-command'].trim() : null;
  return { layer, input: m['docket-gits-input'] || null, output: m['docket-gits-output'] || null, uses: String(m['docket-gits-uses'] || '').split(/\s+/).filter(Boolean), ...(command && { command }) };
}

// A function skill that is one docket-act action: the same in every run, never copied or replaced
const isAction = (s) => s.layer === 'function' && String(s.input).startsWith('act-');
// Skills docket-gits runs itself, without a model (the setup step and its function): an AI never calls them, and
// they can't be copied, since only docket-gits runs them
const isServerRun = (s) => s.input === 'worktree';
// Skills that can't be changed by copying: docket-act's actions and the ones docket-gits runs itself
const isFixed = (s) => isAction(s) || isServerRun(s);

// The plugin's skills: [{ name, layer, input, output, uses, description, dir }], by name
function appSkills(dir = SKILLS_DIR) {
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name)).map((d) => d.name);
  } catch {
    return [];
  }
  return names.sort().flatMap((name) => {
    try {
      const { meta } = parseFrontMatter(fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8'));
      const decl = declared(meta);
      return decl ? [{ name, ...decl, description: meta.description || '', dir: path.join(dir, name) }] : [];
    } catch {
      return [];
    }
  });
}

const pluginRef = (name) => `${PLUGIN}:${name}`;

// How a run calls a skill: /docket-gits:<name> for Claude Code (from the plugin), /docket-gits-<name> for Hermes and
// OpenCode (the copy their runs get, see copyForHermes), /<name> for the user's own
function invocation(ref, agent = 'claude') {
  if (!ref.startsWith(`${PLUGIN}:`)) return `/${ref}`;
  const name = ref.slice(PLUGIN.length + 1);
  return agent === 'hermes' || agent === 'opencode' ? `/${PLUGIN}-${name}` : `/${ref}`;
}

// ---------- The plugin in Claude Code ----------

// A hash of every SKILL.md under dir/<name>/, so an installed plugin can be told from this version of it.
// Line endings and trailing spaces don't count
function skillsHash(dir) {
  const h = crypto.createHash('sha256');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => NAME.test(n)).sort();
  } catch {
    return null;
  }
  for (const n of names) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8');
    } catch {
      continue;
    }
    h.update(`${n}\n${text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim()}\n\u0000`);
  }
  return h.digest('hex').slice(0, 16);
}

// The plugin's entry in `claude plugin list --json`, or null
function pluginIn(list) {
  if (!Array.isArray(list)) return null;
  const p = list.find((x) => typeof x?.id === 'string' && x.id.split('@')[0] === PLUGIN);
  return p ? { id: p.id, version: p.version || '', enabled: p.enabled !== false, dir: typeof p.installPath === 'string' ? p.installPath : null } : null;
}

// Whether the user installed the plugin in Claude Code, asked at most once a minute: { id, version, enabled, dir, same }
// (same: its skills are this version's) or null
let asked = null;
function claudePlugin(bin = 'claude', now = Date.now()) {
  if (asked && now - asked.at < 60 * 1000) return asked.value;
  const value = new Promise((resolve) => {
    const [cmd, args] = bin.endsWith('.js') ? [process.execPath, [bin, 'plugin', 'list', '--json']] : [bin, ['plugin', 'list', '--json']];
    execFile(cmd, args, { timeout: 30 * 1000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const p = pluginIn(JSON.parse(stdout));
        resolve(p && { ...p, same: Boolean(p.dir) && skillsHash(path.join(p.dir, 'skills')) === skillsHash(SKILLS_DIR) });
      } catch {
        resolve(null);
      }
    });
  });
  asked = { at: now, value };
  return value;
}
const forgetPlugin = () => { asked = null; };

// Where a Claude run's plugin skills come from: the installed plugin when it is on and the same as this version
// (dir: null, nothing to add), else this repository, loaded for that run only with --plugin-dir. skills: the folder
// the run reads them from (skills of the upper layers read the function skills' files there)
async function runPlugin(bin = 'claude') {
  const p = await claudePlugin(bin).catch(() => null);
  if (p?.enabled && p.same) return { dir: null, skills: path.join(p.dir, 'skills') };
  return { dir: ROOT, skills: SKILLS_DIR };
}

// ---------- Copies ----------

// A SKILL.md with another name (agents want the name to be the folder's)
const renamed = (text, name) => String(text).replace(/^(---\r?\n[\s\S]*?^)name:[^\r\n]*/m, `$1name: ${name}`);

// Copies a skill folder's regular files (no links: one could point anywhere), at most 1 MB, SKILL.md through edit
function copyFolder(from, to, edit) {
  let size = 0;
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) {
      copyFolder(src, dst);
      continue;
    }
    if (!e.isFile()) continue;
    size += fs.statSync(src).size;
    if (size > 1024 * 1024) throw new Error(`the skill ${path.basename(from)} is larger than 1 MB`);
    if (e.name === 'SKILL.md' && edit) fs.writeFileSync(dst, edit(fs.readFileSync(src, 'utf8')), { mode: 0o600 });
    else fs.copyFileSync(src, dst);
  }
}

// The plugin's skills for a Hermes run, in dest (a category folder of the run's own Hermes home, which the run can't
// write): named docket-gits-<name>, as Hermes wants one name per skill, and with the paths Claude Code fills in
// (${CLAUDE_SKILL_DIR}, $ARGUMENTS) written out, since Hermes doesn't
// linkTo: where the copies' links between skills point (the folder they will be in; dest unless they are moved there)
const copyText = (text, name, linkTo) => renamed(text, name)
  .replace(SIBLING, (_, other) => `${path.join(linkTo, `${PLUGIN}-${other}`).replaceAll('\\', '/')}/`)
  .replaceAll('$ARGUMENTS', '(given after the skill\'s name in the request)');
function copyForHermes(dest, from = SKILLS_DIR, linkTo = dest) {
  const names = [];
  for (const s of appSkills(from)) {
    const name = `${PLUGIN}-${s.name}`;
    copyFolder(s.dir, path.join(dest, name), (text) => copyText(text, name, linkTo));
    names.push(name);
  }
  return names;
}

// The user's Claude Code skills folder: CLAUDE_CONFIG_DIR, else ~/.claude
const claudeSkillsDir = (env = process.env, home = os.homedir()) => path.join(env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'), 'skills');

// Copy to customise: one of the plugin's skills of any layer, under a new name, into the user's skills folder dest (the
// plugin's files are written over when it updates; the copy is the user's). It keeps its layer, input and output, so a
// copied step skill can be picked for the same step. docket-act's action skills are fixed. The copy still follows the
// plugin's other skills, at their place in this repository. Returns its folder
function copyToCustomise(name, as, dest, from = SKILLS_DIR) {
  const skill = appSkills(from).find((s) => s.name === name);
  if (!skill) throw Object.assign(new Error(`docket-gits has no skill named ${name}`), { code: 'unknown' });
  if (isFixed(skill)) throw Object.assign(new Error(`${name} is ${isAction(skill) ? 'a docket-act action: it is the same in every run' : 'run by docket-gits itself'} and can't be changed`), { code: 'fixed' });
  if (!NAME.test(as || '') || as.startsWith(PLUGIN)) throw Object.assign(new Error(`Use lowercase letters, digits and -, and a name that does not start with ${PLUGIN}`), { code: 'name' });
  const to = path.join(dest, as);
  if (fs.existsSync(to)) throw Object.assign(new Error(`A skill named ${as} is already there`), { code: 'taken' });
  const tmp = path.join(dest, `.${as}.tmp-${crypto.randomBytes(4).toString('hex')}`);
  try {
    copyFolder(skill.dir, tmp, (text) => renamed(text, as).replace(SIBLING, (_, other) => `${path.join(from, other).replaceAll('\\', '/')}/`));
    fs.renameSync(tmp, to);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return to;
}

// ---------- Installed in the user's own OpenCode and Hermes ----------
// The user's own OpenCode and Hermes can't read the Claude Code plugin, so the settings install the copies their runs
// get (copyForHermes) there, only when the user presses the button: into OpenCode's skills folder, and into a
// docket-gits category of the Hermes home's skills folder. No config file of theirs is changed. What an install wrote is
// remembered as a hash of each copy (the record, kept in docket-gits' data), so each copy is told apart: current, an
// older version of docket-gits' (a new version is available), or edited by the user, which is never written over
// unless the user says so.

// A hash of every file under dir (paths and contents, line endings as \n), or null when there is no such folder
function folderHash(dir) {
  const h = crypto.createHash('sha256');
  const visit = (at, rel) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const file = path.join(at, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(file, name);
      else if (e.isFile()) h.update(`${name}\n${fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n')}\n\u0000`);
    }
  };
  try {
    if (!fs.statSync(dir).isDirectory()) return null;
    visit(dir, '');
  } catch {
    return null;
  }
  return h.digest('hex').slice(0, 16);
}

// Where the copies go for agent ('opencode' or 'hermes'). hermesHome: the workspace's Hermes home (hermes.js hermesHome)
function installDir(agent, { hermesHome = '', env = process.env, home = os.homedir() } = {}) {
  if (agent === 'opencode') return path.join(require('./opencode-user').configDir(env, home), 'skills');
  if (agent === 'hermes') return path.join(hermesHome, 'skills', PLUGIN);
  return null;
}

// This version's copies for dest, made in a temp folder (their links already pointing at dest); fn(tmp, names)
function withCopies(dest, fn, from = SKILLS_DIR) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${PLUGIN}-skills-`));
  try {
    return fn(tmp, copyForHermes(tmp, from, dest));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The hashes of the copies earlier versions of skill (folder skills/<skill> in this repository's git history, its last
// `limit` changes) make at dest: copies an older docket-gits installed left no record, and one of them is an old
// version, not the user's edit. Empty outside a git checkout. Kept per skill, dest and HEAD
const pastCache = new Map();
function pastHashes(skill, dest, { root = ROOT, limit = 20 } = {}) {
  const git = (...args) => require('node:child_process').execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 });
  let head;
  try {
    head = git('rev-parse', 'HEAD').trim();
  } catch {
    return [];
  }
  const key = `${skill}\0${dest}\0${head}`;
  if (pastCache.has(key)) return pastCache.get(key);
  const name = `${PLUGIN}-${skill}`;
  const hashes = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${PLUGIN}-past-`));
  try {
    const commits = git('log', `-${limit}`, '--format=%H', '--', `skills/${skill}`).split('\n').filter(Boolean);
    for (const c of commits) {
      const at = path.join(tmp, c.slice(0, 12), name);
      for (const f of git('ls-tree', '-r', '--name-only', c, '--', `skills/${skill}/`).split('\n').filter(Boolean)) {
        const rel = f.slice(`skills/${skill}/`.length);
        const text = git('show', `${c}:${f}`);
        fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
        fs.writeFileSync(path.join(at, rel), rel === 'SKILL.md' ? copyText(text, name, dest) : text);
      }
      const h = folderHash(at);
      if (h) hashes.push(h);
    }
  } catch {
    // No history to compare with: such a copy counts as edited
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  pastCache.set(key, hashes);
  return hashes;
}

// What is in dest, against this version and the record of the last install ({ [name]: hash }): { dest, skills: [{ name,
// state }] }, state: missing (not installed), current, old (as the last install wrote it, and this version differs:
// a new version; with no record, an earlier version of this repository's, pastHashes), edited (changed since docket-gits
// wrote it, or not written by it), gone (an unedited copy of a skill this version no longer has)
function statesIn(dest, tmp, names, record, past) {
  const older = (name, have) => (record[name] ? have === record[name] : past(name.slice(PLUGIN.length + 1), dest).includes(have));
  const list = names.map((name) => {
    const have = folderHash(path.join(dest, name));
    const state = !have ? 'missing' : have === folderHash(path.join(tmp, name)) ? 'current' : older(name, have) ? 'old' : 'edited';
    return { name, state };
  });
  let there = [];
  try {
    there = fs.readdirSync(dest).filter((n) => n.startsWith(`${PLUGIN}-`) && NAME.test(n) && !names.includes(n));
  } catch {}
  for (const name of there.sort()) list.push({ name, state: older(name, folderHash(path.join(dest, name))) ? 'gone' : 'edited' });
  return list;
}
// past(skill, dest): the hashes of earlier versions' copies (pastHashes; tests give their own)
function installStatus(dest, record = {}, from = SKILLS_DIR, past = pastHashes) {
  return { dest, skills: withCopies(dest, (tmp, names) => statesIn(dest, tmp, names, record, past), from) };
}

// Installs this version's copies in dest: missing ones and new versions are written, unedited copies of skills this
// version no longer has are removed, and copies the user edited are left as they are unless replaceEdited.
// Returns { record (to keep for the next status), wrote, removed, kept (the edited ones left) }
function installSkills(dest, record = {}, { replaceEdited = false, from = SKILLS_DIR, past = pastHashes } = {}) {
  return withCopies(dest, (tmp, names) => {
    fs.mkdirSync(dest, { recursive: true });
    const out = { record: {}, wrote: [], removed: [], kept: [] };
    for (const { name, state } of statesIn(dest, tmp, names, record, past)) {
      const to = path.join(dest, name);
      if (state === 'edited' && !replaceEdited) {
        out.kept.push(name);
        if (record[name]) out.record[name] = record[name];
        continue;
      }
      if (state === 'gone' || (state === 'edited' && !names.includes(name))) {
        fs.rmSync(to, { recursive: true, force: true });
        out.removed.push(name);
        continue;
      }
      if (state !== 'current') {
        fs.rmSync(to, { recursive: true, force: true });
        fs.cpSync(path.join(tmp, name), to, { recursive: true });
        out.wrote.push(name);
      }
      out.record[name] = folderHash(to);
    }
    return out;
  }, from);
}

module.exports = {
  PLUGIN, ROOT, SKILLS_DIR, LAYERS, parseFrontMatter, declared, isAction, isServerRun, isFixed, appSkills, pluginRef, invocation, skillsHash, pluginIn,
  claudePlugin, forgetPlugin, runPlugin, copyForHermes, claudeSkillsDir, copyToCustomise, folderHash, pastHashes, installDir, installStatus, installSkills,
};
