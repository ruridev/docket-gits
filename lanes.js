'use strict';

// Board lanes, set per workspace (config.lanes). A lane shows the cards whose state it lists; every state is in
// exactly one lane, so no card is left off the board. Loaded by the server (validation, moves by hand) and the page

(function (root) {
  // The states of a card. receive: idle splits by whether the pull request has comments waiting for an answer
  const STATES = {
    review: ['requested', 'queued', 'reviewing', 'reviewed', 'posting', 'commented'],
    receive: ['idle', 'pending', 'queued', 'running', 'applying', 'publishing', 'planned', 'ready'],
  };
  // name '' shows the lane's default name (in the page's language) for the lanes docket-gits starts with
  const DEFAULT_LANES = {
    review: [
      { id: 'requested', name: '', states: ['requested'] },
      { id: 'reviewing', name: '', states: ['queued', 'reviewing'] },
      { id: 'reviewed', name: '', states: ['reviewed', 'posting'] },
      { id: 'commented', name: '', states: ['commented'] },
    ],
    receive: [
      { id: 'mine', name: '', states: ['idle'] },
      { id: 'pending', name: '', states: ['pending'] },
      { id: 'running', name: '', states: ['queued', 'running', 'applying', 'publishing'] },
      { id: 'planned', name: '', states: ['planned', 'ready'] },
    ],
  };
  const MAX_LANES = 12;
  const NAME_MAX = 40;

  // The state of a card: its status, and for my pull requests whether comments wait for an answer
  const stateOf = (view, e) => (view === 'receive' && e.status === 'idle' && e.pending > 0 ? 'pending' : e.status);

  // The lanes of view, valid ones as saved or else the defaults
  const lanesOf = (lanes, view) => (cleanView(lanes?.[view], view) || DEFAULT_LANES[view]);

  // A view's lanes if they are valid (ids unique, names short, every state in exactly one lane), else null. states:
  // the view's states when they are not fixed (the requirements board's are its steps', flowsteps.js)
  function cleanView(list, view, states = STATES[view]) {
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_LANES || !states) return null;
    const seen = new Set();
    const ids = new Set();
    const out = [];
    for (const lane of list) {
      if (!lane || typeof lane.id !== 'string' || !/^[a-z0-9-]{1,24}$/.test(lane.id) || ids.has(lane.id)) return null;
      if (typeof lane.name !== 'string' || lane.name.length > NAME_MAX || !Array.isArray(lane.states)) return null;
      for (const st of lane.states) {
        if (!states.includes(st) || seen.has(st)) return null;
        seen.add(st);
      }
      ids.add(lane.id);
      out.push({ id: lane.id, name: lane.name.trim(), states: [...lane.states] });
    }
    return seen.size === states.length ? out : null;
  }

  // Lanes to save: every view valid, or null. more: the states of views whose states are not fixed, by view
  function cleanLanes(lanes, more = {}) {
    if (!lanes || typeof lanes !== 'object' || Array.isArray(lanes)) return null;
    const out = {};
    for (const view of Object.keys(lanes)) {
      const clean = cleanView(lanes[view], view, more[view] || STATES[view]);
      if (!clean) return null;
      out[view] = clean;
    }
    return out;
  }

  const api = { STATES, DEFAULT_LANES, MAX_LANES, stateOf, lanesOf, cleanView, cleanLanes };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DocketLanes = api;
})(this);
