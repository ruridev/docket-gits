// ---------- Requirements: the second flow's board, its card dialog and its settings ----------
// A requirement goes in pasted, from a file (read here, sent as text) or read by the workspace's MCP step. Its checks
// run on the draft (flowsettings.js); the card's dialog shows the text on the left and the questions on the right, and
// starting pins exactly the text shown with the answers (its hash goes with the request). After that the card moves
// along the lanes with its job; one that waits for the user stays in its lane, marked, and the dialog says what to do.
// The flow's steps and the board's lanes are the workspace's (flowsteps.js): a card sits in the lane its state is in.
// Uses app.js' helpers ($, esc, tr, api, toast, load, board, confirmTwice, armedLabel, safeUrl, ago).

// The look and names of the lanes docket-gits starts with (app.js' lanes editor uses them too)
const REQ_LANE_LOOK = { intake: ['var(--muted)', 'rf.lane.intake'], plan: ['var(--accent)', 'rf.lane.plan'], develop: ['var(--orange)', 'rf.lane.develop'], merge: ['var(--merged)', 'rf.lane.merge'], human: ['var(--warn)', 'rf.lane.human'], done: ['var(--ok)', 'rf.lane.done'] };
const reqStepsOf = (job = null) => (job?.steps?.length ? job.steps : DocketFlowSteps.stepsOf(board.config));
const reqLanes = () => DocketFlowSteps.lanesFor(board.config?.lanes?.requirements, reqStepsOf()).map((l) => ({
  ...l, label: l.name || (REQ_LANE_LOOK[l.id] ? tr(REQ_LANE_LOOK[l.id][1]) : l.id), color: REQ_LANE_LOOK[l.id]?.[0] || 'var(--muted)',
}));

let reqShown = '';
let reqAttnOnly = false;
let reqOpen = null; // { id, tab, shown }
const reqDrafts = {}; // Draft text being edited, by requirement id (kept across redraws)
const reqAnswers = {}; // Answers being written, by requirement id: { [question id]: text }
const reqSkips = {}; // Questions the user skips, by requirement id: Set of question ids

// A failure as the server keeps it (flow.js failureOf): an error to translate, or text
const reqErrHtml = (error) => (error && typeof error === 'object' ? errHtml(error) : esc(error || ''));

// How long a check or a reading has run, from its start (at): " (3 min 12 s)", or '' for one saved without it. The
// board is drawn again on every refresh, so it counts up
function runFor(at) {
  if (!at) return '';
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return tr('elapsed', { t: s < 60 ? tr('elapsed.s', { s }) : tr('elapsed.ms', { m: Math.floor(s / 60), s: s % 60 }) });
}

