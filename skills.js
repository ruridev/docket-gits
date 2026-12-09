'use strict';

// docket-gits' own skills: skills/ in this repository, the single source of the docket-gits Claude Code plugin
// (.claude-plugin/; called /docket-gits:<name>). Three kinds, set in each SKILL.md (metadata: docket-gits-kind):
//   - action: one docket-act action (read the pull request, comment, line comment, reply, push, merge). The same in
//     every run and never replaced. disable-model-invocation keeps an AI from calling one on its own (the Skill tool
//     refuses it), so composite skills follow an action skill by reading its file (${CLAUDE_SKILL_DIR}/../<name>/SKILL.md);
//   - judgment: review, fix one finding, write a report. A role can use the user's own skill instead, but its answer
//     must keep the judgment's shape (CONTRACTS): a run whose answer doesn't is stopped and the user told why;
//   - composite: judgments and actions in order or in a loop (address comments, self-review until clean, ...).
//     The AI follows it inside the run; docket-gits keeps only the outer limits (turns, time).
// Runs pick a skill per role (ROLES, setting roles): the plugin's by default, or one of the user's skills.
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
const KINDS = ['action', 'judgment', 'composite'];
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
// How a skill names another of the plugin's: its file, next to its own folder
const SIBLING = /\$\{CLAUDE_SKILL_DIR\}\/\.\.\/([a-z0-9-]+)\//g;

// Roles: what a run is for, the plugin's skill it uses unless the settings pick another, and the answer it must give
const ROLES = {
  // Review of someone else's pull request, and self-review of the user's own: findings for the board
  review: { skill: 'review', output: 'findings' },
  selfReview: { skill: 'review', output: 'findings' },
  // Review comments on the user's own pull request: a plan first, then the approved plan carried out
  fix: { skill: 'address-comments', output: 'fix-plan' },
  // Fixing the self-review findings the user agreed with
  selfFix: { skill: 'fix-finding', output: null },
  // The requirements flow (flow.js): the checks on a requirement before it starts (questions for its author), the
  // plan and its tickets, the code, the loop of self-review and fixes on the flow's own pull request, and the report
  check: { skill: 'check-requirement', output: 'requirement-check' },
  plan: { skill: 'plan', output: 'plan' },
  code: { skill: 'implement', output: 'code' },
  loop: { skill: 'self-review-loop', output: 'findings' },
  report: { skill: 'report', output: 'report' },
};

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

// The plugin's skills: [{ name, kind, output, description, dir }], by name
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
      const kind = meta.metadata?.['docket-gits-kind'];
      return KINDS.includes(kind) ? [{ name, kind, output: meta.metadata?.['docket-gits-output'] || null, description: meta.description || '', dir: path.join(dir, name) }] : [];
    } catch {
      return [];
    }
  });
}

// A skill a role can use, as the settings keep it: "docket-gits:<name>" for the plugin's (judgment or composite
// only: actions are not a role's), else a skill of the user's own. Anything else: the role's default
const pluginRef = (name) => `${PLUGIN}:${name}`;
function roleSkill(cfg = {}, role) {
  const fallback = pluginRef(ROLES[role]?.skill || 'review');
  const set = typeof cfg.roles?.[role] === 'string' ? cfg.roles[role].trim() : '';
  if (!set) return fallback;
  if (set.startsWith(`${PLUGIN}:`)) {
    const own = appSkills().find((s) => s.name === set.slice(PLUGIN.length + 1));
    return own && own.kind !== 'action' ? set : fallback;
  }
  return NAME.test(set) ? set : fallback;
}

// How a run calls a skill: /docket-gits:<name> for Claude Code (from the plugin), /docket-gits-<name> for Hermes and
// OpenCode (the copy their runs get, see copyForHermes), /<name> for the user's own
function invocation(ref, agent = 'claude') {
  if (!ref.startsWith(`${PLUGIN}:`)) return `/${ref}`;
  const name = ref.slice(PLUGIN.length + 1);
  return agent === 'hermes' || agent === 'opencode' ? `/${PLUGIN}-${name}` : `/${ref}`;
}

// The start of a run's prompt for a role: its skill, called with the pull request
// pr: a pull request; with git only, a branch with no URL: the skill is called without one
const roleHead = (cfg, role, pr) => `${invocation(roleSkill(cfg, role), cfg?.agent)}${pr?.url ? ` ${pr.url}` : ''}`;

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
// the run reads them from (composite skills read action skills' files there)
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
function copyForHermes(dest, from = SKILLS_DIR) {
  const names = [];
  for (const s of appSkills(from)) {
    const name = `${PLUGIN}-${s.name}`;
    copyFolder(s.dir, path.join(dest, name), (text) => renamed(text, name)
      .replace(SIBLING, (_, other) => `${path.join(dest, `${PLUGIN}-${other}`).replaceAll('\\', '/')}/`)
      .replaceAll('$ARGUMENTS', '(given after the skill\'s name in the request)'));
    names.push(name);
  }
  return names;
}

