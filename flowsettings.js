'use strict';

// The requirements flow's settings (flow.js), each workspace's own. Pure functions: sanitizeConfig (server.js) keeps
// only what these accept, and the flow reads them through these.
//   flowViews       the requirement checks run before the start gate, in the order their questions are asked:
//                   [{ id, name, how: 'section' | 'content', check, when, required }]; null: the samples, in the
//                   language of the screen, until the user changes the list
//   flowHuman       steps the flow waits for the user after: { plan, code, loop, test, report } (true: wait). All off
//                   by default. They only add waits: none of them lets anything through that the defense rules stop
//   flowWarnRounds  rounds of code, review and tests after which the card asks for a look and goes on
//   flowStopRounds  rounds after which the flow waits for the user
//   flowLoopRounds  the self-review loop's rounds inside one run
//   flowMethods     named ways to run a step: [{ id, name, agent: 'claude' | 'hermes' | 'opencode', model, effort }]
//                   (an empty model or effort: the workspace's own for that AI)
//   flowStepMethods which method each step uses: { default: { step: methodId }, repos: { 'owner/name': { step: methodId } } }
//                   (a step with none runs with the workspace's AI, as every other run)
//   flowPresets     rules per language or framework: [{ id, name, lint, structure, rules }]; a repository picks one
//                   (repos[repo].preset), and the plan, code and loop steps follow it

const crypto = require('node:crypto');
const { sampleViews } = require('./flowtexts');

const ID = /^[\w-]{1,40}$/;
const newId = () => crypto.randomBytes(4).toString('hex');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// One line: no control characters
const line = (v, max) => str(v, max).replace(/[\u0000-\u001f\u007f]+/g, ' ');
const text = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, '').trim().slice(0, max) : '');

// ---------- Steps ----------

// The steps an AI runs. ask: question and answer only, reading nothing but their skills' files (the requirement check, the report);
// the others read the repository and run commands in the sandbox (plan, verify and show read, code and loop also write)
const AI_STEPS = ['check', 'plan', 'code', 'loop', 'verify', 'show', 'report'];
const ASK_STEPS = ['check', 'report'];
const isAsk = (step) => ASK_STEPS.includes(step);
// The steps the flow can wait for the user after
const HUMAN_STEPS = ['plan', 'code', 'loop', 'test', 'report'];
const AGENTS = ['claude', 'hermes', 'opencode'];
// The reasoning efforts each AI takes ('': its default). OpenCode takes none of its own
const EFFORTS = { claude: ['', 'low', 'medium', 'high', 'xhigh', 'max'], hermes: ['', 'none', 'low', 'medium', 'high'], opencode: [''] };
const ROUNDS = { flowWarnRounds: [1, 50], flowStopRounds: [1, 50], flowLoopRounds: [1, 10] };

// ---------- Requirement checks ----------

const HOWS = ['section', 'content'];

/** The list the settings sent, cleaned: { views } or { error, at } (the first item that can't be kept). */
function checkViews(input) {
  const views = [];
  const ids = new Set();
  for (const [i, v] of (Array.isArray(input) ? input.slice(0, 50) : []).entries()) {
    const name = line(v?.name, 80);
    if (!name) return { error: 'name', at: i };
    const how = HOWS.includes(v?.how) ? v.how : null;
    if (!how) return { error: 'how', at: i };
    const check = line(v?.check, 500) || (how === 'section' ? name : '');
    if (!check) return { error: 'check', at: i };
    let id = typeof v.id === 'string' && ID.test(v.id) && !ids.has(v.id) ? v.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    views.push({ id, name, how, check, when: how === 'content' ? line(v?.when, 300) : '', required: v?.required === true });
  }
  return { views };
}

/** The checks a workspace runs: its own list, or the samples in the screen's language until it has one. */
const viewsOf = (cfg = {}) => (Array.isArray(cfg.flowViews) ? cfg.flowViews : sampleViews(cfg.uiLang || cfg.outputLang));