// Every repository of a requirement with its job, its own first ({ repo, base, job, index })
// label: the repository, and the issue a part does (flow.js splitParts)
const reqParts = (r) => [r, ...(r.more || [])].map((p, index) => ({ repo: p.repo, base: p.base, job: p.job, index, label: `${p.repo}${p.track ? ` #${p.track.issue.number}` : ''}` }));
// The part the card stands for: the first that waits, fails or runs, else the first not done, else the last
function reqCurrent(r) {
  const parts = reqParts(r);
  return parts.find((p) => ['held', 'failed', 'running'].includes(p.job?.state)) || parts.find((p) => p.job?.state !== 'done') || parts[parts.length - 1];
}

// The lane a card sits in: the one its state is in (not started, its current job's step, waiting for the user after
// the last step, done once every repository is done). A step the workspace no longer has goes with the first step's
function reqLane(r, lanes = reqLanes()) {
  const j = r.job ? reqCurrent(r).job : null;
  const state = r.job && !j ? 'done' : DocketFlowSteps.stateOf(j, reqStepsOf(j));
  const first = reqStepsOf()[0].id;
  return (lanes.find((l) => l.states.includes(state)) || lanes.find((l) => l.states.includes(first)) || lanes[0]).id;
}

// Whether the card needs the user: something to decide or answer, or a step that failed, in any repository
function reqAttn(r) {
  if (r.job) return reqParts(r).some(({ job: j }) => j && (j.state === 'held' || j.state === 'failed' || j.warn === true));
  if (r.reading?.status === 'failed') return true;
  return r.check?.status === 'failed' || (r.check?.status === 'done' && r.check.questions.length > 0 && r.check.hash === r.draftHash);
}

// A step's name: docket-gits' own in the page's language, one the user added by its name or skill
function reqStepName(id, steps) {
  if (id === 'done' || DocketFlowSteps.BUILTIN.includes(id)) return tr(`req.step.${id}`);
  const s = steps.find((x) => x.id === id);
  return s ? s.name || s.skill : id;
}
const reqStep = (step, job = null) => reqStepName(step, reqStepsOf(job));
// A state of the requirements board, for the lanes editor (app.js)
const reqStateLabel = (st, steps) => (['intake', 'waiting', 'done'].includes(st) ? tr(`st.requirements.${st}`) : reqStepName(st, steps));
// Busy: a job runs, or waits its turn while none of the others waits for the user or failed
const reqBusy = (r) => {
  const jobs = reqParts(r).map((p) => p.job);
  return jobs.some((j) => j?.state === 'running') || (r.job?.state === 'queued' && !jobs.some((j) => ['held', 'failed'].includes(j?.state)))
    || r.reading?.status === 'running' || r.check?.status === 'running';
};
// A pull request, or with git only the flow's branch
const reqPrHtml = (repo, pr) => (pr.number == null ? `${esc(repo)} <code>${esc(pr.head || '')}</code>` : `<a href="${esc(safeUrl(pr.url))}" target="docket-viewer">${esc(repo)}#${esc(pr.number)}</a>`);

// What the card says about where it is: one chip per fact
function reqChips(r, part = null) {
  const j = (part || (r.job ? reqCurrent(r) : null))?.job;
  const chip = (cls, text, title = '') => `<span class="chip${cls ? ` ${cls}` : ''}"${title ? ` title="${esc(title)}"` : ''}>${text}</span>`;
  // Its run waits for a local-model run on this PC (localgate.js), and why
  const wait = board.waits?.[`req:${r.id}`];
  const waitChip = wait ? chip('hold', esc(waitText(wait))) : '';
  if (!j) {
    if (r.reading?.status === 'running') return chip('', `<span class="spin"></span> ${tr('req.reading')}${runFor(r.reading.at)}`);
    if (r.reading?.status === 'failed') return chip('err', tr('rf.readFailedShort'));
    const c = r.check;
    if (c?.status === 'running') return chip('', `<span class="spin"></span> ${tr('rf.checking')}${runFor(c.at)}`) + waitChip;
    if (c?.status === 'failed') return chip('err', tr('rf.checkFailed'));
    if (c?.status === 'done' && c.hash === r.draftHash) return c.questions.length ? chip('hold', tr('rf.questions', { n: c.questions.length })) : chip('ok', tr('rf.ready'));
    return chip('draft', tr('rf.draft'));
  }
  const out = [];
  if (j.state === 'running') out.push(chip('', `<span class="spin"></span> ${esc(reqStep(j.step, j))}`));
  else if (j.state === 'queued') out.push(chip('', tr('req.state.queued')));
  else if (j.state === 'held') out.push(chip('hold', j.hold === 'human' ? tr('rf.waitAfter', { step: esc(reqStep(j.after, j)) }) : tr('req.state.held'), tr(`req.hold.${j.hold}`)));
  else if (j.state === 'failed') out.push(chip('err', tr('req.state.failed')));
  // Together: through its checks, waiting for the other repositories before the merges
  else if (j.state === 'ready') out.push(chip('', tr('req.state.ready')));
  else if (j.merged) out.push(chip('merged', tr('rf.mergedChip')));
  if (waitChip && !part) out.push(waitChip);
  if (j.round > 1 && j.state !== 'done') out.push(chip('', tr('req.round', { n: j.round })));
  if (j.warn && j.state !== 'done') out.push(chip('off', tr('req.warn')));
  // Merged with done conditions nothing confirmed: said on the card, the conditions are in its plan tab
  const unconfirmed = j.state === 'done' ? (j.done || []).filter((c) => DONE_UNCONFIRMED.includes(c.state)).length : 0;
  if (unconfirmed) out.push(chip('off', tr('rf.doneUnconfirmed', { n: unconfirmed })));
  if (!part && r.more?.length && r.job) {
    const c = reqCurrent(r);
    out.push(chip('', tr('rf.partOf', { n: c.index + 1, of: r.more.length + 1 })));
  }
  return out.join('');
}

function reqCard(r) {
  return `<div class="card clickable req-card${reqAttn(r) ? ' attn' : ''}" data-req-open="${esc(r.id)}" tabindex="0">
    <div class="chips">${reqParts(r).map((p) => `<span class="chip">${esc(p.label)}</span>`).join('')}</div>
    <div class="title">${esc(r.title)}</div>
    <div class="chips foot">${reqChips(r)}</div>
  </div>`;
}

function renderRequirements() {
  const list = board.requirements || [];
  const lanes = reqLanes();
  const sig = JSON.stringify([list, lang, reqAttnOnly, lanes]);
  if (sig !== reqShown) {
    reqShown = sig;
    const attn = list.filter(reqAttn).length;
    const shown = reqAttnOnly ? list.filter(reqAttn) : list;
    const repos = Object.keys(board.config.repos || {});
    $('#requirements').innerHTML = `<div class="req-bar"><h2>${tr('req.head')}</h2><span class="grow"></span>
        <button data-req-attn class="${reqAttnOnly ? 'on' : ''}" aria-pressed="${reqAttnOnly}" ${attn || reqAttnOnly ? '' : 'disabled'}>${tr('rf.attn', { n: attn })}</button></div>
      <p class="muted">${tr('req.help')}</p>
      <div class="board req-board">${lanes.map((l) => {
        const cards = shown.filter((r) => reqLane(r, lanes) === l.id).sort((a, b) => b.createdAt - a.createdAt);
        // New requirements start in the lane of the cards not started yet
        const add = l.states.includes('intake') ? `<span class="grow"></span><button data-req-new ${repos.length ? '' : `disabled title="${esc(tr('req.noRepos'))}"`}>${tr('rf.add')}</button>` : '';
        return `<section class="lane" data-req-lane="${esc(l.id)}"><h2><span class="dot" style="border-color:${l.color}"></span>${esc(l.label)}<span class="count">${cards.length}</span>${add}</h2>
          ${cards.map(reqCard).join('') || `<div class="muted" style="padding:4px">${tr('none')}</div>`}</section>`;
      }).join('')}</div>
      ${repos.length ? '' : `<p><a href="#settings">${tr('req.noRepos')}</a></p>`}`;
  }
  if (reqOpen && $('#req-dlg').open) renderReqDialog();
}

// ---------- The card's dialog ----------

function reqQuestion(r, q) {
  const answer = reqAnswers[r.id]?.[q.id] ?? '';
  const skipped = reqSkips[r.id]?.has(q.id);
  return `<div class="finding req-q">
    <div class="head"><b>${esc(q.name)}</b>${q.required ? `<span class="chip hold">${tr('rf.required')}</span>` : ''}</div>
    <p>${q.how === 'section' ? tr('rf.needSection', { title: esc(q.title) }) : esc(q.text)}</p>
    ${q.why ? `<p class="muted">${esc(q.why)}</p>` : ''}
    ${q.quote ? `<blockquote class="muted">${esc(q.quote)}</blockquote>` : ''}
    <textarea data-req-answer="${esc(q.id)}" rows="3" ${skipped ? 'disabled' : ''} placeholder="${esc(tr('rf.answerPh'))}">${esc(answer)}</textarea>
    ${q.required ? '' : `<label class="muted"><input type="checkbox" data-req-skip="${esc(q.id)}" ${skipped ? 'checked' : ''}> ${tr('rf.skip')}</label>`}
  </div>`;
}

// Before the start gate: the text on the left, the checks' questions on the right, the start at the bottom
function reqIntakeBody(r) {
  const reading = r.reading?.status === 'running';
  const edited = reqDrafts[r.id] !== undefined && reqDrafts[r.id] !== r.draft;
  const c = r.check;
  const current = c && c.hash === r.draftHash && !edited;
  let side;
  if (reading || !r.draft.trim()) side = `<p class="muted">${tr('rf.noText')}</p>`;
  else if (edited || !c) side = `<p class="muted">${tr('rf.saveToCheck')}</p>`;
  else if (c.status === 'running') side = `<p class="muted"><span class="spin"></span> ${tr('rf.checking')}${runFor(c.at)}</p><p class="muted">${tr('run.atOnce')}</p>`;
  else if (c.status === 'failed') side = `<div class="banner" style="margin:0 0 8px">${tr('rf.checkFailedMsg', { msg: reqErrHtml(c.error) })}</div>`;
  else {
    const qs = current ? c.questions : [];
    side = `${qs.length ? `<p>${tr('rf.questionsHelp', { n: qs.length })}</p>${qs.map((q) => reqQuestion(r, q)).join('')}` : `<p>${tr('rf.noQuestions')}</p>`}
      ${c.passed.length ? `<details><summary class="muted">${tr('rf.passed', { n: c.passed.length })}</summary><ul>${c.passed.map((p) => `<li>${esc(p.name)}${p.verdict === 'na' ? ` <span class="muted">${tr('rf.notApplies')}</span>` : ''}${p.note ? `<div class="muted">${esc(p.note)}</div>` : ''}</li>`).join('')}</ul></details>` : ''}`;
  }
  const src = r.source.kind === 'mcp' ? `MCP: ${esc(r.source.ref)}` : r.source.kind === 'file' ? `${tr('req.kind.file')}: ${esc(r.source.name)}` : tr('req.kind.paste');
  const canStart = !reading && current && c.status === 'done' && r.draft.trim();
  return {
    body: `${r.reading?.status === 'failed' ? `<div class="banner" style="margin:0 0 8px">${tr('req.readFailed', { msg: reqErrHtml(r.reading.error) })} <button data-req-read="${esc(r.id)}">${tr('req.readAgain')}</button></div>` : ''}
      <div class="req-split">
        <div><div class="muted">${src}</div>${reading ? `<p class="muted"><span class="spin"></span> ${tr('req.reading')}</p>` : `<textarea class="req-draft" data-req-draft="${esc(r.id)}" rows="20" spellcheck="false">${esc(reqDrafts[r.id] ?? r.draft)}</textarea>`}</div>
        <div class="req-qs">${side}</div>
      </div>`,
    foot: `${reqBusy(r) ? '' : `<button data-req-del="${esc(r.id)}">${armedLabel(`req-del:${r.id}`, tr('req.delete'), tr('req.confirmDelete'))}</button>`}
      <span style="flex:1"></span><span class="muted">${tr('req.startHelp')}</span>
      ${reading || c?.status === 'running' ? '' : `<button data-req-check="${esc(r.id)}">${tr('rf.checkAgain')}</button>`}
      ${reading ? '' : `<button data-req-save="${esc(r.id)}" ${edited ? '' : 'disabled'}>${tr('save')}</button>`}
      <button class="primary" data-req-start="${esc(r.id)}" ${canStart ? '' : 'disabled'}>${tr('req.start')}</button>`,
  };
}

// A failure that came back round after round (repeats.js signature: test:, tests: or file:)
function failureHtml(sig) {
  const [kind, ...rest] = String(sig).split(':');
  const what = `<code>${esc(rest.join(':'))}</code>`;
  return kind === 'test' ? what : tr(kind === 'tests' ? 'rf.sig.tests' : kind === 'done' ? 'rf.sig.done' : 'rf.sig.file', { what });
}
// What a round's reviews left that asks for a change: the loop's, and the independent review's (verify) when it ran
function roundFindingsHtml(rd) {
  if (!rd.findings) return '—';
  const loop = rd.findings.filter((f) => f.by !== 'verify').length;
  if (!rd.verify) return String(loop);
  if (rd.verify === 'skipped') return `${loop} <div class="muted">${tr('rf.verifySkipped')}</div>`;
  const by = rd.verify.by ? esc(rd.verify.by) : tr('rf.s.wsAi');
  return `${loop} <div class="muted">${tr('rf.verifyFound', { n: rd.findings.length - loop, by })}${rd.verify.same ? ` <span class="chip off">${tr('rf.sameAi')}</span>` : ''}</div>`;
}

// The done conditions' states that nothing confirmed (donechecks.js)
const DONE_UNCONFIRMED = ['unknown', 'not shown', 'none'];
// The requirement's done conditions, how each is checked and what came of it (only when the flow has them)
function doneTableHtml(done) {
  if (!done?.length) return '';
  const how = (c) => (c.check === 'test' ? c.tests.map((t) => `<code>${esc(t)}</code>`).join(' ') : c.check === 'show' ? esc(c.how) : '');
  const look = { passed: 'ok', shown: 'ok', missing: 'err', elsewhere: '' };
  return `<h4>${tr(done[0].from === 'plan' ? 'rf.doneFromPlan' : 'rf.done')}</h4>
    <table class="repos req-done"><tbody>${done.map((c) => `<tr><td>${c.n}</td><td class="req-text">${esc(c.text)}</td><td>${how(c)}</td><td><span class="chip ${look[c.state] ?? 'off'}">${tr(`rf.done.${c.state.replace(' ', '_')}`)}</span></td></tr>`).join('')}</tbody></table>`;
}

// A round that checked the premise of the fixes before it: what came back, and what the check showed
function premiseHtml(p) {
  const head = `${tr('rf.premise')}: ${p.signatures.map(failureHtml).join(', ')}`;
  const body = p.missing ? tr('rf.premiseMissing') : `${esc(p.assumed)} → ${esc(p.check)}: ${esc(p.result)} <span class="chip ${p.held ? 'ok' : 'off'}">${tr(p.held ? 'rf.premiseHeld' : 'rf.premiseWrong')}</span>`;
  return `<div class="muted">${head}</div><div>${body}</div>`;
}

// What the user decides on a card that waits for them, above everything else
function reqDecision(r) {
  const many = Boolean(r.more?.length);
  return reqParts(r).map(({ label: name, base, job: j, index }) => {
    if (!j) return '';
    const where = many ? `<b>${esc(name)}</b>: ` : '';
    // Retry runs the failed step again with what the steps before it made; a start over plans again
    if (j.state === 'failed') return `<div class="req-decide err"><p>${where}${tr('req.failed', { msg: reqErrHtml(j.error) })}</p><div class="pending-actions"><button class="primary" data-req-held="retry" data-req="${esc(r.id)}" data-req-part="${index}">${tr('req.retry', { step: esc(reqStep(j.step, j)) })}</button><button data-req-restart="${esc(r.id)}">${armedLabel(`req-restart:${r.id}`, tr('req.restart'), tr('req.confirmRestart'))}</button></div></div>`;
    if (j.state !== 'held') return '';
    const risky = j.gate?.risky?.length && ['gate', 'risky_push'].includes(j.hold) ? `<p class="muted">${tr('req.risky', { files: j.gate.risky.map((f) => `<code>${esc(f)}</code>`).join(', ') })}</p>` : '';
    // Only tests that fail on the base branch too failed: which, where they are reported, and merge as it is or test again
    if (['unrelated', 'unrelated_wait'].includes(j.hold)) {
      const u = j.unrelated || { names: [] };
      const fix = u.requirement && (board.requirements || []).find((x) => x.id === u.requirement);
      return `<div class="req-decide"><p>${where}${tr(`req.hold.${j.hold}`)}</p><ul>${u.names.map((n) => `<li><code>${esc(n)}</code></li>`).join('')}</ul>
      <p class="muted">${u.issue?.url ? `<a href="${esc(u.issue.url)}" target="_blank" rel="noopener">#${esc(u.issue.number)}</a> ` : ''}${fix ? `<button data-req-open="${esc(fix.id)}">${esc(fix.title)}</button>` : ''}</p>
      <div class="pending-actions"><button class="primary" data-req-held="approve" data-req="${esc(r.id)}" data-req-part="${index}">${tr('req.mergeAsIs')}</button>
      <button data-req-held="resume" data-req="${esc(r.id)}" data-req-part="${index}">${tr('req.testAgain')}</button></div></div>`;
    }
    // Tests failed and whether they are the change's own couldn't be told: why, then fix them as its own or test again
    if (j.hold === 'base_unknown') {
      const why = j.baseUnknown?.why === 'run' ? tr('rf.baseUnknown.run', { base: esc(base || ''), error: esc(j.baseUnknown.error || '') }) : tr('rf.baseUnknown.names');
      return `<div class="req-decide"><p>${where}${tr('req.hold.base_unknown')}</p><p class="muted">${why}</p>
      <div class="pending-actions"><button class="primary" data-req-held="resume" data-req="${esc(r.id)}" data-req-part="${index}">${tr('req.testAgain')}</button>
      <button data-req-held="approve" data-req="${esc(r.id)}" data-req-part="${index}">${tr('req.ownFailures')}</button></div></div>`;
    }
    const approve = ['gate', 'risky_push', 'human', 'roadmap'].includes(j.hold);
    const label = j.hold === 'gate' ? 'req.approveMerge' : j.hold === 'risky_push' ? 'req.approvePush' : ['human', 'roadmap'].includes(j.hold) ? 'rf.goOn' : 'req.resume';
    // The issues the plan drafted: open their plan on the roadmap to review and apply them
    // Several repositories wait on the last part, whichever part drafted
    const draft = j.hold === 'roadmap' && (j.draft || reqParts(r).map((p) => p.job?.draft).find(Boolean));
    const roadmap = draft ? `<button data-req-roadmap="${esc(draft.file)}" data-req-project="${esc(draft.project)}">${tr('rf.openRoadmap')}</button>` : '';
    const stuck = j.hold === 'repeat' && j.stuck?.length ? `<ul>${j.stuck.map((s) => `<li>${failureHtml(s)}</li>`).join('')}</ul>` : '';
    return `<div class="req-decide"><p>${where}${j.hold === 'human' ? tr('rf.hold.human', { step: esc(reqStep(j.after)) }) : tr(j.hold === 'roadmap' && j.notApplied ? 'req.hold.roadmapApply' : `req.hold.${j.hold}`)}</p>${risky}${stuck}
      <div class="pending-actions">${roadmap}<button class="primary" data-req-held="${approve ? 'approve' : 'resume'}" data-req="${esc(r.id)}" data-req-part="${index}">${tr(label)}</button>
      <button data-req-restart="${esc(r.id)}">${armedLabel(`req-restart:${r.id}`, tr('req.restart'), tr('req.confirmRestart'))}</button></div></div>`;
  }).join('');
}

const REQ_TABS = ['report', 'progress', 'requirement', 'plan'];
// What the show step showed (its items, the way the user composed it), on the head it was shown on
const evidenceHtml = (j) => (j.evidence?.items?.length ? `<h4>${tr('rf.evidence')} <code>${esc(String(j.evidence.sha || '').slice(0, 7))}</code></h4>
  <ul>${j.evidence.items.map((e) => `<li><b>${esc(e.title)}</b> <span class="muted">(${esc(e.how)})</span><div class="req-text">${esc(e.result)}</div>${e.files?.length ? `<div class="muted">${e.files.map((f) => `<code>${esc(f)}</code>`).join(', ')}</div>` : ''}</li>`).join('')}</ul>` : '');
function reqTabBody(r, tab, part) {
  const j = part.job;
  if (!j) return '';
  const issues = `${j.issues?.length ? `<p>${tr('req.issues', { list: j.issues.map((i) => `<a href="${esc(safeUrl(i.url))}" target="docket-viewer">${i.repo && i.repo !== part.repo ? esc(i.repo) : ''}#${esc(i.number)}</a>`).join(', ') })}</p>` : ''}${j.issueError ? `<p class="muted">${tr('req.issueError', { msg: esc(j.issueError) })}</p>` : ''}`;
  if (tab === 'report') {
    return `${j.merged ? `<p>${j.pr ? `${reqPrHtml(part.repo, j.pr)} ` : ''}${tr('req.merged', { sha: esc(String(j.merged.sha).slice(0, 7)) })}</p>` : ''}
      ${j.report ? `<h4>${esc(j.report.title)}</h4><div class="pending-body req-text">${esc(j.report.body)}</div>` : `<p class="muted">${tr('rf.noReport')}</p>`}${evidenceHtml(j)}${issues}`;
  }
  if (tab === 'requirement') {
    const answered = Object.keys(r.answers || {}).length;
    const tracked = r.from?.issue && !r.from.requirement ? r.from.issue : null;
    return `${tracked ? `<p>${tr('req.tracked', { link: `<a href="${esc(safeUrl(tracked.url))}" target="docket-viewer">${esc(tracked.repo)}#${esc(tracked.number)}</a>` })}</p>` : ''}<p class="muted">${tr('req.pinned', { hash: esc(r.pinned.hash.slice(0, 12)) })}${answered || r.skipped?.length ? ` ${tr('rf.answered', { n: answered, s: r.skipped?.length || 0 })}` : ''}</p>
      <div class="pending-body req-text">${esc(r.pinned.text)}</div>`;
  }
  if (tab === 'plan') {
    if (!j.plan) return `<p class="muted">${tr('rf.noPlan')}</p>`;
    return `<div class="pending-body req-text">${esc(j.plan)}</div>
      ${doneTableHtml(j.done)}
      <h4>${tr('rf.tickets', { n: j.tickets.length })}</h4><ol>${j.tickets.map((t) => `<li><b>${esc(t.title)}</b><div class="muted req-text">${esc(t.body)}</div></li>`).join('')}</ol>
      ${j.open?.length ? `<h4>${tr('rf.open')}</h4><ul>${j.open.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}${issues}`;
  }
  const rows = j.rounds.map((rd) => `<tr><td>${rd.round}</td><td class="req-text">${rd.premise ? premiseHtml(rd.premise) : ''}${esc(rd.code || '—')}</td>
    <td>${rd.tests ? `<span class="chip ${rd.tests.pass ? 'ok' : 'err'}">${tr(rd.tests.pass ? 'req.testsPass' : 'req.testsFail')}</span>${rd.done?.total ? ` <div class="muted">${tr('rf.doneCount', { passed: rd.done.passed, total: rd.done.total })}</div>` : ''}` : '—'}</td>
    <td>${roundFindingsHtml(rd)}</td></tr>`).join('');
  // The run going on now (live) and those that ended open in the log dialog, read again while it runs
  const logButton = (log, label) => `<button data-flow-log="${esc(log)}" data-flow-req="${esc(r.id)}">${label}</button>`;
  return `<div class="form-row"><label>${tr('rf.now')}</label><div class="chips">${reqChips(r, part)}<span class="chip">${esc(reqStep(j.step, j))}</span>${j.live ? logButton(j.live.log, tr('log')) : ''}</div></div>
    ${j.pr ? `<div class="form-row"><label>${tr('rf.pr')}</label><span>${reqPrHtml(part.repo, j.pr)}</span></div>` : ''}
    ${j.gate ? `<div class="form-row"><label>${tr('rf.gate')}</label><span>${j.gate.off ? tr('rf.gateOff') : j.gate.risky.length ? `${j.gate.risky.map((f) => `<code>${esc(f)}</code>`).join(' ')}${j.gate.approved ? ` <span class="chip ok">${tr('rf.approved')}</span>` : ''}` : tr('rf.gateClear')}</span></div>` : ''}
    ${rows ? `<table class="repos req-rounds"><thead><tr><th>${tr('rf.round')}</th><th>${tr('rf.code')}</th><th>${tr('rf.tests')}</th><th>${tr('rf.findings')}</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    ${j.logs?.length ? `<details><summary class="muted">${tr('rf.logs', { n: j.logs.length })}</summary><ul>${j.logs.map((l) => `<li>${logButton(l, `<code>${esc(l)}</code>`)}</li>`).join('')}</ul></details>` : ''}`;
}

function renderReqDialog() {
  const dlg = $('#req-dlg');
  const r = (board.requirements || []).find((x) => x.id === reqOpen?.id);
  if (!r) {
    reqOpen = null;
    return dlg.open && dlg.close();
  }
  const sig = JSON.stringify([r, lang, reqOpen.tab, reqOpen.part, armed?.id]);
  // Don't redraw under the user's typing
  if (sig === reqOpen.shown || (dlg.open && dlg.contains(document.activeElement) && document.activeElement.matches('textarea, input'))) return;
  reqOpen.shown = sig;
  const head = `<div class="dlg-head"><h3>${esc(r.title)}</h3>${reqParts(r).map((p) => `<span class="chip">${esc(p.label)}</span><span class="chip">${tr('rf.into', { base: esc(p.base) })}</span>`).join('')}<button data-close>${tr('close')}</button></div>`;
  if (!r.pinned) {
    const { body, foot } = reqIntakeBody(r);
    dlg.innerHTML = `${head}<div class="dlg-body">${body}</div><div class="dlg-foot">${foot}</div>`;
    return;
  }
  const parts = reqParts(r);
  const part = parts[reqOpen.part] || (r.job ? reqCurrent(r) : parts[0]);
  const tab = REQ_TABS.includes(reqOpen.tab) ? reqOpen.tab : (part.job?.report || part.job?.state === 'done' ? 'report' : 'progress');
  // Over several repositories: which one the tabs show, and how they merge
  const pick = r.more?.length ? `<div class="form-row"><label>${tr('req.parts')}</label><div class="seg" role="tablist">${parts.map((p) => `<button role="tab" aria-selected="${p.index === part.index}" class="${p.index === part.index ? 'on' : ''}" data-req-part-tab="${p.index}">${esc(p.label)}</button>`).join('')}</div>
      <span class="muted">${tr(`req.mergeMode.${r.mergeMode === 'each' ? 'each' : 'together'}`)}</span></div>` : '';
  dlg.innerHTML = `${head}<div class="dlg-body">${r.job ? reqDecision(r) : ''}${pick}
      <div class="seg req-tabs" role="tablist">${REQ_TABS.map((t) => `<button role="tab" aria-selected="${t === tab}" class="${t === tab ? 'on' : ''}" data-req-tab="${t}">${tr(`rf.tab.${t}`)}</button>`).join('')}</div>
      <div class="req-tab">${reqTabBody(r, tab, part)}</div></div>
    <div class="dlg-foot">${reqBusy(r) ? '' : `<button data-req-del="${esc(r.id)}">${armedLabel(`req-del:${r.id}`, tr('req.delete'), tr('req.confirmDelete'))}</button>`}<span style="flex:1"></span><button data-close>${tr('close')}</button></div>`;
}

function openReqDialog(id) {
  reqOpen = { id, tab: null, part: null, shown: '' };
  renderReqDialog();
  if (!$('#req-dlg').open) $('#req-dlg').showModal();
}

// ---------- A new requirement ----------

// A repository's merge target the user confirmed in the settings, else main
const baseOf = (repo) => board.config.repos?.[repo]?.base || 'main';

function openReqNew() {
  const dlg = $('#req-new-dlg');
  const repos = Object.keys(board.config.repos || {});
  const mcp = board.config.flowMcp?.name && board.config.flowMcp?.server && board.config.flowMcp?.tools?.length;
  dlg.innerHTML = `<div class="dlg-head"><h3>${tr('rf.newTitle')}</h3><button data-close>${tr('close')}</button></div>
    <div class="dlg-body req-new">
      <div class="form-row"><label>${tr('repo')}</label><select data-reqf="repo">${repos.map((r) => `<option>${esc(r)}</option>`).join('')}</select></div>
      <div class="form-row"><label>${tr('req.base')}</label><input data-reqf="base" value="${esc(baseOf(repos[0]))}" spellcheck="false"></div>
      <div class="form-row"><label>${tr('req.more')}</label><textarea data-reqf="more" rows="2" spellcheck="false" placeholder="${esc(tr('req.morePh'))}"></textarea></div>
      <div class="form-row"><label>${tr('req.issue')}</label><input data-reqf="issue" spellcheck="false" placeholder="${esc(tr('req.issuePh'))}" title="${esc(tr('req.issueHelp'))}"></div>
      <div class="form-row"><label>${tr('req.title')}</label><input data-reqf="title" maxlength="200" placeholder="${esc(tr('req.titlePh'))}"></div>
      <div class="form-row"><label>${tr('req.from')}</label><select data-reqf="kind"><option value="paste">${tr('req.kind.paste')}</option><option value="file">${tr('req.kind.file')}</option><option value="mcp" ${mcp ? '' : 'disabled'}>MCP${mcp ? ` (${esc(board.config.flowMcp.name)})` : ''}</option></select></div>
      <div data-reqf-for="paste"><textarea data-reqf="text" rows="12" spellcheck="false" placeholder="${esc(tr('req.textPh'))}"></textarea></div>
      <div data-reqf-for="file" hidden><input type="file" data-reqf="file" accept=".md,.markdown,.txt,text/plain,text/markdown"></div>
      <div data-reqf-for="mcp" hidden><input data-reqf="ref" spellcheck="false" placeholder="${esc(tr('req.refPh'))}"></div>
      <p class="muted">${tr('rf.newHelp')}</p>
    </div>
    <div class="dlg-foot"><span style="flex:1"></span><button data-close>${tr('cancel')}</button><button class="primary" data-req-add>${tr('req.add')}</button></div>`;
  dlg.showModal();
}

document.addEventListener('change', (ev) => {
  if (ev.target.matches?.('[data-reqf="repo"]')) {
    const base = document.querySelector('#req-new-dlg [data-reqf="base"]');
    if (base) base.value = baseOf(ev.target.value);
  }
  if (ev.target.matches?.('[data-reqf="kind"]')) {
    for (const el of document.querySelectorAll('[data-reqf-for]')) el.hidden = el.dataset.reqfFor !== ev.target.value;
  }
  if (ev.target.matches?.('[data-req-skip]') && reqOpen) {
    const set = (reqSkips[reqOpen.id] ||= new Set());
    if (ev.target.checked) set.add(ev.target.dataset.reqSkip);
    else set.delete(ev.target.dataset.reqSkip);
    const area = ev.target.closest('.req-q')?.querySelector('textarea');
    if (area) area.disabled = ev.target.checked;
  }
});
document.addEventListener('input', (ev) => {
  const id = ev.target.dataset?.reqDraft;
  if (id) {
    reqDrafts[id] = ev.target.value;
    // Edited text has to be saved and checked again before it can start
    const r = (board.requirements || []).find((x) => x.id === id);
    const dlg = $('#req-dlg');
    for (const b of dlg.querySelectorAll('[data-req-start]')) b.disabled = true;
    for (const b of dlg.querySelectorAll('[data-req-save]')) b.disabled = reqDrafts[id] === r?.draft;
  }
  if (ev.target.dataset?.reqAnswer && reqOpen) (reqAnswers[reqOpen.id] ||= {})[ev.target.dataset.reqAnswer] = ev.target.value;
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target.matches?.('[data-req-open]')) openReqDialog(ev.target.dataset.reqOpen);
});
const readFileText = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error(tr('req.fileFailed')));
  r.readAsText(file);
});
// The hash the start gate pins: of exactly the text on screen (SHA-256 hex, as the server computes it)
const sha256Hex = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-req-open], [data-flow-log], [data-req-new], [data-req-attn], [data-req-tab], [data-req-part-tab], #req-dlg [data-close], #req-new-dlg [data-close], [data-req-add], [data-req-start], [data-req-save], [data-req-check], [data-req-held], [data-req-restart], [data-req-del], [data-req-read], [data-req-roadmap]');
  if (!t) return;
  // The roadmap opens the plan the flow drafted issues in (plan.js keeps the open plan per Project)
  if (t.dataset.reqRoadmap) {
    plSet('project', t.dataset.reqProject);
    plSet(`file:${t.dataset.reqProject}`, t.dataset.reqRoadmap);
    reqOpen = null;
    if ($('#req-dlg').open) $('#req-dlg').close();
    location.hash = '#plan';
    return;
  }
  if (t.dataset.reqOpen) return openReqDialog(t.dataset.reqOpen);
  if (t.dataset.flowLog) return openLogAt(`/api/flow/log?id=${encodeURIComponent(t.dataset.flowReq)}&log=${encodeURIComponent(t.dataset.flowLog)}`);
  if (t.matches('[data-req-new]')) return openReqNew();
  if (t.matches('[data-req-attn]')) {
    reqAttnOnly = !reqAttnOnly;
    return renderRequirements();
  }
  if (t.dataset.reqTab) {
    reqOpen.tab = t.dataset.reqTab;
    return renderReqDialog();
  }
  if (t.dataset.reqPartTab) {
    reqOpen.part = Number(t.dataset.reqPartTab);
    return renderReqDialog();
  }
  if (t.matches('[data-close]')) {
    if (t.closest('#req-dlg')) reqOpen = null;
    return t.closest('dialog').close();
  }
  const call = async (path, body, ok) => {
    t.disabled = true;
    try {
      const res = await api(path, { method: 'POST', body });
      if (ok) toast(ok, true);
      return res;
    } catch (err) {
      toast(err.message);
      t.disabled = false;
      return null;
    } finally {
      reqShown = '';
      if (reqOpen) reqOpen.shown = '';
      await load();
    }
  };
  if (t.matches('[data-req-add]')) {
    const f = (k) => document.querySelector(`#req-new-dlg [data-reqf="${k}"]`);
    const kind = f('kind').value;
    const body = { repo: f('repo').value, base: f('base').value.trim(), title: f('title').value.trim(), kind };
    // Further repositories, one a line: owner/name and the branch to merge into (main when left out)
    const more = f('more').value.split('\n').map((l) => l.trim().split(/\s+/)).filter((w) => w[0]).map(([repo, base]) => ({ repo, base: base || baseOf(repo) }));
    if (more.length) body.more = more;
    if (f('issue').value.trim()) body.issue = f('issue').value.trim();
    if (kind === 'paste') body.text = f('text').value;
    if (kind === 'mcp') body.ref = f('ref').value.trim();
    if (kind === 'file') {
      const file = f('file').files?.[0];
      if (!file) return toast(tr('req.pickFile'));
      try {
        body.text = await readFileText(file);
      } catch (err) {
        return toast(err.message);
      }
      body.name = file.name;
    }
    const made = await call('/api/requirements', body, tr('req.added'));
    if (!made) return;
    $('#req-new-dlg').close();
    return openReqDialog(made.id);
  }
  const id = t.dataset.reqSave || t.dataset.reqStart || t.dataset.reqCheck || t.dataset.req || t.dataset.reqRestart || t.dataset.reqDel || t.dataset.reqRead;
  if (t.dataset.reqSave) {
    await call('/api/requirements/draft', { id, text: reqDrafts[id] ?? '' }, tr('saved'));
    delete reqDrafts[id];
    return;
  }
  if (t.dataset.reqCheck) return call('/api/requirements/check', { id });
  if (t.dataset.reqStart) {
    const r = (board.requirements || []).find((x) => x.id === id);
    const qs = r?.check?.questions || [];
    const skipped = [...(reqSkips[id] || [])].filter((q) => qs.some((x) => x.id === q && !x.required));
    const answers = Object.fromEntries(qs.filter((q) => !skipped.includes(q.id) && reqAnswers[id]?.[q.id]?.trim()).map((q) => [q.id, reqAnswers[id][q.id]]));
    const missing = qs.find((q) => !answers[q.id] && !skipped.includes(q.id));
    if (missing) return toast(tr('rf.answerFirst', { name: esc(missing.name) }));
    const seen = await sha256Hex(r?.draft ?? '');
    if (await call('/api/requirements/start', { id, seen, answers, skipped, lang }, tr('req.started'))) {
      delete reqAnswers[id];
      delete reqSkips[id];
      reqOpen = { id, tab: 'progress', part: null, shown: '' };
    }
    return;
  }
  if (t.dataset.reqHeld) return call('/api/requirements/held', { id, action: t.dataset.reqHeld, ...(t.dataset.reqPart && { part: Number(t.dataset.reqPart) }) });
  if (t.dataset.reqRead) return call('/api/requirements/read', { id });
  if (t.dataset.reqRestart) {
    if (!confirmTwice(t, `req-restart:${id}`, tr('req.confirmRestart'))) return;
    return call('/api/requirements/restart', { id });
  }
  if (t.dataset.reqDel) {
    if (!confirmTwice(t, `req-del:${id}`, tr('req.confirmDelete'))) return;
    await call('/api/requirements/delete', { id });
    reqOpen = null;
    if ($('#req-dlg').open) $('#req-dlg').close();
  }
});

// ---------- Settings: the requirements flow's pane ----------
// Edits the settings dialog's working copy (cfg); saved with the rest. app.js calls html() to draw the pane, and
// input() / click() for its events: they return true when the pane must be drawn again

const FLOW_AI_STEPS = ['check', 'plan', 'code', 'loop', 'verify', 'show', 'report'];
const FLOW_ASK_STEPS = ['check', 'report'];
const FLOW_HUMAN_STEPS = ['plan', 'code', 'loop', 'test', 'report'];
const FLOW_EFFORTS = { claude: ['', 'low', 'medium', 'high', 'xhigh', 'max'], hermes: ['', 'none', 'low', 'medium', 'high'], opencode: [''] };
const flowViewsOf = (cfg) => (Array.isArray(cfg.flowViews) ? cfg.flowViews : board.flow?.samples || []);

// ---- The flow's steps (flowsteps.js): AI steps can be added, removed and moved; the server's steps stay as they are ----
const FLOW_KINDS = Object.keys(DocketFlowSteps.AI);
// The step skills that fit a kind of step: the plugin's and the user's own that declare its input and output (sk: the
// settings dialog's /api/skills/app answer). Skills kept from older settings belong to the review flow's steps only
function flowStepSkills(kind, sk) {
  const io = DocketFlowSteps.AI[kind];
  const fits = (s) => !s.kept && s.layer === 'step' && s.input === io.input && s.output === io.output;
  return [...(sk?.skills || []).filter(fits).map((s) => `docket-gits:${s.name}`), ...(sk?.user || []).filter(fits).map((s) => s.name)];
}
// What breaks the steps being edited, in the page's language (null: they keep the chain)
function flowStepsProblem(list) {
  const r = DocketFlowSteps.cleanSteps(list);
  if (!r.error) return null;
  const p = { ...r.error.params };
  for (const k of ['step', 'other']) if (p[k]) p[k] = reqStepName(p[k], list);
  if (p.taker) p.taker = reqStepName(p.taker, list);
  return tr(`err.${r.error.code}`, p);
}
function flowStepsHtml(cfg, sk) {
  const list = DocketFlowSteps.stepsOf({ flowSteps: Array.isArray(cfg.flowSteps) ? cfg.flowSteps : null });
  const steps = Array.isArray(cfg.flowSteps) ? cfg.flowSteps : list;
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const rows = steps.map((s, i) => {
    const kind = DocketFlowSteps.kindOf(s);
    const server = DocketFlowSteps.isServer(s);
    const io = DocketFlowSteps.AI[kind];
    const own = !DocketFlowSteps.BUILTIN.includes(s.id);
    const name = own ? `<input data-fst="name" data-fst-i="${i}" maxlength="40" value="${esc(s.name || '')}" placeholder="${esc(s.skill || '')}" aria-label="${esc(tr('rf.st.name'))}"> <span class="muted">${tr(`rf.ai.${kind}`)}</span>` : esc(tr(`req.step.${s.id}`));
    const skill = server ? `<span class="muted">${tr('rf.st.fixed')}</span>`
      : own ? `<select data-fst="skill" data-fst-i="${i}" aria-label="${esc(tr('rf.st.skill'))}">${[...new Set([...(s.skill ? [s.skill] : []), ...flowStepSkills(kind, sk)])].map((ref) => opt(ref, ref, s.skill)).join('')}</select>`
        : `<span class="muted">${tr('rf.st.slotSkill')}</span>`;
    const btns = server ? '' : `<button data-fst-move="-1" data-fst-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(tr('lanes.moveUp'))}">↑</button><button data-fst-move="1" data-fst-i="${i}" ${i === steps.length - 1 ? 'disabled' : ''} aria-label="${esc(tr('lanes.moveDown'))}">↓</button><button data-fst-del data-fst-i="${i}">${tr('lanes.remove')}</button>`;
    return `<tr><td>${i + 1}</td><td>${name}${server ? ` <span class="chip">${tr('rf.st.server')}</span>` : ''}</td><td>${io ? `<code>${io.input}</code> → <code>${io.output}</code>` : '<span class="muted">—</span>'}</td><td>${skill}</td><td class="lane-btns">${btns}</td></tr>`;
  }).join('');
  const problem = flowStepsProblem(steps);
  return `<h4>${tr('rf.st.title')}</h4>
      <p class="muted">${tr('rf.st.help')}</p>
      <table class="repos flow-steps"><thead><tr><th></th><th>${tr('rf.st.step')}</th><th>${tr('sk.io')}</th><th>${tr('rf.st.skill')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${problem ? `<p class="chip err" data-fst-problem>${esc(problem)}</p>` : ''}
      <p><select data-fst-kind aria-label="${esc(tr('rf.st.kind'))}">${FLOW_KINDS.map((k) => opt(k, tr(`rf.ai.${k}`), '')).join('')}</select> <button data-fst-add ${steps.length >= DocketFlowSteps.MAX_STEPS ? 'disabled' : ''}>${tr('rf.st.add')}</button> <button data-fst-reset ${Array.isArray(cfg.flowSteps) ? '' : 'disabled'}>${tr('rf.st.reset')}</button></p>`;
}
// The steps as an editable list in cfg (a copy of docket-gits' own the first time)
const flowStepsEdit = (cfg) => (Array.isArray(cfg.flowSteps) ? cfg.flowSteps : (cfg.flowSteps = structuredClone(DocketFlowSteps.DEFAULT_STEPS)));
const newFlowId = () => Math.random().toString(36).slice(2, 10);
// The merge targets AI suggested for the repositories (the server's /api/repos/base-suggestions)
let baseSuggests = {};
const settledBase = (s) => !s || !['queued', 'running'].includes(s.status);

// Importing checks from another workspace: the list after adding the picked ones. A picked check with the name of one
// here takes its place (the import box shows that and leaves it unpicked until the user picks it); past 50 checks the
// rest are left out. Every imported check gets an id of this list's
const sameCheck = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
function importViews(current, picked) {
  const views = current.map((v) => ({ ...v }));
  let added = 0;
  let replaced = 0;
  let dropped = 0;
  for (const v of picked) {
    const copy = { name: v.name, how: v.how, check: v.check, when: v.how === 'content' ? v.when || '' : '', required: v.required === true };
    const i = views.findIndex((x) => sameCheck(x.name, v.name));
    if (i >= 0) {
      views[i] = { ...copy, id: views[i].id };
      replaced++;
    } else if (views.length < 50) {
      views.push({ ...copy, id: newFlowId() });
      added++;
    } else dropped++;
  }
  return { views, added, replaced, dropped };
}
// The import box while open: { from: workspace id, here: this list when it opened, views: the other's checks (null
// while loading), picks: [bool], error }
let viewImport = null;
const importSources = () => (board.workspaces || []).filter((w) => w.id !== board.workspace?.id);
async function loadImport(from, here) {
  viewImport = { from, here, views: null, picks: [], error: null };
  try {
    const { views } = await api(`/api/flow/views?from=${encodeURIComponent(from)}`);
    if (viewImport?.from !== from) return;
    viewImport.views = views;
    viewImport.picks = views.map((v) => !here.some((h) => sameCheck(h.name, v.name)));
  } catch (err) {
    if (viewImport?.from === from) viewImport.error = err.message;
  }
}
function importBox(here) {
  const imp = viewImport;
  const opt = (w) => `<option value="${esc(w.id)}" ${w.id === imp.from ? 'selected' : ''}>${esc(w.name)}</option>`;
  const rows = (imp.views || []).map((v, i) => {
    const same = here.some((h) => sameCheck(h.name, v.name));
    return `<tr><td><input type="checkbox" data-fvi-pick data-fvi-i="${i}" ${imp.picks[i] ? 'checked' : ''} aria-label="${esc(v.name)}"></td><td>${esc(v.name)}</td><td>${tr(`rf.how.${v.how === 'section' ? 'section' : 'content'}`)}</td><td>${esc(v.check)}</td><td>${v.required ? tr('rf.required') : ''}</td><td>${same ? `<span class="chip hold">${tr('rf.s.importSame')}</span>` : ''}</td></tr>`;
  }).join('');
  const body = imp.error ? `<p class="muted">${esc(imp.error)}</p>`
    : imp.views === null ? `<p class="muted"><span class="spin"></span></p>`
    : imp.views.length ? `<table class="repos"><tbody>${rows}</tbody></table>` : `<p class="muted">${tr('rf.s.importNone')}</p>`;
  return `<div class="finding check-edit view-import">
    <div class="form-row"><label>${tr('rf.s.importFrom')}</label><select data-fvi-from>${importSources().map(opt).join('')}</select></div>
    ${body}
    <p class="muted">${tr('rf.s.importHelp')}</p>
    <p><button data-fvi-add ${imp.views?.length && imp.picks.some(Boolean) ? '' : 'disabled'}>${tr('rf.s.importAdd')}</button> <button data-fvi-close>${tr('rf.s.importClose')}</button></p></div>`;
}

const FlowSettings = {
  html(cfg, sk = null) {
    const views = flowViewsOf(cfg);
    const repos = Object.keys(cfg.repos || {});
    const methods = cfg.flowMethods || [];
    const sm = cfg.flowStepMethods || { default: {}, repos: {} };
    const presets = cfg.flowPresets || [];
    const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${label}</option>`;
    const viewRows = views.map((v, i) => `<tr>
      <td><input data-fv="name" data-fv-i="${i}" maxlength="80" value="${esc(v.name)}" aria-label="${esc(tr('rf.s.viewName'))}"></td>
      <td><select data-fv="how" data-fv-i="${i}" aria-label="${esc(tr('rf.s.how'))}">${['section', 'content'].map((h) => opt(h, tr(`rf.how.${h}`), v.how)).join('')}</select></td>
      <td><input data-fv="check" data-fv-i="${i}" maxlength="500" value="${esc(v.check)}" placeholder="${esc(v.how === 'section' ? tr('rf.s.sectionPh') : '')}" aria-label="${esc(tr('rf.s.check'))}"></td>
      <td>${v.how === 'content' ? `<input data-fv="when" data-fv-i="${i}" maxlength="300" value="${esc(v.when || '')}" placeholder="${esc(tr('rf.s.always'))}" aria-label="${esc(tr('rf.s.when'))}">` : '<span class="muted">—</span>'}</td>
      <td><input type="checkbox" data-fv="required" data-fv-i="${i}" ${v.required ? 'checked' : ''} aria-label="${esc(tr('rf.required'))}"></td>
      <td class="lane-btns"><button data-fv-move="-1" data-fv-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="${esc(tr('lanes.moveUp'))}">↑</button><button data-fv-move="1" data-fv-i="${i}" ${i === views.length - 1 ? 'disabled' : ''} aria-label="${esc(tr('lanes.moveDown'))}">↓</button><button data-fv-del data-fv-i="${i}">${tr('lanes.remove')}</button></td></tr>`).join('');
    const methodRows = methods.map((m, i) => `<tr>
      <td><input data-fm="name" data-fm-i="${i}" maxlength="80" value="${esc(m.name)}" aria-label="${esc(tr('rf.s.methodName'))}"></td>
      <td><select data-fm="agent" data-fm-i="${i}" aria-label="AI">${['claude', 'hermes', 'opencode'].map((a) => opt(a, tr(`rf.agent.${a}`), m.agent)).join('')}</select></td>
      <td><input data-fm="model" data-fm-i="${i}" maxlength="200" value="${esc(m.model || '')}" placeholder="${esc(tr('rf.s.wsDefault'))}" aria-label="model"></td>
      <td>${FLOW_EFFORTS[m.agent].length > 1 ? `<select data-fm="effort" data-fm-i="${i}" aria-label="effort">${FLOW_EFFORTS[m.agent].map((e) => opt(e, e || tr('rf.s.wsDefault'), m.effort || '')).join('')}</select>` : '<span class="muted">—</span>'}</td>
      <td><button data-fm-del data-fm-i="${i}">${tr('lanes.remove')}</button></td></tr>`).join('');
    // The AI a step runs with in a row (a repository's falls back to the default row), as agent and model
    const aiKey = (row, step) => {
      const id = (row && sm.repos?.[row]?.[step]) || sm.default?.[step] || '';
      const m = methods.find((x) => x.id === id);
      return `${m?.agent || cfg.agent || 'claude'}|${m?.model || ''}`;
    };
    // The independent review run by the AI that writes the code: allowed, and said
    const sameAi = (row) => ['code', 'loop'].some((k) => aiKey(row, k) === aiKey(row, 'verify'));
    const cell = (row, step, first) => {
      const cur = (row === '' ? sm.default : sm.repos?.[row])?.[step] || '';
      return `<td><select class="${row && cur ? 'set' : ''}" data-fsm="${esc(row)}|${step}" aria-label="${esc(`${row || tr('rf.s.default')} ${tr(`rf.ai.${step}`)}`)}">${opt('', first, cur)}${methods.map((m) => opt(m.id, esc(m.name), cur)).join('')}</select>${step === 'verify' && sameAi(row) ? ` <span class="chip off" title="${esc(tr('rf.sameAi.help'))}">${tr('rf.sameAi')}</span>` : ''}</td>`;
    };
    const table = `<table class="repos flow-grid"><thead><tr><th></th>${FLOW_AI_STEPS.map((s) => `<th>${tr(`rf.ai.${s}`)}<div class="muted">${tr(FLOW_ASK_STEPS.includes(s) ? 'rf.s.askStep' : 'rf.s.toolStep')}</div></th>`).join('')}</tr></thead>
      <tbody><tr><th>${tr('rf.s.default')}</th>${FLOW_AI_STEPS.map((s) => cell('', s, tr('rf.s.wsAi'))).join('')}</tr>
      ${repos.map((r) => `<tr><th>${esc(r)}</th>${FLOW_AI_STEPS.map((s) => cell(r, s, tr('rf.s.asDefault'))).join('')}</tr>`).join('')}</tbody></table>`;
    const presetBoxes = presets.map((p, i) => `<div class="finding check-edit">
      <div class="form-row"><label>${tr('rf.s.presetName')}</label><input data-fp="name" data-fp-i="${i}" maxlength="80" value="${esc(p.name)}"></div>
      ${['lint', 'structure', 'rules'].map((k) => `<div class="form-row"><label>${tr(`rf.s.preset.${k}`)}</label><textarea data-fp="${k}" data-fp-i="${i}" rows="3" spellcheck="false">${esc(p[k] || '')}</textarea></div>`).join('')}
      <div class="form-row"><label></label><span class="lane-btns"><button data-fp-del data-fp-i="${i}">${tr('lanes.remove')}</button></span></div></div>`).join('');
    const ruleCount = (p) => ['lint', 'structure', 'rules'].reduce((n, k) => n + String(p[k] || '').split('\n').filter((l) => l.trim()).length, 0);
    const repoPresets = repos.length ? `<table class="repos"><thead><tr><th>${tr('repo')}</th><th>${tr('rf.s.preset')}</th><th>${tr('rf.s.rules')}</th><th>${tr('req.base')}</th><th></th></tr></thead><tbody>${repos.map((r) => {
      const cur = cfg.repos[r]?.preset || '';
      const p = presets.find((x) => x.id === cur);
      return `<tr><td>${esc(r)}</td><td><select data-frp="${esc(r)}">${opt('', tr('rf.s.noPreset'), cur)}${presets.map((x) => opt(x.id, esc(x.name), cur)).join('')}</select></td>
        <td>${p ? ruleCount(p) : '—'}</td><td><input data-frp-base="${esc(r)}" value="${esc(cfg.repos[r]?.base || 'main')}" spellcheck="false" style="width:8em" aria-label="${esc(tr('req.base'))}"></td>
        <td><button data-frp-put="${esc(r)}" ${p && board.config.repos?.[r]?.preset === cur ? '' : `disabled title="${esc(tr('rf.s.saveFirst'))}"`}>${tr('rf.s.putIn')}</button></td></tr>`;
    }).join('')}</tbody></table>` : `<p class="muted">${tr('req.noRepos')}</p>`;
    // Each repository's merge target (with the AI's suggestion, used only when the user picks it), merge method and commit rules
    const suggestion = (r) => {
      const s = baseSuggests[r];
      const cur = cfg.repos[r]?.base || '';
      if (!settledBase(s)) return `<div class="muted">${tr('rf.s.suggesting')}</div>`;
      if (s?.status === 'done' && s.base !== cur) return `<div class="muted">${tr('rf.s.suggested', { base: `<b>${esc(s.base)}</b>`, why: esc(s.why) })} <button data-frm-use="${esc(r)}">${tr('rf.s.useIt')}</button></div>`;
      if (s?.status === 'failed') return `<div class="muted">${tr('rf.s.suggestFailed', { msg: esc(s.error || '') })} <button data-frm-ask="${esc(r)}">${tr('rf.s.askAi')}</button></div>`;
      return s ? '' : `<div><button data-frm-ask="${esc(r)}">${tr('rf.s.askAi')}</button></div>`;
    };
    const field = (r, k, label, ph, width) => `<input data-frm="${k}" data-frm-repo="${esc(r)}" value="${esc(cfg.repos[r]?.[k] || '')}" placeholder="${esc(ph)}" spellcheck="false" style="width:${width}" aria-label="${esc(`${r} ${tr(label)}`)}">`;
    const repoMerge = repos.length ? `<table class="repos"><thead><tr><th>${tr('repo')}</th><th>${tr('rf.s.base')}</th><th>${tr('rf.s.method')}</th><th>${tr('rf.s.pattern')}</th><th>${tr('rf.s.prefix')}</th><th title="${esc(tr('rf.s.branchHelp'))}">${tr('rf.s.branch')}</th><th title="${esc(tr('rf.s.prTitleHelp'))}">${tr('rf.s.prTitle')}</th></tr></thead><tbody>${repos.map((r) => `<tr><td>${esc(r)}</td>
        <td>${field(r, 'base', 'rf.s.base', 'main', '8em')}${suggestion(r)}</td>
        <td><select data-frm="mergeMethod" data-frm-repo="${esc(r)}" aria-label="${esc(`${r} ${tr('rf.s.method')}`)}">${['merge', 'squash', 'rebase'].map((m) => opt(m, tr(`rf.method.${m}`), cfg.repos[r]?.mergeMethod || 'merge')).join('')}</select></td>
        <td>${field(r, 'commitPattern', 'rf.s.pattern', '^(feat|fix): ', '12em')}</td><td>${field(r, 'commitPrefix', 'rf.s.prefix', 'chore: ', '7em')}</td><td>${field(r, 'branchPattern', 'rf.s.branch', 'docket/req-{id}', '12em')}</td><td>${field(r, 'prTitle', 'rf.s.prTitle', '{title}', '12em')}</td></tr>`).join('')}</tbody></table>
      <p class="muted">${tr('rf.s.branchHelp')}</p>` : `<p class="muted">${tr('req.noRepos')}</p>`;
    return `<h3>${tr('req.flow')}</h3>
      <h4>${tr('rf.s.merge')}</h4>
      <p class="muted">${tr('rf.s.mergeHelp')}</p>
      ${repoMerge}
      <h4>${tr('rf.s.checks')}</h4>
      <p class="muted">${tr('rf.s.checksHelp')}</p>
      ${Array.isArray(cfg.flowViews) ? '' : `<p class="muted">${tr('rf.s.samples')}</p>`}
      <table class="repos flow-views"><thead><tr><th>${tr('rf.s.viewName')}</th><th>${tr('rf.s.how')}</th><th>${tr('rf.s.check')}</th><th>${tr('rf.s.when')}</th><th>${tr('rf.required')}</th><th></th></tr></thead><tbody>${viewRows}</tbody></table>
      <p><button data-fv-add ${views.length >= 50 ? 'disabled' : ''}>${tr('rf.s.addCheck')}</button> <button data-fv-samples ${Array.isArray(cfg.flowViews) ? '' : 'disabled'}>${tr('rf.s.useSamples')}</button> <button data-fv-import${!importSources().length ? ` disabled title="${esc(tr('rf.s.importNoOther'))}"` : viewImport ? ' disabled' : ''}>${tr('rf.s.import')}</button></p>
      ${viewImport ? importBox(views) : ''}
      ${flowStepsHtml(cfg, sk)}
      <h4>${tr('rf.s.waits')}</h4>
      <p class="muted">${tr('rf.s.waitsHelp')}</p>
      ${FLOW_HUMAN_STEPS.map((s) => `<div class="form-row"><label><input type="checkbox" data-fh="${s}" ${cfg.flowHuman?.[s] ? 'checked' : ''}> ${tr(`rf.s.wait.${s}`)}</label></div>`).join('')}
      <div class="form-row"><label><input type="checkbox" data-cfg="flowPostReviews" ${cfg.flowPostReviews === true ? 'checked' : ''}> ${tr('s.flowPostReviews')}</label></div>
      <p class="muted">${tr('s.flowPostReviews.help')}</p>
      <div class="form-row"><label><input type="checkbox" data-cfg="flowMerge" ${cfg.flowMerge === true ? 'checked' : ''}> ${tr('s.flowMerge')}</label></div>
      <p class="muted">${tr('s.flowMerge.help')}</p>
      <div class="form-row"><label><input type="checkbox" data-cfg="flowGate" ${cfg.flowGate !== false ? 'checked' : ''}> ${tr('s.flowGate')}</label></div>
      <p class="muted">${tr('s.flowGate.help')}</p>
      <div class="form-row"><label><input type="checkbox" data-cfg="flowIssues" ${cfg.flowIssues === true ? 'checked' : ''} ${cfg.hosting === 'git' ? 'disabled' : ''}> ${tr('s.flowIssues')}</label></div>
      <p class="muted">${tr('s.flowIssues.help')}</p>
      <div class="form-row"><label>${tr('s.flowMergeMode')}</label><select data-cfg="flowMergeMode">${['together', 'each'].map((m) => opt(m, tr(`req.mergeMode.${m}`), cfg.flowMergeMode || 'together')).join('')}</select></div>
      <p class="muted">${tr('s.flowMergeMode.help')}</p>
      <div class="form-row"><label>${tr('rf.s.warn')}</label><input data-cfg="flowWarnRounds" type="number" min="1" max="50" value="${esc(cfg.flowWarnRounds ?? 5)}"></div>
      <div class="form-row"><label>${tr('rf.s.stop')}</label><input data-cfg="flowStopRounds" type="number" min="1" max="50" value="${esc(cfg.flowStopRounds ?? 15)}"></div>
      <div class="form-row"><label>${tr('rf.s.loop')}</label><input data-cfg="flowLoopRounds" type="number" min="1" max="10" value="${esc(cfg.flowLoopRounds ?? 3)}"></div>
      <p class="muted">${tr('rf.s.roundsHelp')}</p>
      <h4>${tr('rf.s.models')}</h4>
      <p class="muted">${tr('rf.s.modelsHelp')}</p>
      ${methodRows ? `<table class="repos"><thead><tr><th>${tr('rf.s.methodName')}</th><th>AI</th><th>model</th><th>effort</th><th></th></tr></thead><tbody>${methodRows}</tbody></table>` : ''}
      <p><button data-fm-add ${methods.length >= 30 ? 'disabled' : ''}>${tr('rf.s.addMethod')}</button></p>
      ${methods.length ? table : ''}
      <h4>${tr('rf.s.presets')}</h4>
      <p class="muted">${tr('rf.s.presetsHelp')}</p>
      ${presetBoxes}
      <p><select data-fp-sample aria-label="${esc(tr('rf.s.fromSample'))}">${opt('', tr('rf.s.blank'), '')}${(board.flow?.presets || []).map((p) => opt(p.id, esc(p.name), '')).join('')}</select> <button data-fp-add ${presets.length >= 30 ? 'disabled' : ''}>${tr('rf.s.addPreset')}</button></p>
      ${repoPresets}
      <h4>${tr('rf.s.source')}</h4>
      <div class="form-row"><label>${tr('s.flowMcp.name')}</label><input data-mcp="name" spellcheck="false" placeholder="docs" value="${esc(cfg.flowMcp?.name || '')}"></div>
      <div class="form-row"><label>${tr('s.flowMcp.server')}</label><textarea data-mcp="server" rows="4" spellcheck="false" placeholder='{"type":"http","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer \${DOCS_TOKEN}"}}'>${esc(cfg.flowMcp?.server ? JSON.stringify(cfg.flowMcp.server) : '')}</textarea></div>
      <div class="form-row"><label>${tr('s.flowMcp.tools')}</label><textarea data-mcp="tools" rows="2" spellcheck="false" placeholder="get_page">${esc((cfg.flowMcp?.tools || []).join('\n'))}</textarea></div>
      <p class="muted">${tr('s.flowMcp.help')}</p>`;
  },

  // The suggestions as the server has them now
  async loadSuggestions() {
    baseSuggests = (await api('/api/repos/base-suggestions')).suggestions || {};
  },

  // An edit in the pane: true when it changes what the pane shows
  input(t, cfg, redraw = () => {}) {
    if (t.dataset.fst) {
      const s = flowStepsEdit(cfg)[Number(t.dataset.fstI)];
      s[t.dataset.fst] = t.value;
      return t.dataset.fst === 'skill';
    }
    if (t.dataset.frm) {
      cfg.repos[t.dataset.frmRepo] = { ...cfg.repos[t.dataset.frmRepo], [t.dataset.frm]: t.value };
      return false;
    }
    if (t.matches?.('[data-fvi-from]')) {
      loadImport(t.value, flowViewsOf(cfg)).then(redraw);
      return true;
    }
    if (t.matches?.('[data-fvi-pick]')) {
      viewImport.picks[Number(t.dataset.fviI)] = t.checked;
      return true;
    }
    if (t.dataset.fv) {
      if (!Array.isArray(cfg.flowViews)) cfg.flowViews = structuredClone(flowViewsOf(cfg));
      const v = cfg.flowViews[Number(t.dataset.fvI)];
      v[t.dataset.fv] = t.type === 'checkbox' ? t.checked : t.value;
      return t.dataset.fv === 'how';
    }
    if (t.dataset.fh) {
      cfg.flowHuman = { ...(cfg.flowHuman || {}), [t.dataset.fh]: t.checked };
      return false;
    }
    if (t.dataset.fm) {
      const m = cfg.flowMethods[Number(t.dataset.fmI)];
      m[t.dataset.fm] = t.value;
      if (t.dataset.fm === 'agent') m.effort = '';
      return t.dataset.fm === 'agent' || t.dataset.fm === 'name';
    }
    if (t.dataset.fsm !== undefined) {
      const [row, step] = t.dataset.fsm.split('|');
      const sm = structuredClone(cfg.flowStepMethods || { default: {}, repos: {} });
      sm.repos ||= {};
      const cells = row ? (sm.repos[row] ||= {}) : (sm.default ||= {});
      if (t.value) cells[step] = t.value;
      else delete cells[step];
      cfg.flowStepMethods = sm;
      t.classList.toggle('set', Boolean(row && t.value));
      return false;
    }
    if (t.dataset.fp) {
      cfg.flowPresets[Number(t.dataset.fpI)][t.dataset.fp] = t.value;
      return false;
    }
    if (t.dataset.frp) {
      cfg.repos[t.dataset.frp] = { ...cfg.repos[t.dataset.frp], preset: t.value };
      return true;
    }
    return false;
  },

  // A button in the pane: true when it was one of the pane's (and the pane must be drawn again)
  async click(t, cfg, sk = null) {
    const i = Number(t.dataset.fvI ?? t.dataset.fmI ?? t.dataset.fpI ?? t.dataset.fstI);
    if (t.dataset.fstMove || t.matches('[data-fst-del]')) {
      const steps = flowStepsEdit(cfg);
      if (t.dataset.fstMove) {
        const j = i + Number(t.dataset.fstMove);
        if (j >= 0 && j < steps.length) [steps[i], steps[j]] = [steps[j], steps[i]];
      } else if (!DocketFlowSteps.isServer(steps[i])) steps.splice(i, 1);
      return true;
    }
    if (t.matches('[data-fst-add]')) {
      // A new step of the kind picked, with the first skill that fits, after the last step of that kind (or last)
      const steps = flowStepsEdit(cfg);
      const kind = t.parentElement.querySelector('[data-fst-kind]').value;
      let n = 1;
      while (steps.some((s) => s.id === `step-${n}`)) n++;
      const at = steps.map((s) => DocketFlowSteps.kindOf(s)).lastIndexOf(kind);
      steps.splice(at < 0 ? steps.length : at + 1, 0, { id: `step-${n}`, slot: kind, skill: flowStepSkills(kind, sk)[0] || `docket-gits:step-${kind}`, name: '' });
      return true;
    }
    if (t.matches('[data-fst-reset]')) {
      cfg.flowSteps = null;
      return true;
    }
    // The user picks the AI's suggestion: it is saved with the rest of the settings, never before
    if (t.dataset.frmUse) {
      cfg.repos[t.dataset.frmUse] = { ...cfg.repos[t.dataset.frmUse], base: baseSuggests[t.dataset.frmUse]?.base || '' };
      return true;
    }
    if (t.dataset.frmAsk) {
      const repo = t.dataset.frmAsk;
      t.disabled = true;
      try {
        await api('/api/repos/base-suggest', { method: 'POST', body: { repo } });
      } catch (err) {
        toast(err.message);
        t.disabled = false;
        return false;
      }
      baseSuggests[repo] = { status: 'queued' };
      const pane = t.closest('[data-flow-settings]');
      if (pane) pane.innerHTML = FlowSettings.html(cfg, sk);
      // Until it is done, for a few minutes at most
      for (let n = 0; n < 90 && !settledBase(baseSuggests[repo]); n++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await FlowSettings.loadSuggestions().catch(() => {});
      }
      return true;
    }
    if (t.dataset.fvMove || t.matches('[data-fv-del], [data-fv-add]')) {
      if (!Array.isArray(cfg.flowViews)) cfg.flowViews = structuredClone(flowViewsOf(cfg));
      const v = cfg.flowViews;
      if (t.dataset.fvMove) {
        const j = i + Number(t.dataset.fvMove);
        if (j >= 0 && j < v.length) [v[i], v[j]] = [v[j], v[i]];
      } else if (t.matches('[data-fv-del]')) v.splice(i, 1);
      else v.push({ id: newFlowId(), name: tr('rf.s.newCheck'), how: 'content', check: '', when: '', required: false });
      return true;
    }
    if (t.matches('[data-fv-import]')) {
      const from = importSources()[0]?.id;
      if (!from) return false;
      await loadImport(from, flowViewsOf(cfg));
      return true;
    }
    if (t.matches('[data-fvi-close]')) {
      viewImport = null;
      return true;
    }
    if (t.matches('[data-fvi-add]') && viewImport?.views) {
      const picked = viewImport.views.filter((_, j) => viewImport.picks[j]);
      const done = importViews(flowViewsOf(cfg), picked);
      cfg.flowViews = done.views;
      viewImport = null;
      toast(tr('rf.s.imported', { added: done.added, replaced: done.replaced, dropped: done.dropped }), true);
      return true;
    }
    if (t.matches('[data-fv-samples]')) {
      cfg.flowViews = null;
      return true;
    }
    if (t.matches('[data-fm-add]')) {
      cfg.flowMethods = [...(cfg.flowMethods || []), { id: newFlowId(), name: tr('rf.s.newMethod'), agent: 'claude', model: '', effort: '' }];
      return true;
    }
    if (t.matches('[data-fm-del]')) {
      const [gone] = cfg.flowMethods.splice(i, 1);
      // Its cells empty: those steps go back to the default row, or the workspace's AI
      const sm = structuredClone(cfg.flowStepMethods || { default: {}, repos: {} });
      for (const row of [sm.default || {}, ...Object.values(sm.repos || {})]) for (const [s, id] of Object.entries(row)) if (id === gone.id) delete row[s];
      cfg.flowStepMethods = sm;
      return true;
    }
    if (t.matches('[data-fp-add]')) {
      const sample = (board.flow?.presets || []).find((p) => p.id === t.parentElement.querySelector('[data-fp-sample]')?.value);
      cfg.flowPresets = [...(cfg.flowPresets || []), { ...(sample || { name: tr('rf.s.newPreset'), lint: '', structure: '', rules: '' }), id: newFlowId() }];
      return true;
    }
    if (t.matches('[data-fp-del]')) {
      const [gone] = cfg.flowPresets.splice(i, 1);
      for (const r of Object.values(cfg.repos || {})) if (r?.preset === gone.id) r.preset = '';
      return true;
    }
    if (t.dataset.frpPut) {
      const repo = t.dataset.frpPut;
      const base = t.closest('tr').querySelector('[data-frp-base]').value.trim();
      t.disabled = true;
      try {
        const made = await api('/api/requirements/preset', { method: 'POST', body: { repo, base } });
        toast(tr('rf.s.put', { repo: esc(repo) }), true);
        reqShown = '';
        await load();
        return { req: made.id };
      } catch (err) {
        toast(err.message);
        t.disabled = false;
      }
      return false;
    }
    return false;
  },
};
