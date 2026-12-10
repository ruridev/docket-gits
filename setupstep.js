'use strict';

// The setup step of a repository (layers.js SLOTS.setup): input the worktree, output { ok, output }. Whatever skill
// the repository picks, what runs in the worktree is one shell command, run by the server in the setup command's
// sandbox (runSetup in workspace.js): no credentials, the network only through the setup proxy, which lets reads of
// the registries through and adds the workspace's registry credentials outside the sandbox. The skill decides only
// which command:
//   docket-gits:step-setup (the default): the repository's setup command, as it is set;
//   a skill of the user's that declares docket-gits-command: that command, with no model;
//   any other skill of the user's that declares the step's shapes: an AI run of it reads the worktree (read-only,
//     no tools that run anything, no network but its model's) and answers with the command (planned).
// An AI's model is reached with requests the setup proxy never lets through (it only reads registries), so the AI
// itself never runs in that sandbox: only its command does.

const layers = require('./layers');
const skills = require('./skills');

// What the repository's setup step runs: { ref, kind: 'default' | 'command' | 'ai', command }
function setupPlan(cfg = {}, repo = null) {
  const ref = layers.stepRef(cfg, 'setup', repo);
  const own = repo && cfg.repos?.[repo] && typeof cfg.repos[repo] === 'object' ? cfg.repos[repo] : {};
  if (!ref || ref === skills.pluginRef(layers.SLOTS.setup.skill)) return { ref, kind: 'default', command: typeof own.setup === 'string' ? own.setup.trim() : '' };
  const declared = layers.userSkill(ref, cfg)?.decl;
  return declared?.command ? { ref, kind: 'command', command: declared.command } : { ref, kind: 'ai', command: '' };
}

/**
 * Runs the setup step of repo in the worktree ws. sandboxOf(repo): the setup sandbox (null where there is none);
 * run(cwd, command, { sandbox, unfenced }): workspace.js runSetup; plan(ref): an AI run of the skill, resolving to
 * { ok, command, error }. available: whether there is an OS sandbox here. unfenced: run without the sandbox (none here, runmode.js).
 * Resolves to the step's output { ok, output } (skipped: true when nothing could run here).
 */
async function runSetupStep({ cfg, repo, ws, sandboxOf, run, plan, available = true, unfenced = false }) {
  const problem = layers.stepProblem(cfg, 'setup', repo);
  if (problem) return { ok: false, output: layers.problemText(problem) };
  const p = setupPlan(cfg, repo);
  // Where nothing can run, nothing is asked of an AI either
  if (!available && !unfenced) return { ok: true, output: '', ...((p.command || p.kind === 'ai') && { skipped: true }) };
  let command = p.command;
  if (p.kind === 'ai') {
    const planned = await plan(p.ref);
    if (!planned?.ok) return { ok: false, output: `the setup skill ${p.ref} gave no command: ${planned?.error || 'no answer'}` };
    command = planned.command;
  }
  if (!command.trim()) return { ok: true, output: '' };
  let sandbox = null;
  try {
    sandbox = await sandboxOf(repo);
  } catch (e) {
    return { ok: false, output: `docket-gits could not start the setup sandbox: ${e.message}` };
  }
  const lease = sandbox && sandbox.lease();
  let res;
  try {
    res = await run(ws.cwd, command, { sandbox: sandbox && { ...sandbox, proxy: lease.url }, unfenced });
  } finally {
    lease?.release();
  }
  const out = { ok: res.ok === true, output: String(res.output || '') };
  const broken = layers.checkAnswer(layers.SLOTS.setup.output, out);
  if (broken) return { ok: false, output: `the setup step's answer: ${broken}` };
  return res.skipped ? { ...out, skipped: true } : out;
}

module.exports = { setupPlan, runSetupStep };