const norm = (s) => String(s).toLowerCase().replace(/[\s:：*_#`]+/g, '');

/** The document's headings: Markdown "#" lines, and lines that are only bold text. */
function headings(body) {
  const out = [];
  for (const l of String(body).split('\n')) {
    const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(l) || /^\s*\*\*(.+?)\*\*\s*:?\s*$/.exec(l);
    if (h) out.push(h[1]);
  }
  return out;
}

/** Whether the document has a heading with this title (case, spaces and a trailing colon ignored). */
function hasSection(body, title) {
  const want = norm(title);
  return Boolean(want) && headings(body).some((h) => norm(h) === want);
}

/**
 * What a section of the document lists, as [text]: under the heading with this title (as hasSection finds it), up to the
 * next heading of its level or above, each list item one entry (its wrapped lines joined), or each paragraph when there
 * is no list. At most 30 entries of 500 characters. Empty when the document has no such section.
 */
function sectionItems(body, title) {
  const want = norm(title);
  if (!want) return [];
  const lines = String(body).replace(/\r\n?/g, '\n').split('\n');
  const levelOf = (l) => {
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (h) return { level: h[1].length, title: h[2] };
    const b = /^\s*\*\*(.+?)\*\*\s*:?\s*$/.exec(l);
    return b ? { level: 7, title: b[1] } : null;
  };
  const at = lines.findIndex((l) => norm(levelOf(l)?.title || '') === want);
  if (at < 0) return [];
  const level = levelOf(lines[at]).level;
  const end = lines.findIndex((l, i) => i > at && (levelOf(l)?.level || 99) <= level);
  // Subheadings inside the section only group its items: they are no item's text
  const part = lines.slice(at + 1, end < 0 ? lines.length : end).map((l) => (levelOf(l) ? '' : l));
  const item = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
  const out = [];
  if (part.some((l) => item.test(l))) {
    for (const l of part) {
      const m = item.exec(l);
      if (m) out.push(m[1]);
      else if (l.trim() && out.length) out[out.length - 1] += ` ${l.trim()}`;
    }
  } else {
    let para = '';
    for (const l of [...part, '']) {
      if (l.trim()) para += `${para ? ' ' : ''}${l.trim()}`;
      else if (para) (out.push(para), (para = ''));
    }
  }
  return out.map((t) => t.trim().slice(0, 500)).filter(Boolean).slice(0, 30);
}

// ---------- Waits and rounds ----------

const cleanHuman = (v) => Object.fromEntries(HUMAN_STEPS.filter((s) => v?.[s] === true).map((s) => [s, true]));
const cleanRounds = (key, v) => Math.max(ROUNDS[key][0], Math.min(ROUNDS[key][1], Math.floor(Number(v)) || ROUNDS[key][0]));

/** What the flow keeps to: { human, warn, stop, loopRounds }. Warning after more rounds than it stops at never shows. */
function limitsOf(cfg = {}) {
  const stop = cleanRounds('flowStopRounds', cfg.flowStopRounds ?? 15);
  return { human: cleanHuman(cfg.flowHuman), warn: Math.min(cleanRounds('flowWarnRounds', cfg.flowWarnRounds ?? 5), stop), stop, loopRounds: cleanRounds('flowLoopRounds', cfg.flowLoopRounds ?? 3) };
}

// ---------- Methods: which AI runs each step, per repository ----------

function cleanMethods(input) {
  const out = [];
  const ids = new Set();
  for (const m of Array.isArray(input) ? input.slice(0, 30) : []) {
    const name = line(m?.name, 80);
    if (!name || !AGENTS.includes(m?.agent)) continue;
    let id = typeof m.id === 'string' && ID.test(m.id) && !ids.has(m.id) ? m.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    out.push({ id, name, agent: m.agent, model: line(m.model, 200), effort: EFFORTS[m.agent].includes(m.effort) ? m.effort : '' });
  }
  return out;
}

/** The table, keeping only cells that name a kept method and a step an AI runs (a removed method empties its cells). */
function cleanStepMethods(input, methods, repos = null) {
  const ids = new Set(methods.map((m) => m.id));
  const cells = (row) => Object.fromEntries(AI_STEPS.filter((s) => typeof row?.[s] === 'string' && ids.has(row[s])).map((s) => [s, row[s]]));
  const out = { default: cells(input?.default), repos: {} };
  for (const [repo, row] of Object.entries(input?.repos && typeof input.repos === 'object' ? input.repos : {})) {
    if (repos && !repos.includes(repo)) continue;
    const c = cells(row);
    if (Object.keys(c).length) out.repos[repo] = c;
  }
  return out;
}

/** The method a step runs with for a repository (its own cell, else the default row), or null: the workspace's AI. */
function methodFor(cfg = {}, step, repo) {
  const sm = cfg.flowStepMethods || {};
  const id = sm.repos?.[repo]?.[step] || sm.default?.[step];
  const m = id && Array.isArray(cfg.flowMethods) ? cfg.flowMethods.find((x) => x.id === id) : null;
  return m && AGENTS.includes(m.agent) ? { agent: m.agent, model: m.model || '', effort: m.effort || '', name: m.name } : null;
}

// ---------- Presets ----------

// Samples a workspace can add from: what each language or framework is usually held to. Machine rules first (lint,
// structure); rules: what no machine can check
const SAMPLE_PRESETS = [
  { id: 'node', name: 'Node.js', lint: 'ESLint with the recommended rules, no warnings left.\nPrettier for formatting.', structure: 'No circular imports.\nTests next to the code they test, run with the repository\'s test command.', rules: 'Prefer the standard library to a new dependency.\nNo console.log left in library code.' },
  { id: 'rails', name: 'Ruby on Rails', lint: 'RuboCop with rubocop-rails, no offenses left.\nA custom cop for any rule below a machine can check.', structure: 'No queries in views.\nControllers call one service or model method per action.', rules: 'Business logic in models or plain Ruby objects, not controllers.\nEvery migration can be rolled back.' },
  { id: 'nuxt', name: 'Nuxt (Vue)', lint: 'ESLint with eslint-plugin-vue (recommended).\nStylelint for styles.', structure: 'logic/ holds pure functions: no imports of Vue, stores or API clients there (an ESLint no-restricted-imports rule).\nComponents get data through props or composables.', rules: 'One component per file, named in PascalCase.\nNo direct DOM access in components.' },
];

function cleanPresets(input) {
  const out = [];
  const ids = new Set();
  for (const p of Array.isArray(input) ? input.slice(0, 30) : []) {
    const name = line(p?.name, 80);
    if (!name) continue;
    let id = typeof p.id === 'string' && ID.test(p.id) && !ids.has(p.id) ? p.id : newId();
    while (ids.has(id)) id = newId();
    ids.add(id);
    out.push({ id, name, lint: text(p.lint, 4000), structure: text(p.structure, 4000), rules: text(p.rules, 4000) });
  }
  return out;
}

const presetFor = (cfg = {}, repo) => {
  const id = cfg.repos?.[repo]?.preset;
  return (id && Array.isArray(cfg.flowPresets) && cfg.flowPresets.find((p) => p.id === id)) || null;
};

// The number of rules a preset holds (one per line), for the settings' list
const ruleCount = (p) => ['lint', 'structure', 'rules'].reduce((n, k) => n + String(p[k] || '').split('\n').filter((l) => l.trim()).length, 0);

// The preset as the plan, code and loop steps read it
function presetBlock(p) {
  if (!p) return '';
  const part = (title, t) => (t ? `### ${title}\n${t}\n` : '');
  return `## The repository's rules (preset "${p.name}")
The user set these for this repository. Follow them; where the repository already checks a rule with a tool (a linter, a test), run that tool rather than judging by eye.
${part('Lint rules', p.lint)}${part('Structure rules', p.structure)}${part('Other rules', p.rules)}`;
}

// The requirement "put the preset in the repository" makes: its machine rules become the repository's own checks
function presetRequirement(p, repo) {
  const list = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => `- ${l}`).join('\n');
  return `# Add the ${p.name} rules to ${repo} as checks

## Background
The repository follows the preset "${p.name}". Rules a machine can check should be checked by one, in the repository, so every change is held to them the same way.

## What to do
${p.lint ? `Set up these lint rules, with the linter run by the repository's test command or its own script:\n${list(p.lint)}\n\n` : ''}${p.structure ? `Set up these structure rules as machine checks (lint rules on imports, or tests on the folder layout):\n${list(p.structure)}\n\n` : ''}Fix what the new checks find in the code already there, or, where that is large, turn the rule on for new code only and say so.

## Done when
- The checks run with the repository's test command and pass.
${p.rules ? `\n## Not a machine check\nThese stay rules for people and the review:\n${list(p.rules)}\n` : ''}`;
}

module.exports = {
  AI_STEPS, ASK_STEPS, HUMAN_STEPS, AGENTS, EFFORTS, isAsk, checkViews, viewsOf, headings, hasSection, sectionItems, cleanHuman, cleanRounds, limitsOf,
  cleanMethods, cleanStepMethods, methodFor, SAMPLE_PRESETS, cleanPresets, presetFor, ruleCount, presetBlock, presetRequirement,
};
