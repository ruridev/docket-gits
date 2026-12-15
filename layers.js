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
const opencodeUser = require('./opencode-user');

// What each layer may use
const USES = { function: [], module: ['function'], step: ['function', 'module'] };

// Inputs: what docket-gits (or the skill that calls this one) gives a skill. The server builds the steps' inputs
// itself, so their shape is fixed where they are made; the names are what skills declare
const INPUTS = [
  'pull-request', 'pull-request-rounds', 'comment-triage', 'approved-plan', 'agreed-findings', 'finding', 'ticket',
  'requirement-draft', 'requirement', 'tickets', 'flow-pull-request', 'flow-head', 'flow-record', 'repo-history',
  'act-read', 'act-comment', 'act-line-comment', 'act-reply', 'act-push', 'act-merge',
  // The setup step's: a pull request's worktree and its repository (the server runs it, step-setup)
  'worktree',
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
      // fixed: the commit that fixed it, when the run fixed it itself (a self-review loop)
      if (!(f.fixed === undefined || f.fixed === null || isText(f.fixed))) return `${at}'s fixed is not a commit`;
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
    // issues: the issues to draft on the roadmap (only when the input asks for them), a tree of titled issues
    if (a.issues !== undefined) {
      if (!Array.isArray(a.issues)) return 'issues is not a list';
      const bad = (list, at) => {
        for (const [i, n] of list.entries()) {
          const here = `${at}${i + 1}`;
          if (!n || typeof n !== 'object' || !isText(n.title) || !n.title.trim()) return `issue ${here} has no title`;
          if (n.children !== undefined && !Array.isArray(n.children)) return `issue ${here}'s children is not a list`;
          if (n.tickets !== undefined && !Array.isArray(n.tickets)) return `issue ${here}'s tickets is not a list`;
          const deeper = bad(n.children || [], `${here}.`);
          if (deeper) return deeper;
        }
        return null;
      };
      return bad(a.issues, '');
    }
    return null;
  },
  // Only the summary, premise and done are read from it: the commits the step made come from git (server.js newCommits),
  // so other fields an answer adds, in any shape, never stop the flow
  code(a) {
    if (!a || typeof a !== 'object') return 'no <docket-code> block with a JSON object';
    if (!isText(a.summary)) return 'summary is not text';
    if (a.branch !== undefined && !isText(a.branch)) return 'branch is not text';
    if (a.fixed !== undefined && !(Array.isArray(a.fixed) && a.fixed.every((f) => f && typeof f === 'object' && Number.isInteger(f.n) && isText(f.commit)))) return 'fixed is not a list of { n, commit }';
    // premise (when the input asked to check one) is not checked here: one that is missing or malformed doesn't fail
    // the step, the flow only records that it wasn't given (flow.js)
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
  // The branch a new repository's requirements flow merges into (basesuggest.js; the server checks it is a branch)
  'base-suggestion'(a) {
    if (!a || typeof a !== 'object') return 'no <docket-base> block with a JSON object';
    if (!isText(a.base) || !a.base.trim()) return 'base is missing';
    if (!isText(a.why) || !a.why.trim()) return 'why is missing';
    return null;
  },
  report(a) {
    if (!a || typeof a !== 'object') return 'no <docket-report> block with a JSON object';
    if (!isText(a.title) || !a.title.trim()) return 'title is missing';
    if (!isText(a.body) || !a.body.trim()) return 'body is missing';
    return null;
  },
  // What the setup step gives: whether the setup command worked, and the last lines it wrote
  'setup-result'(a) {
    if (!a || typeof a !== 'object') return 'no setup result';
    if (typeof a.ok !== 'boolean') return 'ok is not true or false';
    if (a.output !== undefined && !isText(a.output)) return 'output is not text';
    return null;
  },
  'act-read-result': () => null,
  'act-result': () => null,
};
const checkAnswer = (output, answer) => (OUTPUTS[output] ? OUTPUTS[output](answer) : null);

