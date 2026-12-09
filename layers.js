'use strict';

// The three layers docket-gits' skills are made of, each with a fixed input and output:
//   function  exactly one action (read the pull request, comment, push, review, fix one finding, plan, ...);
//   module    function skills bundled as a reusable unit (review then a comment on each line, self-review until
//             clean, carry out every ticket, ...);
//   step      one step of a flow (review a pull request, plan a requirement, show the result, ...): it uses function
//             and module skills and behaves with that step's input and output.
// A SKILL.md declares its layer and shapes under metadata, so it stays a standard Agent Skill:
//   docket-gits-layer: function | module | step, docket-gits-input / docket-gits-output: a shape below,
//   docket-gits-uses: the skills it follows, space separated (a module: functions; a step: functions and modules).
// docket-gits fixes only the shapes and checks them where it sees them: a step's answer (and the function answers in
// it), and the skill picked for a step's slot, which must declare the slot's layer, input and output. What a step
// shows its work with (a recording, an API log, test output) is the composition the user picks, never the app's.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skills = require('./skills');
const hermes = require('./hermes');

// What each layer may use
const USES = { function: [], module: ['function'], step: ['function', 'module'] };

// Inputs: what docket-gits (or the skill that calls this one) gives a skill. The server builds the steps' inputs
// itself, so their shape is fixed where they are made; the names are what skills declare
const INPUTS = [
  'pull-request', 'pull-request-rounds', 'comment-triage', 'approved-plan', 'agreed-findings', 'finding', 'ticket',
  'requirement-draft', 'requirement', 'tickets', 'flow-pull-request', 'flow-head', 'flow-record',
  'act-read', 'act-comment', 'act-line-comment', 'act-reply', 'act-push', 'act-merge',
];

