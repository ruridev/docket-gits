'use strict';

// The requirements flow's steps, a list per workspace (settings flowSteps). Loaded by the server (checks on save and
// before a run, flow.js) and the page (the settings editor shows the same problems as you edit).
//   AI steps     a slot with a step skill (layers.js): plan, code, loop, verify, show and report as docket-gits starts, and
//                steps the user adds: { id, slot, skill, name }, where slot is one of those six and says the step's
//                input and output (the skill must declare them). They can be added, removed and reordered.
//   server steps push, test, update, gate and merge keep the flow safe (design: the defense table can't be loosened
//                by a setting): each is always there once, in this order, and no AI step's output may skip one.
// The chain: each step takes what an earlier step gives, and what an AI step gives is taken by a later step (or is
// for the card: evidence, the report). A list that breaks it is refused with the first step that breaks it.

(function (root) {
  // The AI steps' shapes, as layers.js SLOTS has them (a test keeps the two the same). takes: the input, gives: what
  // its output makes ready for the steps after it
  const AI = {
    plan: { input: 'requirement', output: 'plan', gives: 'tickets' },
    code: { input: 'tickets', output: 'code', gives: 'commits' },
    loop: { input: 'flow-pull-request', output: 'findings', gives: 'findings' },
    // A review by a run that neither wrote nor fixed the change and can't change it (flow.js verify)
    verify: { input: 'flow-pull-request', output: 'findings', gives: 'findings' },
    show: { input: 'flow-head', output: 'evidence', gives: null },
    report: { input: 'flow-record', output: 'report', gives: null },
  };
  // The server's steps: what each takes and gives. Their order is also fixed outright (DEFENSE)
  const SERVER = {
    push: { input: 'commits', gives: 'flow-pull-request' },
    test: { input: 'flow-pull-request', gives: 'checks' },
    update: { input: 'checks', gives: 'flow-head' },
    gate: { input: 'flow-head', gives: 'gate' },
    merge: { input: 'gate', gives: 'flow-record' },
  };
  const DEFENSE = Object.keys(SERVER);
  // Who takes what an AI step gives (a later step must): tickets the code steps, commits the push, findings the tests
  const TAKEN_BY = { tickets: 'code', commits: 'push', findings: 'test' };
  const BUILTIN = ['plan', 'code', 'push', 'loop', 'verify', 'test', 'update', 'show', 'gate', 'merge', 'report'];
  const DEFAULT_STEPS = BUILTIN.map((id) => ({ id }));
  const MAX_STEPS = 24;
  const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
  const SKILL = /^(docket-gits:)?[a-z0-9][a-z0-9-]{0,63}$/;
  const NAME_MAX = 40;

  // The kind of a step: its own id for docket-gits' steps, else its slot
  const kindOf = (step) => (BUILTIN.includes(step.id) ? step.id : step.slot);
  const isServer = (step) => DEFENSE.includes(step.id);
  const ioOf = (step) => AI[kindOf(step)] || SERVER[kindOf(step)];
  // What a step takes (its input) and what it makes ready
  const takesOf = (step) => ioOf(step).input;
  const problem = (code, params) => ({ code, params });

  // The list as kept: entries cleaned, or { error } when one can't be read
  function cleanSteps(list) {
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_STEPS) return { error: problem('flowStepsShape', { what: `a list of 1 to ${MAX_STEPS} steps` }) };
    const out = [];
    const ids = new Set();
    for (const s of list) {
      if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !ID.test(s.id)) return { error: problem('flowStepsShape', { what: 'a step has no valid id' }) };
      if (ids.has(s.id)) return { error: problem('flowStepsShape', { what: `the step ${s.id} is there twice` }) };
      ids.add(s.id);
      if (BUILTIN.includes(s.id)) {
        out.push({ id: s.id });
        continue;
      }
      if (!AI[s.slot]) return { error: problem('flowStepsShape', { what: `the step ${s.id} has no slot of ${Object.keys(AI).join(', ')}` }) };
      const skill = typeof s.skill === 'string' ? s.skill.trim() : '';
      if (!SKILL.test(skill)) return { error: problem('flowStepsShape', { what: `the step ${s.id} has no skill` }) };
      const name = typeof s.name === 'string' ? s.name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, NAME_MAX) : '';
      out.push({ id: s.id, slot: s.slot, skill, ...(name && { name }) });
    }
    const p = chainProblem(out);
    return p ? { error: p } : { steps: out };
  }

  /**
   * Why a (clean) list breaks the flow, or null: { code, params } with params.step the step that breaks it.
   *   flowStepMissing a server step is not there
   *   flowStepFixed   a server step is out of its order (params.other: the server step it can't come before)
   *   flowStepInput   a step takes what no step before it gives (params.input)
   *   flowStepOutput  an AI step gives what no step after it takes (params.output, params.taker: the kind that would)
   */
  function chainProblem(steps) {
    for (const d of DEFENSE) if (!steps.some((s) => s.id === d)) return problem('flowStepMissing', { step: d });
    const order = steps.filter(isServer).map((s) => s.id);
    for (let i = 1; i < order.length; i++) {
      if (DEFENSE.indexOf(order[i]) < DEFENSE.indexOf(order[i - 1])) return problem('flowStepFixed', { step: order[i], other: order[i - 1] });
    }
    const ready = new Set(['requirement']);
    for (const [i, s] of steps.entries()) {
      const io = ioOf(s);
      if (!ready.has(io.input)) return problem('flowStepInput', { step: s.id, input: io.input });
      if (io.gives) ready.add(io.gives);
      const taker = !isServer(s) && TAKEN_BY[io.gives];
      if (taker && !steps.slice(i + 1).some((t) => kindOf(t) === taker)) return problem('flowStepOutput', { step: s.id, output: io.output, taker });
    }
    return null;
  }

  // English for the server's answers and logs
  function problemText(p) {
    const { step, other, input, output, taker } = p.params;
    if (p.code === 'flowStepMissing') return `${step} is a server step that keeps the flow safe: it can't be removed`;
    if (p.code === 'flowStepFixed') return `${step} is a server step that keeps the flow safe: it can't come before ${other}`;
    if (p.code === 'flowStepInput') return `the step ${step} takes ${input}, which no step before it gives`;
    if (p.code === 'flowStepOutput') return `the step ${step} gives ${output}, which no ${taker} step after it takes`;
    return `the steps can't be kept: ${p.params.what}`;
  }

  // The workspace's steps: as saved when they keep the chain, else docket-gits' own (settings of before have none)
  function stepsOf(cfg) {
    if (!Array.isArray(cfg?.flowSteps)) return DEFAULT_STEPS;
    const r = cleanSteps(cfg.flowSteps);
    return r.error ? DEFAULT_STEPS : r.steps;
  }

  // ---------- The requirements board's lanes ----------
  // A card's state on the board: not started (intake), running or waiting at one of its steps (the step's id), waiting
  // for the user after the last step (waiting), or done. Lanes map them like the review board's (lanes.js)
  const statesOf = (steps) => ['intake', ...steps.map((s) => s.id), 'waiting', 'done'];
  const DEFAULT_LANE_OF = { intake: 'intake', plan: 'plan', code: 'develop', push: 'develop', loop: 'develop', verify: 'develop', test: 'develop', update: 'merge', show: 'merge', gate: 'merge', merge: 'merge', report: 'merge', waiting: 'human', done: 'done' };
  const DEFAULT_LANE_IDS = ['intake', 'plan', 'develop', 'merge', 'human', 'done'];

  // The lanes for these steps: saved ones (lanes.requirements) fitted to them, else docket-gits' own. Fitting drops
  // states that are gone and puts a new step in the lane of the step before it, so adding a step never empties the board
  function lanesFor(saved, steps) {
    const states = statesOf(steps);
    const base = Array.isArray(saved) && saved.length ? saved : DEFAULT_LANE_IDS.map((id) => ({ id, name: '', states: Object.keys(DEFAULT_LANE_OF).filter((st) => DEFAULT_LANE_OF[st] === id) }));
    const lanes = base.map((l) => ({ id: l.id, name: l.name || '', states: (l.states || []).filter((st) => states.includes(st)) }));
    const placed = new Set();
    for (const l of lanes) l.states = l.states.filter((st) => (placed.has(st) ? false : placed.add(st)));
    for (const [i, st] of states.entries()) {
      if (placed.has(st)) continue;
      const before = states.slice(0, i).reverse().find((x) => placed.has(x));
      const lane = (before && lanes.find((l) => l.states.includes(before))) || lanes.find((l) => l.id === DEFAULT_LANE_OF[st]) || lanes[0];
      lane.states.splice(before ? lane.states.indexOf(before) + 1 : lane.states.length, 0, st);
      placed.add(st);
    }
    return lanes;
  }

  // The state of a requirement's card for the lanes: job is the current part's (null: not started)
  function stateOf(job, steps) {
    if (!job) return 'intake';
    if (job.state === 'done') return 'done';
    if (job.step === 'done' || (job.state === 'held' && job.hold === 'human' && job.after === steps[steps.length - 1]?.id)) return 'waiting';
    return steps.some((s) => s.id === job.step) ? job.step : steps[0].id;
  }

  const api = { AI, SERVER, DEFENSE, BUILTIN, DEFAULT_STEPS, MAX_STEPS, kindOf, isServer, takesOf, cleanSteps, chainProblem, problemText, stepsOf, statesOf, lanesFor, stateOf, DEFAULT_LANE_IDS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DocketFlowSteps = api;
})(this);
