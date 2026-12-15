'use strict';

// Default settings (config.json holds only what the user changed on top of these). What runs are told by default
// is in the plugin's skills (skills.js)

const crypto = require('node:crypto');
const { REGISTRIES } = require('./workspace');
const { RISKY_PATHS } = require('./publish');

const DEFAULT_CONFIG = {
  // Empty = runs fail until set. Home and / are refused (agents must not roam the whole disk)
  workdir: '',
  // Fix runs may edit <working directory>/.claude/skills without asking (off: those edits are denied)
  skillEdits: false,
  // What AI runs may reach besides the Git hosting (through docket-act, see act.js): localhost ports, for databases tests use,
  // and these hosts, for installing dependencies. Everything else is blocked by the sandbox
  runLocalhost: false,
  runDomains: REGISTRIES,
  // Env vars for AI runs, KEY=VALUE per line (a local test database's password, ...). The run's commands can read them
  runEnv: '',
  // Folders runs, setup commands and the browser can't read, on top of the usual places of credentials
  // (absolute or under ~, one per line; see denyPath in workspace.js)
  runDenyRead: [],
  // A Chromium for the runs' Playwright tests, started outside the sandbox (browser.js). Off: browser tests can't run
  runBrowser: false,
  // Reviews and self-reviews run the tests themselves (off: they only read the code; the author ran them)
  reviewChecks: false,
  // Empty = claude's default. Subagents use this model too
  model: '',
  effort: '',
  pollMinutes: 5,
  // Fetch from GitHub automatically only during these hours (start <= hour < end). Same value = all day
  pollStartHour: 0,
  pollEndHour: 0,
  // How often the browser refetches /api/board
  refreshSeconds: 5,
  // How many days to keep showing merged PRs that still have my review request (0 hides them)
  mergedDays: 7,
  // How many PRs each search fetches: review requests (open and merged, each) and my open PRs. 1-1000 (GitHub search's own cap)
  reviewLimit: 100,
  mineLimit: 100,
  maxConcurrent: 10,
  // PC-wide: the free memory in GB the PC must have before any other run starts (0: no check). See localgate.js
  minFreeGB: 2,
  // PC-wide too: how many runs on a local model (Hermes Agent, OpenCode) run at once across all workspaces, and the
  // free memory in GB the PC must have before one starts (0: no check). See localgate.js
  localMax: 1,
  localMinFreeGB: 2,
  // Empty = everyone. If set, only PRs by these authors are shown (e.g. ["alice", "dependabot[bot]"])
  authors: [],
  // { "owner/name": { cwd: "", setup: "", test: "", steps: { review: "my-review" }, stepsLegacy: [] } }
  // setup: shell command the server runs in the worktree before each run, outside the sandbox (see runSetup in workspace.js)
  // steps: the repository's own step skills, before the workspace's (see steps); stepsLegacy: those carried over
  repos: {},
  // The step skill of each step an AI runs, where a repository picks none (layers.js SLOTS: review, selfReview, fixPlan,
  // fixApply, selfFix, check, plan, code, loop, show, report): "docket-gits:<name>" for one of the plugin's, else a
  // skill of the user's own that declares the step's input and output. Missing: the plugin's (show: off)
  steps: {},
  // Steps whose skill came over from the settings of before the layers (roles) and declares nothing: it still runs
  stepsLegacy: [],
  // What moved onto the steps from the settings of before (per-repository skills, the user's own prompts; layers.js
  // migrateSettings), shown in the settings until the user has seen it
  stepsNotice: [],
  // Step skills moved from the settings of before (layers.js migrateSettings), kept here rather than in a skills
  // folder, picked as kept:<name>: { [name]: { slot, description, body } }
  keptSkills: {},
  // Outer limits of every AI run (module and step skills loop inside it): its turns and minutes. 0: no limit
  runMaxTurns: 200,
  runMaxMinutes: 120,
  // UI language (ja / ko / en). Sent when the page opens
  uiLang: '',
  // URL of the GitHub Project shown on the roadmap screen (e.g. https://github.com/orgs/acme/projects/1)
  projects: [],
  // Number of past and future sprints shown on the sprint screen (future ones only if they have issues)
  sprintPast: 1,
  sprintFuture: 1,
  // Period unit on the roadmap: week / 2week / month
  roadmapPeriod: 'month',
  // Folder for plan md files. Empty = ~/docket-plans (one subfolder per GitHub Project)
  plansDir: '',
  // Project fields the roadmap uses, chosen per project on the roadmap screen: { [url]: { start, end, sprint } } (field names or null).
  // Saved only via /api/plan/fields, so saving the settings form never overwrites it
  projectFields: {},
  // Language Claude uses for text posted to PRs and findings shown on the board: ja / ko / en
  outputLang: 'en',
  // Comment language per author for posts on other people's PRs (e.g. { "tanaka": "ja", "nguyen": "en" }). Others use outputLang
  authorLangs: {},
  // Icon prefixed to the reviewer's own opinion when posting a disagreed finding with a reason
  disagreeIcon: '🙅💭',
  agreeIcon: '🙆💭',
  // Icon placed before the reviewer's own note at the top of the overall review comment
  noteIcon: '💬',
  // Logs (.log) of finished runs are the record of what each run did: kept until the user deletes them (0).
  // A number of days the user sets has older ones deleted daily
  logKeepDays: 0,
  // Days to keep Done cards whose request was removed. Counted from the day posted or skipped
  doneKeepDays: 7,
  // Accepted version of the "before you use" notice. Below CONSENT_VERSION, claude is not started
  consentVersion: 0,
  // The GitHub login of this workspace: the name of an environment variable holding a token, else a gh account
  // (empty: gh's active one). The token itself is never saved
  ghTokenEnv: '',
  ghUser: '',
  // The package registries setup commands sign in to, and where each token is read from (registries.js): the server
  // adds the header in the setup proxy, so no token enters the sandbox. [{ url, env | file, scheme, id }]
  registryAuth: [],
  // What moved into registryAuth from the npmrc of earlier settings, shown in the settings until the user has seen it
  registryNotice: [],
  // Who AI runs commit as in this workspace (empty: the user's git config), and lines added to the end of each commit message
  commitName: '',
  commitEmail: '',
  commitTrailers: '',
  // Show review requests only from the repositories above (my own pull requests always are). On in new workspaces
  reviewReposOnly: false,
  // docket-act writes to the workspace's own pull requests (act.js): sent right away (on) or after the user approves
  // each in the pending list (off), and at most this many a run sent right away. Others' always wait
  actMineAuto: false,
  actMineMax: 10,
  // Changes to these paths need an extra confirmation before publishing, and auto mode doesn't publish them
  // (glob from the repository root). Executable files always do
  riskyPaths: RISKY_PATHS,
  // Auto mode: how many self-review rounds before it leaves the card to the user, and whether risky changes wait
  selfReviewMax: 5,
  autoHoldRisky: true,
  // The GitHub name of a branch a fix run splits off: {pr}, {head} (the pull request's branch), {name} (the run's
  // short name). Empty: the run names it
  splitBranch: '',
  // The AI of this workspace's runs: claude (Claude Code), hermes (Hermes Agent; hermes.js) or opencode (OpenCode;
  // opencode.js), the last two being the ways to a local model.
  // Hermes: the user's own, run with their own config.yaml and provider keys (hermes-user.js). Its command and
  // --reasoning (empty: the user's config's). hermesBaseUrl and hermesModel: a model server on this PC and its model,
  // only as the override kept from older settings (no field sets them; the settings can remove them)
  agent: 'claude',
  hermesBin: 'hermes',
  hermesBaseUrl: '',
  hermesModel: '',
  hermesEffort: '',
  // The user's own Hermes home, whose config, credentials and plugins Hermes runs use and whose skills folder they take
  // their skills from (read only). Empty: where Hermes itself looks: HERMES_HOME, else %LOCALAPPDATA%\hermes on
  // Windows, ~/.hermes elsewhere (hermesHome in hermes-user.js)
  hermesHome: '',
  // Where the record of each Hermes run (its stream-json events, one jsonl file per run) is kept, never deleted by
  // docket-gits. Empty: runs/docket-gits in the Hermes home above
  hermesRuns: '',
  // Hosts Hermes runs may reach besides those docket-gits can tell from the user's config (host or host:port, 443 by
  // default): for a provider whose hosts it can't tell, which in the sandbox is refused without them
  hermesHosts: [],
  // OpenCode (agent: opencode; opencode.js): the user's own, run with their own config (opencode-user.js). Its command
  // (a name on PATH or a path), and where the record of each run (its --format json events, one jsonl file per run) is
  // kept, never deleted by docket-gits. Empty: runs/docket-gits in OpenCode's data folder (~/.local/share/opencode).
  // opencodeBaseUrl and opencodeModel: a model server on this PC and its model, only as the override kept from older
  // settings (no field sets them; the settings can remove them)
  opencodeBin: 'opencode',
  opencodeBaseUrl: '',
  opencodeModel: '',
  opencodeRuns: '',
  // Hosts OpenCode runs may reach besides those docket-gits can tell from the user's config (host or host:port, 443 by
  // default): for a provider whose hosts it can't tell, which in the sandbox is refused without them
  opencodeHosts: [],
  // The requirements flow (flow.js). flowGate: the gate for risky changes (CI settings, dependencies, migrations,
  // sign-in and permission files, and riskyPaths) stops a merge until the user approves it. On by default; off lets
  // whoever can edit a requirement change those files and have them merged once the checks pass.
  // A repository's machine check is its test command, repos[repo].test, run in the sandbox with no network.
  // flowMcp: where requirements can be read from: one MCP server ({ name, server: its config as Claude Code's
  // --mcp-config takes it, with ${VAR} for secrets kept in the environment, tools: the read tools it may use })
  flowGate: true,
  flowMcp: { name: '', server: null, tools: [] },
  // The checks a requirement goes through before the start gate, the waits for the user after steps, the round
  // limits, which AI runs each step per repository, and the presets of rules: see flowsettings.js. flowViews null:
  // the samples, in the language of the screen, until the user edits the list
  flowViews: null,
  flowHuman: {},
  // The requirements flow's steps, in order (flowsteps.js): null is docket-gits' own list
  flowSteps: null,
  flowWarnRounds: 5,
  flowStopRounds: 15,
  flowLoopRounds: 3,
  flowMethods: [],
  flowStepMethods: { default: {}, repos: {} },
  flowPresets: [],
  // The workspace's Git hosting (hosting.js): 'github', or 'git' (git only: no pull requests, comments or issues; the
  // requirements flow pushes its branch and merges by moving the base branch to the checked head). A repository's
  // remote is repos[repo].remote when set (any git address; required where the repository isn't on GitHub)
  hosting: 'github',
  // The requirements flow's tickets as issues of the repository, the report commented on them and the issues closed
  // (off: they stay on the card). Only where the hosting has issues (not git only)
  flowIssues: false,
  // The flow merges its pull requests (off: they stay drafts for a person to review and merge; flow.js merge step)
  flowMerge: false,
  // The review steps' findings posted on the flow's pull request, and replies when they are fixed (server.js postFindings)
  flowPostReviews: false,
  // A requirement over several repositories: 'together' merges none until every one passed its checks and gate, then
  // all in order; 'each' merges each as soon as it passed (flow.js runRequirement). Pinned when the requirement starts
  flowMergeMode: 'together',
  // Check steps of this workspace (checks.js): [{ id, name, at: 'review' | 'fix', skill, args, prompt, repos, on }]
  checks: [],
  // Board lanes: { review: [{ id, name, states }], receive: [...] } (see lanes.js). Missing: the default lanes
  lanes: {},
};

// The default prompts of earlier versions (sha256 of the text, first 16 hex): before the plugin's skills took their
// place, a default was saved verbatim in config.json, so such a value is no instruction of the user's
const EARLIER_DEFAULTS = new Set(['2b26042e399d8ae6', '97b7a1aacfaa5dc4', 'bf47ed1908cd2307', '63b49761b3452865', '1945959e0e32f622', 'eb1d1c9af4d1956c',
  'de6d813cda0ee3d7', '3e5cbb7d7ef01c63', '867dc63746a5b6ea', '992a0ee690e601a1', 'f12d3f825f7c31df', 'e4271b6d1739fb86']);
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
// The user's own prompt for key (reviewPrompt / fixPrompt, settings of before the layers), or '': none of theirs
function sharedPrompt(cfg, key) {
  const value = (cfg[key] || '').trim();
  return !value || EARLIER_DEFAULTS.has(hashOf(value)) ? '' : value;
}

module.exports = { DEFAULT_CONFIG, sharedPrompt };