// Outputs: a skill's answer, as docket-gits reads it. Each check gives null when the answer keeps the shape, else
// what is wrong (shown to the user, so short and without the answer itself). act-*: docket-act's own answers to a
// function skill's action, which the server writes itself (act.js), so there is nothing to check
const isText = (v) => typeof v === 'string';
const lineOk = (v) => v === null || v === undefined || (Number.isInteger(Number(v)) && Number(v) > 0);
const SHA = /^[0-9a-f]{7,64}$/i;
const OUTPUTS = {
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
    if (!(a.commit === null || (isText(a.commit) && SHA.test(a.commit)))) return 'commit is not a commit SHA or null';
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
  // The answers of the function skills it is made of come back in it: each commit is one function's commit
  code(a) {
    if (!a || typeof a !== 'object') return 'no <docket-code> block with a JSON object';
    if (!isText(a.summary)) return 'summary is not text';
    if (a.commits !== undefined && !(Array.isArray(a.commits) && a.commits.every((c) => isText(c) && SHA.test(c)))) return 'commits is not a list of commit SHAs';
    if (a.left !== undefined && !(Array.isArray(a.left) && a.left.every(isText))) return 'left is not a list of text';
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
  // What a fix run hands back (publish.js APPLY_SCHEMA); publish.js checks its branches and commits further
  handback(a) {
    if (!a || typeof a !== 'object') return 'no answer object';
    if (typeof a.done !== 'boolean') return 'done is not true or false';
    if (!isText(a.summary)) return 'summary is not text';
    for (const k of ['branches', 'issues', 'replies']) if (!Array.isArray(a[k])) return `${k} is not a list`;
    if (a.replies.some((r) => !r || !isText(r.to) || !isText(r.body))) return 'a reply has no to or body';
    return null;
  },
  // How a step showed its result: any way the user composed (an empty list when it showed nothing)
  evidence(a) {
    if (!a || typeof a !== 'object') return 'no <docket-evidence> block with a JSON object';
    if (!Array.isArray(a.items)) return 'items is not a list';
    for (const [i, e] of a.items.entries()) {
      if (!e || typeof e !== 'object') return `item ${i + 1} is not an object`;
      if (!isText(e.title) || !e.title.trim()) return `item ${i + 1} has no title`;
      if (!isText(e.how) || !e.how.trim()) return `item ${i + 1} does not say how it was made`;
      if (!isText(e.result)) return `item ${i + 1}'s result is not text`;
      if (e.files !== undefined && !(Array.isArray(e.files) && e.files.every(isText))) return `item ${i + 1}'s files is not a list of paths`;
    }
    return null;
  },
  report(a) {
    if (!a || typeof a !== 'object') return 'no <docket-report> block with a JSON object';
    if (!isText(a.title) || !a.title.trim()) return 'title is missing';
    if (!isText(a.body) || !a.body.trim()) return 'body is missing';
    return null;
  },
  'act-read-result': () => null,
  'act-result': () => null,
};
const checkAnswer = (output, answer) => (OUTPUTS[output] ? OUTPUTS[output](answer) : null);

// The slots: the steps of the two flows that an AI runs, each with its input and output, and the plugin's step skill
// it uses unless the settings (steps) pick another. off: the slot is empty until the user picks a skill for it
const SLOTS = {
  review: { flow: 'review', input: 'pull-request', output: 'findings', skill: 'step-review' },
  selfReview: { flow: 'review', input: 'pull-request', output: 'findings', skill: 'step-review' },
  fixPlan: { flow: 'review', input: 'comment-triage', output: 'fix-plan', skill: 'step-fix-plan' },
  fixApply: { flow: 'review', input: 'approved-plan', output: 'handback', skill: 'step-fix-apply' },
  selfFix: { flow: 'review', input: 'agreed-findings', output: 'handback', skill: 'step-self-fix' },
  check: { flow: 'requirements', input: 'requirement-draft', output: 'requirement-check', skill: 'step-check' },
  plan: { flow: 'requirements', input: 'requirement', output: 'plan', skill: 'step-plan' },
  code: { flow: 'requirements', input: 'tickets', output: 'code', skill: 'step-code' },
  loop: { flow: 'requirements', input: 'flow-pull-request', output: 'findings', skill: 'step-loop' },
  show: { flow: 'requirements', input: 'flow-head', output: 'evidence', skill: 'step-show', off: true },
  report: { flow: 'requirements', input: 'flow-record', output: 'report', skill: 'step-report' },
};

const { declared, LAYERS } = skills;

// What is wrong with a set of skills' declarations, as [text]: each declares known shapes, and uses only skills of
// the layers below it that the set has (list: [{ name, layer, input, output, uses }])
function compositionProblems(list) {
  const byName = new Map(list.map((s) => [s.name, s]));
  const out = [];
  for (const s of list) {
    if (!INPUTS.includes(s.input)) out.push(`${s.name}: unknown input ${s.input}`);
    if (!(s.output in OUTPUTS)) out.push(`${s.name}: unknown output ${s.output}`);
    for (const u of s.uses) {
      const used = byName.get(u);
      if (!used) out.push(`${s.name}: uses ${u}, which is not there`);
      else if (!USES[s.layer].includes(used.layer)) out.push(`${s.name}: a ${s.layer} skill can't use ${u}, a ${used.layer} skill`);
    }
  }
  return out;
}

// ---------- A slot's skill ----------

const PREFIX = `${skills.PLUGIN}:`;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const pluginSkill = (name) => skills.appSkills().find((s) => s.name === name) || null;

// Where a skill of the user's own is found for the workspace's AI: Hermes' skills folder for Hermes; else the Claude
// Code skills folders (the user's, the shared working directory's and each repository's), which OpenCode runs use too
function userSkillDirs(cfg = {}) {
  if (cfg.agent === 'hermes') return [path.join(hermes.hermesHome(cfg.hermesHome), 'skills')];
  const roots = [cfg.workdir, ...Object.values(cfg.repos || {}).map((m) => m?.cwd)].filter(Boolean);
  return [...new Set([skills.claudeSkillsDir(), path.join(os.homedir(), '.claude', 'skills'), ...roots.map((r) => path.join(r, '.claude', 'skills'))])];
}

// A skill of the user's own, by name: { name, dir, decl (null: it declares no layer) }, or null when it is not there
function userSkill(name, cfg = {}) {
  if (!NAME.test(name || '')) return null;
  for (const dir of userSkillDirs(cfg)) {
    const found = cfg.agent === 'hermes' ? hermes.skillOf(`/${name}`, dir)?.dir : path.join(dir, name);
    if (!found) continue;
    try {
      const { meta } = skills.parseFrontMatter(fs.readFileSync(path.join(found, 'SKILL.md'), 'utf8'));
      return { name, dir: found, decl: declared(meta), description: meta.description || '' };
    } catch {}
  }
  return null;
}

// The user's own skills that can fill some slot (declared step skills), for the settings: [{ name, layer, input, output, uses, description }]
function userSteps(cfg = {}) {
  const names = new Set();
  for (const dir of userSkillDirs(cfg)) {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && NAME.test(e.name)) names.add(e.name);
    } catch {}
  }
  if (cfg.agent === 'hermes') for (const n of hermes.listSkills(userSkillDirs(cfg)[0])) if (NAME.test(n)) names.add(n);
  return [...names].sort().flatMap((n) => {
    if (n.startsWith(skills.PLUGIN)) return [];
    const s = userSkill(n, cfg);
    return s?.decl?.layer === 'step' ? [{ name: n, ...s.decl, description: s.description }] : [];
  });
}

/**
 * Why skill ref can't fill slot, or null: { code, params: { step, skill, what } } (what: English, for the user).
 * ref: "docket-gits:<name>" for the plugin's, else the name of the user's own; '' is the slot's default (or off).
 */