// The user's Claude Code skills folder: CLAUDE_CONFIG_DIR, else ~/.claude
const claudeSkillsDir = (env = process.env, home = os.homedir()) => path.join(env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'), 'skills');

// Copy to customise: one of the plugin's judgment or composite skills, under a new name, into the user's skills folder
// dest (the plugin's files are written over when it updates; the copy is the user's). Action skills are fixed. The
// copy still follows the plugin's action and judgment skills, at their place in this repository. Returns its folder
function copyToCustomise(name, as, dest, from = SKILLS_DIR) {
  const skill = appSkills(from).find((s) => s.name === name);
  if (!skill) throw Object.assign(new Error(`docket-gits has no skill named ${name}`), { code: 'unknown' });
  if (skill.kind === 'action') throw Object.assign(new Error(`${name} is an action skill: it is the same in every run and can't be changed`), { code: 'fixed' });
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

// ---------- Contracts ----------

// The shape of a judgment's answer, which docket-gits reads. null: it keeps the shape, else what is wrong (shown to
// the user, so short and without the answer itself)
const isText = (v) => typeof v === 'string';
const lineOk = (v) => v === null || v === undefined || (Number.isInteger(Number(v)) && Number(v) > 0);
const CONTRACTS = {
  findings(a) {
    if (!a || typeof a !== 'object') return 'no <docket-findings> block with a JSON object';
    if (!Array.isArray(a.findings)) return 'findings is not a list';
    for (const [i, f] of a.findings.entries()) {
      const at = `finding ${i + 1}`;
      if (!f || typeof f !== 'object') return `${at} is not an object`;
      if (!isText(f.severity) || !f.severity.trim()) return `${at} has no severity`;
      if (!isText(f.body) || !f.body.trim()) return `${at} has no body (what is wrong)`;
      if (!isText(f.fix)) return `${at} has no fix (how to fix it)`;
      if (!(f.path === null || f.path === undefined || isText(f.path))) return `${at}'s path is not text or null`;
      if (!lineOk(f.line)) return `${at}'s line is not a line number or null`;
    }
    return null;
  },
  'fix-plan'(a) {
    if (!a || typeof a !== 'object') return 'no <docket-fix-plan> block with a JSON object';
    if (!Array.isArray(a.items)) return 'items is not a list';
    const categories = ['fix', 'reply', 'defer', 'split', 'followup', 'rebut'];
    for (const [i, it] of a.items.entries()) {
      if (!it || typeof it !== 'object') return `item ${i + 1} is not an object`;
      if (!categories.includes(it.category)) return `item ${i + 1}'s category is not one of ${categories.join(', ')}`;
    }
    return null;
  },
  fix(a) {
    if (!a || typeof a !== 'object') return 'no <docket-fix> block with a JSON object';
    if (!(a.commit === null || (isText(a.commit) && /^[0-9a-f]{7,64}$/i.test(a.commit)))) return 'commit is not a commit SHA or null';
    if (!isText(a.summary)) return 'summary is not text';
    return null;
  },
  plan(a) {
    if (!a || typeof a !== 'object') return 'no <docket-plan> block with a JSON object';
    if (!isText(a.plan) || !a.plan.trim()) return 'plan is missing';
    if (!Array.isArray(a.tickets) || a.tickets.length === 0) return 'tickets is not a list of at least one ticket';
    for (const [i, t] of a.tickets.entries()) {
      if (!t || typeof t !== 'object' || !isText(t.title) || !t.title.trim()) return `ticket ${i + 1} has no title`;
      if (!isText(t.body)) return `ticket ${i + 1} has no body`;
    }
    return null;
  },
  code(a) {
    if (!a || typeof a !== 'object') return 'no <docket-code> block with a JSON object';
    if (!isText(a.summary)) return 'summary is not text';
    return null;
  },
  'requirement-check'(a) {
    if (!a || typeof a !== 'object') return 'no <docket-requirement-check> block with a JSON object';
    if (!Array.isArray(a.results)) return 'results is not a list';
    for (const [i, r] of a.results.entries()) {
      if (!r || typeof r !== 'object' || !isText(r.id) || !r.id.trim()) return `result ${i + 1} has no id`;
      if (typeof r.applies !== 'boolean' || typeof r.covered !== 'boolean') return `result ${i + 1}'s applies or covered is not true or false`;
      if (r.applies && !r.covered && !(isText(r.question) && r.question.trim())) return `result ${i + 1} is not covered but asks no question`;
    }
    return null;
  },
  report(a) {
    if (!a || typeof a !== 'object') return 'no <docket-report> block with a JSON object';
    if (!isText(a.title) || !a.title.trim()) return 'title is missing';
    if (!isText(a.body) || !a.body.trim()) return 'body is missing';
    return null;
  },
};
const checkAnswer = (output, answer) => (CONTRACTS[output] ? CONTRACTS[output](answer) : null);

module.exports = {
  PLUGIN, ROOT, SKILLS_DIR, ROLES, parseFrontMatter, appSkills, pluginRef, roleSkill, invocation, roleHead, skillsHash, pluginIn,
  claudePlugin, forgetPlugin, runPlugin, copyForHermes, claudeSkillsDir, copyToCustomise, CONTRACTS, checkAnswer,
};
