'use strict';

// Auto mode: for a repository the user turned it on for, the AI takes the decisions the user would make on the board.
// autoStep only says what to do next with one card; server.js does it. Pure functions

const { skipKey, isTrusted } = require('./board');
const { autoTriage, agreeAll, approvable } = require('./prompts');

// A self-review loop stops here when the review still has findings (default; settings: selfReviewMax)
const SELF_REVIEW_MAX = 5;
const selfReviewMax = (n) => Math.min(Math.max(Math.floor(Number(n)) || SELF_REVIEW_MAX, 1), 20);

// Why auto mode left a card to the user (shown on the card)
const HOLD = { external: 'external', risky: 'risky', limit: 'limit', failed: 'failed', check: 'check' };
// A check step of the workspace that failed (checks.js): the user reads why before anything is posted or published
const checkFailed = (e) => Array.isArray(e.checks) && e.checks.some((c) => !c.pass);

// One card's next auto step, or null. kind: 'prs' (review requests) or 'mine' (my pull requests).
// since: when auto mode was turned on for the card's repository. Only requests and triggers after it count.
// opts: the workspace's settings. holdRisky: false publishes changes to the flagged paths too (never a file made
// executable). The other holds can't be turned off:
// outside authors could steer the AI, a failed step would be retried without end, and a loop without a limit costs
function autoStep(kind, e, since, { maxRounds = SELF_REVIEW_MAX, holdRisky = true } = {}) {
  if (!since || e.autoHold) return null;
  if (e.auto && e.error) return { hold: HOLD.failed };
  if (kind === 'prs') {
    if (e.status === 'requested' && e.active !== false && !e.error && !e.manual && (e.requestedAt || 0) >= since) {
      return isTrusted(e.pr?.association) ? { do: 'review' } : { hold: HOLD.external };
    }
    if (e.auto && e.status === 'reviewed' && Array.isArray(e.findings)) {
      if (checkFailed(e)) return { hold: HOLD.check };
      return { do: 'post', decisions: agreeAll(e.findings), approve: approvable(e.findings) };
    }
    return null;
  }
  if (e.status === 'idle' && !e.error) {
    // Comments first; a self-review loop goes on once they are answered
    const handled = new Set(e.autoHandled || []);
    const fresh = (e.threads || []).filter((t) => !handled.has(skipKey(t)));
    if (fresh.length) return fresh.every((t) => t.trusted) ? { do: 'fix', triage: autoTriage(e.threads), handled: e.threads.map(skipKey) } : { hold: HOLD.external };
    if (e.selfLoop) return { do: 'self', round: e.selfLoop.round + 1 };
    const t = e.selfTrigger;
    if (t && t.at >= since && t.url !== e.selfHandled) return { do: 'self', round: 1, trigger: t.url };
    return null;
  }
  if (!e.auto) return null;
  if (e.status === 'planned' && Array.isArray(e.findings)) {
    if (e.mode === 'self') {
      const round = e.selfLoop?.round || 1;
      if (e.findings.length === 0) return { do: 'done', cycles: round };
      if (round >= selfReviewMax(maxRounds)) return { hold: HOLD.limit };
    }
    if (e.mode !== 'self' && e.findings.length === 0) return { do: 'idle' };
    return { do: 'apply', decisions: agreeAll(e.findings) };
  }
  // A file made executable can run on the next checkout: that always waits, whatever the paths setting says
  const risky = (e.result?.risky || []).filter((r) => holdRisky || / \(executable\)$/.test(r));
  if (e.status === 'ready') return risky.length ? { hold: HOLD.risky } : checkFailed(e) ? { hold: HOLD.check } : { do: 'publish' };
  return null;
}

module.exports = { autoStep, SELF_REVIEW_MAX, selfReviewMax, HOLD };