function slotProblem(cfg, slot, ref) {
  const want = SLOTS[slot];
  if (!want || !ref) return null;
  const problem = (code, what) => ({ code, params: { step: slot, skill: ref, what } });
  let decl;
  if (ref.startsWith(PREFIX)) {
    const s = pluginSkill(ref.slice(PREFIX.length));
    if (!s) return problem('stepNotFound', `docket-gits has no skill named ${ref.slice(PREFIX.length)}`);
    decl = s;
  } else {
    const s = userSkill(ref, cfg);
    if (!s) return problem('stepNotFound', `no SKILL.md named ${ref} was found in the skills folders`);
    if (!s.decl) return problem('stepUndeclared', 'its SKILL.md declares no docket-gits-layer, docket-gits-input and docket-gits-output under metadata');
    decl = s.decl;
  }
  if (decl.layer !== 'step') return problem('stepMismatch', `it is a ${decl.layer} skill, and a step takes a step skill`);
  if (decl.input !== want.input || decl.output !== want.output) return problem('stepMismatch', `it declares input ${decl.input} and output ${decl.output}; this step takes ${want.input} and gives ${want.output}`);
  return null;
}

// The skill a slot uses: what the settings pick, else its default ('' when the slot is off). A plugin skill that is
// not a step of the slot's shapes falls back to the default; the user's own is kept, and checked when it runs
function stepRef(cfg = {}, slot) {
  const want = SLOTS[slot];
  const fallback = want?.off ? '' : skills.pluginRef(want?.skill || 'step-review');
  const set = typeof cfg.steps?.[slot] === 'string' ? cfg.steps[slot].trim() : '';
  if (!set) return fallback;
  if (set.startsWith(PREFIX)) return slotProblem(cfg, slot, set) ? fallback : set;
  return NAME.test(set) ? set : fallback;
}

// Whether a step may run with its skill now: null, or the problem (the user's skill changed or went away since it
// was picked). A skill carried over from the settings of before the layers (stepsLegacy) declares nothing: it runs,
// and its answer is checked as every step's is
function stepProblem(cfg = {}, slot) {
  const ref = stepRef(cfg, slot);
  if (!ref || ref.startsWith(PREFIX)) return null;
  if ((cfg.stepsLegacy || []).includes(slot)) return null;
  return slotProblem(cfg, slot, ref);
}
const problemText = (p) => `${p.params.skill} can't be the skill of the ${p.params.step} step: ${p.params.what}`;

// The start of a step's run: its skill, called with the pull request (pr: with git only a branch without URL)
const stepHead = (cfg, slot, pr) => `${skills.invocation(stepRef(cfg, slot), cfg?.agent)}${pr?.url ? ` ${pr.url}` : ''}`;

// ---------- Settings of before the layers ----------

// The roles of before (settings roles) as slots: the plugin's skills become the new defaults (the two posting reviews
// their step skills), the old fix role both comment slots, and a skill of the user's own stays in its slot(s), marked
// legacy since it declares nothing yet. Returns the settings with steps and stepsLegacy instead of roles
const ROLE_SLOTS = { review: ['review'], selfReview: ['selfReview'], fix: ['fixPlan', 'fixApply'], selfFix: ['selfFix'], check: ['check'], plan: ['plan'], code: ['code'], loop: ['loop'], report: ['report'] };
const PLUGIN_STEPS = { 'review-line-comments': 'step-review-line-comments', 'review-summary-comment': 'step-review-summary-comment' };
function migrateRoles(saved = {}) {
  if (!saved || typeof saved !== 'object' || !('roles' in saved)) return saved;
  const { roles, ...rest } = saved;
  if ('steps' in rest) return rest;
  const steps = {};
  const legacy = new Set(rest.stepsLegacy || []);
  for (const [role, value] of Object.entries(roles && typeof roles === 'object' ? roles : {})) {
    const v = typeof value === 'string' ? value.trim() : '';
    if (!ROLE_SLOTS[role] || !v) continue;
    for (const slot of ROLE_SLOTS[role]) {
      if (v.startsWith(PREFIX)) {
        const to = PLUGIN_STEPS[v.slice(PREFIX.length)];
        if (to && SLOTS[slot].output === 'findings' && SLOTS[slot].input === 'pull-request') steps[slot] = skills.pluginRef(to);
      } else if (NAME.test(v)) {
        steps[slot] = v;
        legacy.add(slot);
      }
    }
  }
  return { ...rest, steps, stepsLegacy: [...legacy] };
}

module.exports = {
  LAYERS, USES, INPUTS, OUTPUTS, checkAnswer, SLOTS, declared, compositionProblems, userSkillDirs, userSkill, userSteps,
  slotProblem, stepRef, stepProblem, problemText, stepHead, migrateRoles,
};