// The slots: the steps of the two flows that an AI runs, each with its input and output, and the plugin's step skill
// it uses unless the settings (steps) pick another. off: the slot is empty until the user picks a skill for it.
// server: what the step runs, the server runs (setup: one shell command in the setup sandbox, setupstep.js); its
// default skill needs no model
const SLOTS = {
  setup: { flow: 'setup', input: 'worktree', output: 'setup-result', skill: 'step-setup', server: true },
  review: { flow: 'review', input: 'pull-request', output: 'findings', skill: 'step-review' },
  selfReview: { flow: 'review', input: 'pull-request', output: 'findings', skill: 'step-review' },
  fixPlan: { flow: 'review', input: 'comment-triage', output: 'fix-plan', skill: 'step-fix-plan' },
  fixApply: { flow: 'review', input: 'approved-plan', output: 'handback', skill: 'step-fix-apply' },
  selfFix: { flow: 'review', input: 'agreed-findings', output: 'handback', skill: 'step-self-fix' },
  check: { flow: 'requirements', input: 'requirement-draft', output: 'requirement-check', skill: 'step-check' },
  plan: { flow: 'requirements', input: 'requirement', output: 'plan', skill: 'step-plan' },
  code: { flow: 'requirements', input: 'tickets', output: 'code', skill: 'step-code' },
  loop: { flow: 'requirements', input: 'flow-pull-request', output: 'findings', skill: 'step-loop' },
  verify: { flow: 'requirements', input: 'flow-pull-request', output: 'findings', skill: 'step-verify' },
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
// A step skill docket-gits keeps in the workspace's own settings (keptSkills): a text moved from the settings of
// before the layers, never written into a skills folder unless the user copies it there
const KEPT = 'kept:';
// What a step may be set to: the plugin's skill, a kept one, or the name of the user's own
const REF = /^((docket-gits|kept):)?[a-z0-9][a-z0-9-]{0,63}$/;
const pluginSkill = (name) => skills.appSkills().find((s) => s.name === name) || null;

// Where a skill of the user's own is found for the workspace's AI: Hermes' skills folder for Hermes; else the Claude
// Code skills folders (the user's, the shared working directory's and each repository's), which OpenCode runs use too,
// after the user's own OpenCode skill folders for OpenCode (its config folder's, ~/.agents/skills, its skills.paths)
function userSkillDirs(cfg = {}) {
  if (cfg.agent === 'hermes') return [path.join(hermes.hermesHome(cfg.hermesHome), 'skills')];
  const roots = [cfg.workdir, ...Object.values(cfg.repos || {}).map((m) => m?.cwd)].filter(Boolean);
  const own = cfg.agent === 'opencode' ? opencodeUser.skillDirs(opencodeUser.userConfig().config) : [];
  return [...new Set([...own, skills.claudeSkillsDir(), path.join(os.homedir(), '.claude', 'skills'), ...roots.map((r) => path.join(r, '.claude', 'skills'))])];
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

// A kept step skill, by its ref (kept:<name>): { slot, description, body }, or null
function keptSkill(cfg, ref) {
  if (typeof ref !== 'string' || !ref.startsWith(KEPT)) return null;
  const name = ref.slice(KEPT.length);
  const k = NAME.test(name) && cfg?.keptSkills && Object.hasOwn(cfg.keptSkills, name) ? cfg.keptSkills[name] : null;
  return k && typeof k === 'object' && Object.hasOwn(SLOTS, k.slot) && typeof k.body === 'string' ? k : null;
}

// The kept step skills, as the settings list them beside the user's own: [{ name: kept:<name>, kept: true, ... }]
const keptSteps = (cfg = {}) => Object.keys(cfg.keptSkills || {}).sort().flatMap((n) => {
  const k = keptSkill(cfg, `${KEPT}${n}`);
  return k ? [{ name: `${KEPT}${n}`, kept: true, layer: 'step', input: SLOTS[k.slot].input, output: SLOTS[k.slot].output, uses: [], description: String(k.description || '') }] : [];
});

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
  if (ref.startsWith(KEPT)) {
    const k = keptSkill(cfg, ref);
    if (!k) return problem('stepNotFound', `docket-gits keeps no moved text named ${ref.slice(KEPT.length)}`);
    decl = { layer: 'step', input: SLOTS[k.slot].input, output: SLOTS[k.slot].output };
  } else if (ref.startsWith(PREFIX)) {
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

// The skill a slot uses for a repository: the repository's own pick (repos[repo].steps), else the workspace's
// (steps), else its default ('' when the slot is off). A plugin skill that is not a step of the slot's shapes falls
// back to the default; the user's own is kept, and checked when it runs
const picked = (map, slot) => (typeof map?.[slot] === 'string' ? map[slot].trim() : '');
const repoOf = (cfg, repo) => (repo && cfg.repos?.[repo] && typeof cfg.repos[repo] === 'object' ? cfg.repos[repo] : null);
function stepRef(cfg = {}, slot, repo = null) {
  const want = SLOTS[slot];
  const fallback = want?.off ? '' : skills.pluginRef(want?.skill || 'step-review');
  const set = picked(repoOf(cfg, repo)?.steps, slot) || picked(cfg.steps, slot);
  if (!set) return fallback;
  if (set.startsWith(PREFIX)) return slotProblem(cfg, slot, set) ? fallback : set;
  return REF.test(set) ? set : fallback;
}

// Whether the skill a slot uses for repo came over from settings of before the layers and declares nothing: marked in
// stepsLegacy where it is picked (the repository's, or the workspace's)
function carriedOver(cfg, slot, repo) {
  const own = repoOf(cfg, repo);
  if (picked(own?.steps, slot)) return (own.stepsLegacy || []).includes(slot);
  return (cfg.stepsLegacy || []).includes(slot);
}

// Whether a step may run with its skill now: null, or the problem (the user's skill changed or went away since it
// was picked). A skill carried over from the settings of before the layers declares nothing: it runs, and its
// answer is checked as every step's is
function stepProblem(cfg = {}, slot, repo = null) {
  const ref = stepRef(cfg, slot, repo);
  if (!ref || ref.startsWith(PREFIX)) return null;
  if (carriedOver(cfg, slot, repo)) return null;
  const p = slotProblem(cfg, slot, ref);
  return p && repo ? { ...p, params: { ...p.params, repo } } : p;
}
const problemText = (p) => `${p.params.skill} can't be the skill of the ${p.params.step} step${p.params.repo ? ` of ${p.params.repo}` : ''}: ${p.params.what}`;

// The start of a step's run: its skill for the repository, called with the pull request (pr: with git only a branch
// without URL; before a pull request exists, repo names the repository). ref: a step the user added to the
// requirements flow names its own skill (flowsteps.js). A kept skill is in no folder an AI reads, so its text is the
// start of the run itself, with the pull request where it takes its input
function stepHead(cfg, slot, pr, repo = pr?.repo, ref = null) {
  const r = ref || stepRef(cfg, slot, repo);
  const kept = keptSkill(cfg, r);
  if (kept) return kept.body.replaceAll('$ARGUMENTS', pr?.url || '(none)').trim();
  return `${skills.invocation(r, cfg?.agent)}${pr?.url ? ` ${pr.url}` : ''}`;
}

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

// The folder new skills of the user's go in for the workspace's AI: the Hermes home's skills for Hermes, else
// Claude Code's (which OpenCode runs read too). The same folder copy to customise writes to
const ownSkillsDir = (cfg = {}) => (cfg.agent === 'hermes' ? path.join(hermes.hermesHome(cfg.hermesHome), 'skills') : skills.claudeSkillsDir());

// Writes a new step skill of the user's for slot into dir: name, else name-2, name-3, ... (never over a skill that is
// there, in dir or in any folder the workspace reads skills from). Returns the name it got
function writeStepSkill(cfg, dir, base, slot, description, body) {
  const want = SLOTS[slot];
  const stem = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56) || 'step';
  let name = stem;
  for (let i = 2; fs.existsSync(path.join(dir, name)) || userSkill(name, cfg); i++) name = `${stem}-${i}`;
  const text = ['---', `name: ${name}`, `description: ${description.replace(/[\r\n]+/g, ' ')}`, 'metadata:', '  docket-gits-layer: step', `  docket-gits-input: ${want.input}`, `  docket-gits-output: ${want.output}`, '---', '', body.trim(), ''].join('\n');
  fs.mkdirSync(path.join(dir, name), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), text, { mode: 0o600, flag: 'wx' });
  return name;
}

// Copy to my skills: a kept step skill written into dir (ownSkillsDir), only when the user asks, as a step skill of
// their own under its name (name-2, ... when one is there). The kept one stays picked until the user picks the copy.
// Returns the copy's name
function copyKept(cfg, ref, dir) {
  const k = keptSkill(cfg, ref);
  if (!k) throw Object.assign(new Error(`docket-gits keeps no moved text named ${String(ref).slice(KEPT.length)}`), { code: 'unknown' });
  return writeStepSkill(cfg, dir, ref.slice(KEPT.length), k.slot, k.description, k.body);
}

const PLACEHOLDERS = 'In them, {pr-url} is the pull request given above, {pr-number} its number, {full-repo-name} its repository (owner/name), {owner-name} and {repo-name} the two parts of it.';

// The per-repository skills (repos[repo].skill, selfSkill, fixSkill with their argument templates) and the user's
// own prompts (reviewPrompt, fixPrompt) went before the steps' skills. They move onto the steps:
//   - a repository's skill becomes that repository's pick for the steps it ran (skill: review; selfSkill: self-review
//     and fixing its agreed findings; fixSkill: the plan for review comments and carrying it out), marked as carried
//     over unless it declares those steps. One called with an argument template goes into a new kept step skill
//     that calls it with those arguments;
//   - a prompt that is not one of the defaults earlier versions saved goes, word for word, into a new kept step skill
//     for each step it ran as (reviewPrompt: review, self-review and fixing agreed findings; fixPrompt: the
//     plan for review comments and carrying it out), picked for those steps in the workspace.
// New skills are kept in the workspace's own settings (keptSkills), never written into a skills folder: the user
// copies one there with a button. The same text for the same step keeps its name, so moving again (a start that
// stopped before the settings were saved, or importing settings) makes no second copy. What moved where is listed in
// stepsNotice until the user has seen it. Returns { saved, changed, failed: [what] } (failed: texts left where they were)
const REPO_FIELDS = { skill: { args: 'args', slots: ['review'] }, selfSkill: { args: 'selfArgs', slots: ['selfReview', 'selfFix'] }, fixSkill: { args: 'fixArgs', slots: ['fixPlan', 'fixApply'] } };
const PROMPT_FIELDS = { reviewPrompt: [['review-prompt', ['review', 'selfReview']], ['review-prompt-self-fix', ['selfFix']]], fixPrompt: [['fix-prompt-plan', ['fixPlan']], ['fix-prompt-apply', ['fixApply']]] };
function migrateSettings(input, { promptOf = (c, k) => (c[k] || '').trim() } = {}) {
  let saved = migrateRoles(input);
  if (!saved || typeof saved !== 'object') return { saved, changed: false, failed: [] };
  const old = Object.keys(PROMPT_FIELDS).some((k) => k in saved) || Object.values(saved.repos || {}).some((m) => m && typeof m === 'object' && Object.keys(REPO_FIELDS).some((k) => k in m || REPO_FIELDS[k].args in m));
  if (!old) return { saved, changed: saved !== input, failed: [] };
  const keptBefore = saved.keptSkills && typeof saved.keptSkills === 'object' && !Array.isArray(saved.keptSkills) ? saved.keptSkills : {};
  saved = { ...saved, steps: { ...(saved.steps || {}) }, stepsLegacy: [...(saved.stepsLegacy || [])], stepsNotice: [...(saved.stepsNotice || [])], keptSkills: { ...keptBefore } };
  const cfg = { ...saved, repos: saved.repos || {} };
  const failed = [];
  const note = (entry) => saved.stepsNotice.push(entry);
  // Keeps a step skill for slot under base (base-2, base-3, ... when another text has that name). Returns its ref
  const write = (base, slot, description, body) => {
    const stem = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56) || 'step';
    let name = stem;
    for (let i = 2; Object.hasOwn(saved.keptSkills, name) && !(saved.keptSkills[name]?.slot === slot && saved.keptSkills[name]?.body === body); i++) name = `${stem}-${i}`;
    saved.keptSkills[name] = { slot, description: description.replace(/[\r\n]+/g, ' '), body };
    return `${KEPT}${name}`;
  };
  // The repositories' own skills
  const repos = {};
  for (const [repo, m] of Object.entries(saved.repos || {})) {
    if (!m || typeof m !== 'object') {
      repos[repo] = m;
      continue;
    }
    const next = { ...m, steps: { ...(m.steps || {}) }, stepsLegacy: [...(m.stepsLegacy || [])] };
    for (const [field, { args, slots }] of Object.entries(REPO_FIELDS)) {
      const skill = typeof m[field] === 'string' ? m[field].trim() : '';
      // The default template (the pull request's number, or its URL) is what a step is called with anyway
      const given = typeof m[args] === 'string' ? m[args].trim() : '';
      const template = ['', '{pr-number}', '{pr-url}'].includes(given) ? '' : given;
      // '(prompt)' or nothing: the repository used the shared prompt or the step's skill, nothing of its own
      if (!NAME.test(skill)) {
        delete next[field];
        delete next[args];
        continue;
      }
      try {
        const to = [];
        if (template) {
          // One skill per pair of shapes the steps take
          const groups = new Map();
          for (const slot of slots) {
            const key = `${SLOTS[slot].input}>${SLOTS[slot].output}`;
            groups.set(key, [...(groups.get(key) || []), slot]);
          }
          for (const group of groups.values()) {
            const name = write(`${skill}-${group[0]}`, group[0], `Calls ${skill} with the arguments set for ${repo} in docket-gits' settings, as the ${group.join(' and ')} step.`,
              `# Step: ${skill} for ${repo}\n\nInput (${SLOTS[group[0]].input}): $ARGUMENTS\n\nFollow the skill ${skill} (call it as \`/${skill} ${template}\`). ${PLACEHOLDERS}\n\nThe arguments, as they were set in docket-gits' settings:\n\n\`\`\`\n${template}\n\`\`\`\n\nThen answer in the shape the run asks for.`);
            for (const slot of group) {
              next.steps[slot] = name;
              to.push({ slot, skill: name });
            }
          }
        } else {
          for (const slot of slots) {
            next.steps[slot] = skill;
            if (slotProblem(cfg, slot, skill)) next.stepsLegacy.push(slot);
            to.push({ slot, skill });
          }
        }
        note({ from: `${repo}: ${field}`, repo, to, args: template || null });
        delete next[field];
        delete next[args];
      } catch {
        failed.push(`${repo}: ${field}`);
      }
    }
    next.stepsLegacy = [...new Set(next.stepsLegacy)].filter((slot) => next.steps[slot]);
    if (!Object.keys(next.steps).length) delete next.steps;
    if (!next.stepsLegacy.length) delete next.stepsLegacy;
    repos[repo] = next;
  }
  if (saved.repos) saved.repos = repos;
  // The user's own prompts
  for (const [field, made] of Object.entries(PROMPT_FIELDS)) {
    if (!(field in saved)) continue;
    const text = promptOf(saved, field);
    if (!text) {
      delete saved[field];
      continue;
    }
    try {
      const to = [];
      for (const [base, slots] of made) {
        const name = write(base, slots[0], `Instructions moved from docket-gits' settings (${field}) for the ${slots.join(' and ')} step.`,
          `# Step: instructions moved from docket-gits' settings\n\nInput (${SLOTS[slots[0]].input}): $ARGUMENTS\n\nThese are the instructions that were written in docket-gits' settings (${field}) for this step, word for word. ${PLACEHOLDERS}\n\n${text}`);
        for (const slot of slots) {
          saved.steps[slot] = name;
          saved.stepsLegacy = saved.stepsLegacy.filter((s) => s !== slot);
          to.push({ slot, skill: name });
        }
      }
      note({ from: field, repo: null, to, args: null });
      delete saved[field];
    } catch {
      failed.push(field);
    }
  }
  return { saved, changed: true, failed };
}

// The repositories' setup commands became the input of their setup step (SLOTS.setup), which docket-gits' own step
// skill runs as it is. Once (setupMoved): each repository with a command gets that step picked, nothing else changes,
// and the notice says so. Returns { saved, changed }
function migrateSetup(saved) {
  if (!saved || typeof saved !== 'object' || saved.setupMoved) return { saved, changed: false };
  const ref = skills.pluginRef(SLOTS.setup.skill);
  const notice = [];
  const repos = Object.fromEntries(Object.entries(saved.repos || {}).map(([repo, m]) => {
    if (!m || typeof m !== 'object' || typeof m.setup !== 'string' || !m.setup.trim()) return [repo, m];
    const steps = { ...(m.steps || {}), setup: picked(m.steps, 'setup') || ref };
    notice.push({ from: `${repo}: setup`, repo, to: [{ slot: 'setup', skill: steps.setup }], args: null });
    return [repo, { ...m, steps }];
  }));
  return { saved: { ...saved, ...(saved.repos && { repos }), setupMoved: true, stepsNotice: [...(saved.stepsNotice || []), ...notice] }, changed: true };
}

module.exports = {
  LAYERS, USES, INPUTS, OUTPUTS, checkAnswer, SLOTS, declared, compositionProblems, userSkillDirs, userSkill, userSteps,
  slotProblem, stepRef, stepProblem, problemText, stepHead, migrateRoles, ownSkillsDir, writeStepSkill, migrateSettings,
  KEPT, REF, keptSkill, keptSteps, copyKept, migrateSetup,
};
