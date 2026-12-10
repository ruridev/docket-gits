# Using docket-gits

How to sign in, review pull requests, handle the reviews you get, plan a roadmap, and configure docket-gits. For setup, see [Setup](setup.md).

## Signing in

The first time you open docket-gits, it asks you to create an account: a name and a password of 8 characters or more. There is one account and no email, because nothing is ever sent out and the account only guards this app on this PC. From then on every API call needs the signed-in session.

- Creating the account needs a setup code. While there is no account, the server prints a link with the code when it starts (`Create the account: http://127.0.0.1:4649/?setup=...`), and the code is also in `data/setup-code` (readable by your user only). Opening the link fills in the code; the code is removed once the account exists.
- The account is kept in `data/auth.json` (0600): a scrypt hash of the password and the secret that signs the session cookie. A session lasts 30 days and survives restarts.
- Browsers send `localhost` cookies to every port, so the cookie alone is not a session: signing in also gives the page an API token, kept in this browser's storage for this address only and sent with every API call. Another browser or a cleared storage asks you to sign in again.
- **Sign out** ends every session of this account, in every browser.
- Forgot the password? Run `node server.js --reset-password` in this folder. It removes only the account and prints a new setup code; your data stays.

## How it works

AI runs cost money. Costs are shown per pull request and in total.

### Review

```mermaid
flowchart LR
  R[Requested] -->|Review| V[Reviewing]
  V -->|AI runs your skill| D[Needs decision]
  D -->|agree / disagree per finding, then Comment| C[Done]
  R -->|Skip| C
  D -->|Skip| C
  C -->|review requested again| R
```

1. **Review** runs the review skill (`/docket-gits:review` by default, or your own, see [Skills](#skills)) and has it return its findings as JSON.
2. You decide on each finding:
   - **Agree**: it is posted. A reason you add is reflected in the text.
   - **Disagree with a reason**: your reason is posted as your own opinion, marked with `🙅💭`.
   - **Disagree without a reason**: nothing is posted.
3. **Comment** has a new AI session with no tools write the text from the findings and your decisions only (it never sees the pull request), and docket-gits posts it as one review with your `gh` login.

The board lists open pull requests matching `user-review-requested:@me` (requests to a team are not included). It fetches every 5 minutes by default while the page is open (you can limit it to certain hours in **Settings → Refresh**) (and right away when you come back to it), and the **Refresh** button fetches at any time. Each fetch lists the pull requests first and reads full details only for those updated since the last fetch. A pull request comes back to **Requested** when a review is requested again, or when the author has answered all of your comments.

You can drag cards between lanes. Dragging to **Done** skips the pull request, and dragging from **Done** to **Reviewing** reviews it again.

On both boards, **+** in the sidebar adds filters: repository, author, approved, merged, labels and milestone. Each tab keeps its own filters in this browser.

### Get reviewed

```mermaid
flowchart LR
  M[My PR / Has comments] -->|Self-review| R[Running]
  M -->|Address comments| T[Triage each comment]
  T -->|Have the AI plan| R
  R --> P[Needs decision]
  P -->|agree / disagree, then Comment| A[Running: fix and commit]
  A --> K[Check the result]
  K -->|Publish: push, open, post, reply| M
```

- **Self-review** runs your self-review skill. Findings you agree with are fixed; after you check the result, they are posted, the fixes pushed, and each one answered with the commit SHA.
- When a review or self-review could not run a check because its worktree lacked something (a file that isn't in git, such as a generated or linked spec), the result lists it. **Suggest a setup command** has a read-only AI run look at the worktree and your clones and propose a new setup command for the repository. The suggestion keeps going if you close the dialog. Nothing changes until you read it and press **Apply**, which saves it and runs the review again with it. If nothing was missing and the review simply did not run the checks, it gives the steps to run them instead; **Run the review again with these steps** passes them to the next review once. See [The setup command](SECURITY.md#the-setup-step).
- **Address comments** first lists the unanswered comments *without* the AI, so you form your own view before reading the AI's. For each one you agree, disagree (with a reason) or skip.
- **Have the AI plan** returns a plan per comment without changing anything: fix, reply, defer, split into another pull request, create a follow-up issue, or rebut (when the AI thinks your disagreement is wrong).
- You review the plans, then **Comment** has the AI carry them out in the pull request's worktree: it fixes, runs the tests and commits, and writes the replies, issues and split pull requests. Only a run that changes code runs the tests; planning and reply-only runs just read the code. It can't publish anything itself.
- **Check and publish** shows what it made: the commits with their diff, the replies, the issues and the Draft pull requests. Changes to CI or repository settings (`.github/`, `.gitattributes`, ...; the list is under **Checks before publishing**) and executable files are flagged and need an extra confirmation, since they run with the repository's secrets once pushed. **Publish** pushes exactly those commits (never forced; it stops if the branch moved since the run), then creates the issues and pull requests and posts the replies with your `gh` login. If something fails, publishing again does only the rest.

A comment counts as unanswered while you are not the last one to have written in its thread. Fix runs on your own pull requests go one at a time per repository.

### Auto mode

**Auto mode** in the board's sidebar turns on, per repository, an AI that makes your decisions for you. It is off by default, and it works only while the board is open in a browser: close the page and it stops at the next decision, which then waits for you like any other card. The header shows **Auto mode · N** while any repository has it on, and **Turn all off** turns every one off.

While a repository has it on:

- **Review requests** that come in after you turned it on are reviewed, every finding is agreed with, and the review is posted. It approves only when every finding is `imo` or `nit` (or there are none); otherwise it comments.
- **Comments on your pull requests** are planned without your triage (the plan run decides whether each comment is valid), every plan is agreed with, and the fixes and replies are published.
- **Self-review**: write a pull request comment that is exactly `Self-review` (case-sensitive; Draft pull requests too). It self-reviews, fixes and publishes, and reviews again until a review has no findings, up to 5 reviews (**Checks before publishing** sets how many). It then comments `Self-review Done! (N cycles)` and, if the pull request is a Draft, marks it ready for review. To run it again, comment `Self-review` again.

Everything auto mode posts ends with a line saying an AI decided it without a human check, and never says a human read the code. A card it is working on shows **AI decides**; acting on the card yourself takes it back.

It leaves a card to you (**Over to you**, with the reason on hover) when:

- the pull request or one of its open comments was written by someone outside the repository (anyone not an owner, member or collaborator, bots included),
- the fixes change a path that needs an extra confirmation (CI and repository settings by default) or make a file executable; **Checks before publishing** can let it publish the paths instead (executable files always wait),
- a self-review still has findings after the last allowed review (5 by default),
- a step fails, or the pull request branch moved since the run.

### Requirements

The **Requirements** tab is docket-gits' second flow: a finished requirements document goes in, and a merged pull request and a report come out, with no human step in between unless something needs you or you asked for one. Each requirement is a card in the lanes Intake, Plan, Develop, Merge, Your check and Done (change them under **Settings → Board lanes**); a card that needs you is marked, and **Needs a look** shows only those. Click a card for its dialog: what to decide comes first, then its report, progress, pinned requirement and plan.

1. Add a requirement with **+ Requirement**: the repository, the branch to merge into, and the text: pasted, from a Markdown or text file, or read by the workspace's requirement-source MCP server (**Settings → Requirements flow**).
2. The workspace's checks read it (**Settings → Requirements flow → Checks before the start**): a section the document must have, checked by docket-gits, or a point an AI checks the document covers, only when its condition holds. **Import from another workspace** there copies the checks you pick from another workspace's list; one named like a check here replaces it only if you pick it, and nothing changes until you save. The card's dialog shows the text beside their questions. Answer them (a question that isn't required can be skipped: it is decided while planning and written in the report), edit the text if needed, and press **Start**. The text is pinned as shown, with your answers under it (with its SHA-256); later changes to the source don't reach the flow. A changed requirement goes in as a new one.
3. The flow runs on its own:
   - **Plan**: the plan step reads the repository and plans the work in tickets. For each of the requirement's done conditions (the list in its done section, the workspace's **Done when** check), it names the tests that will show it is met, or, only when no test can, how to show it otherwise. Without a done section, the plan writes the conditions itself, and the card says so.
   - **Code**: the code step does the tickets with tests, one commit each, in the flow's own branch. docket-gits pushes it and opens the pull request (yours).
   - **Review and fix**: the review loop step reviews the pull request against the requirement, fixes what it finds and pushes.
   - **Independent review**: the verify step reviews the pull request against the requirement again, in a new run that did not write or fix the change and can't change it: it gets only the requirement, the repository's rules and the change (nothing the steps before it did or found), has no tool that writes, and its `docket-act` only reads. What it finds that asks for a change sends the change back like the review loop's findings. It doesn't run in a round where the review loop already left such findings.
   - **Tests**: the repository's test command, run by docket-gits in the sandbox on the pushed head. Failing tests, findings that still ask for a change, or a done condition whose named tests are not among the passing ones (docket-gits reads the passing tests' names from the output: TAP, node, Jest, Vitest, Go `-v` and pytest `-v`) start the next round from the code step. When tests fail, docket-gits runs the same command on the base branch too: failing tests that fail there as well are not this change's, so the code step is told to leave them, and they are reported apart (a comment on the pull request, an issue, and a requirement that fixes them; a flow that meets the same failures while that requirement is not merged yet comments and waits for it, without a second issue). Each repository's settings say whether the change then waits for that fix, is merged as it is, or waits for you, and whether the fixing requirement starts at once. When that can't be told (the base branch's tests don't run, or the failing tests' names can't be read), the job waits for you instead of sending the change to fix what may not be its doing. When the output gives no names it can read, the conditions are marked as not checked and don't hold the change.
   - **The same failure again**: when the same test (by name) fails, or findings on the same file still ask for a change, in each of three rounds in a row, docket-gits has the next code round write down the premise the earlier fixes shared and check it before changing the code. The round's row and the report show the premise and what the check showed.
   - **Update**: if the branch to merge into moved since, docket-gits merges its latest commit into the flow's branch, pushes that, and runs the tests again on it. A conflict goes back to the code step to resolve.
   - **Show the result** (off until you pick a skill for it in **Settings → Skills**): your step skill shows that the tested head does what the requirement asks, the way you composed it (test output, an API call log, a recording, ...). It may run the tests; it can't commit, push or post. What it showed goes in the report.
   - **Gate**: changes to CI settings, dependencies, migrations, sign-in or permission files and the flagged paths wait for you (on by default).
   - **Merge** of exactly the head the tests passed on, with the latest base in it (if the base moved again, the update comes first), then the **report**, written from what the flow kept, with each done condition and what confirmed it: its tests passed, the show step showed it, or nothing did. A merged card whose conditions nothing confirmed says how many; its plan tab lists them.
   - **Runs that fail for a moment**: when a step's AI run fails because the model server or the provider dropped the connection, timed out, or was busy or rate-limited, the step runs again after 30 seconds, 2 minutes and 5 minutes before the job stops with that error.
   - **Restarts**: a step's AI run writes its output to its log files itself and goes on when docket-gits stops, even when what stops docket-gits stops its whole process tree (on Windows runs are started outside it). The next docket-gits takes it up: its log stays the one shown, its `docket-act` is opened again where the run reaches it, and its answer is used once it ends, so the step isn't started again. A run that needs something of the server that stopped (the proxy of an OpenCode or Hermes run, the browser gateway) is stopped and the step runs again, as is a run whose requirement was started over or removed meanwhile.
4. A job waits for you (**Waiting for you**, counted on the tab) when: the gate holds the change (**Approve and merge**), the code changes flagged files before they are pushed (**Approve and push**), a push of the review loop waits in **Approvals**, tests failed and whether they fail on the base branch too couldn't be told (**Test again**, or **Treat them as this change's and fix them**), the repository has no test command (without an OS sandbox the tests run without it), it has gone as many rounds as the settings allow (15 by default; **Resume** gives it as many more), the same failure is still there after the round that checked its premise (**Resume** goes on, counting rounds and repeats again from there), or you asked to look after a step (**Go on**). Past 5 rounds (by default) it goes on but asks you to take a look. **Start over** plans again on a new branch.

**Settings → Requirements flow** holds the rest:
- **Steps of the flow**: add, remove and reorder the AI steps. An added step is a step skill of one of the six kinds above (plan, code, review loop, independent review, show, report) and must declare that kind's input and output. Each step must take what a step before it gives (the code step the plan's tickets, the review loop and the independent review the pull request, showing the result a tested head with the latest base, the report the merged record), and what a plan, code or review step gives must be taken by a later step (tickets by a code step, commits by the push, findings by the tests). The push, tests, update, gate and merge are always there, in this order. docket-gits checks this when you save and again before a requirement starts, and says which step breaks it. A requirement runs the steps it started with; the tests and the update send it back to its first code step.
- **Waits and rounds**: the steps to wait for you after (the plan, the code before it is pushed, the review loop, the tests (on a head with the latest base in it) before the merge, the report: the card then stays in **Your check**), the gate for risky changes, and the round limits. A wait only adds you: the tests, the gate and `docket-act`'s rules apply the same after it.
- **Which AI runs each step**: name ways to run (Claude Code, Hermes Agent or OpenCode, a model, an effort) and pick one per step, for every repository or for one. Empty: the workspace's AI. The checks and the report only answer, reading nothing but their skill files; the plan, code, review loop and independent review use tools in the sandbox. The independent review is marked when it runs with the same AI and model as the code or the review loop: that is allowed, since it is still a new run that can't change the code, but a model of another family is less likely to share their blind spots.
- **Presets**: rules per language or framework (lint rules, structure rules, other rules), picked per repository and followed by the plan, code and review loop. **Put in the repository** adds a requirement that makes its machine rules the repository's own checks.

Each repository needs a **test command** (**Settings → Claude settings**, next to the setup command): without one, nothing is merged.

**Merge and commits** (**Settings → Requirements flow**), per repository:
- **Merge into**: the branch a new requirement starts with. When you add a repository, an AI reads its branches, recent merges and contributing guide and suggests one with the reason; it is used only once you pick **Use it** and save.
- **Merge method**: a merge commit (the default), a squash, or a rebase, the same with GitHub and with git only. What lands always has exactly the files of the head the tests and the gate passed: a rebase that would give other files, or stops on a conflict, merges nothing (use merge or squash for such a repository).
- **Commit subject rule** (a regular expression): the code and review loop steps are told it; commits that break it are sent back to be reworded before they are pushed. **Prefix of the server's commits** goes before the commits docket-gits writes itself (bringing in the base, the merge or squash commit). **Branch name**: the pattern of the flow's branch, `{id}` (required) and `{slug}` (words of the title); `docket/req-{id}` by default.

**Several repositories.** A requirement can span more than one repository (an API and the web app that calls it): list the further ones under **Further repositories**, one a line with the branch to merge into, in the order to work and merge them (the depended-on one first). Each gets its own branch, pull request and job, worked one after another; each plan sees the plans before it. **Settings → Requirements flow** chooses how they merge: **together** (the default) merges none until every one has passed its tests, update and gate, then merges them in order; **each** merges each as soon as it passes. The way is kept from when the requirement started.

**Tickets as issues** (off by default, **Settings → Requirements flow**): the plan's tickets are opened as issues of the repository and listed in the pull request; after the merge the report is commented on each and they are closed. The flow writes only to the issues it opened. Not with git-only hosting.

**Git only.** A workspace whose repositories aren't on GitHub (a local git server, a plain SSH remote) can set **Git hosting** to **Git only** (**Settings → This workspace**) and each repository's **Remote** next to its test command. There are no pull requests, comments or issues then: the flow pushes its own branch, the review loop pushes its fixes there, and the merge puts exactly the head the tests and the gate passed into the branch to merge into, by the repository's merge method (never forced; it already holds the latest base after the update step). The pull request board stays empty in such a workspace. Each step's skill can be changed under **Settings → Skills**. The flow merges only through `docket-act`'s rule; see [SECURITY.md](SECURITY.md#the-requirements-flow).

### Roadmap

A plan is one Markdown file. Heading depth is the issue tree, the text under a heading is the issue description, and attributes go in `{...}` at the end of the heading:

```markdown
# Notification settings screen {issue=#314 start=2026-11-05 end=2026-11-13 @alice labels=backend,ui sprint="Sprint 12"}

Description

## API {start=2026-11-05 end=2026-11-07}

## Docs {issue=#41 repo=acme/docs}
```

- The first time you open a GitHub Project, choose which of its Date fields hold the start and end dates, and which Iteration field holds the plan's iteration (`sprint=` in the Markdown). Nothing is guessed from field names, and **Field settings** changes the choice later. A field left as **Not used** stays in the plan only.
- A Project without Date fields can still be planned. Add Date fields to it later and choose them in **Field settings**: the plan's dates then show as changes, and the next **Push changes** writes them to GitHub.
- Filters also offer the Project's own fields: text (contains), number and date (range), single select and iteration.
- Edit plans on a timeline: drag bars to move them or change their dates, add sub-issues, or import existing issues by URL.
- **Apply to GitHub** creates the issues (parents first), links sub-issues and can add them to a GitHub Project with dates and iteration. **Push changes** updates them later.
- Changes made on GitHub are pulled back in. A field changed on both sides is shown as a conflict for you to resolve, and pushing stops instead of overwriting newer changes on GitHub.
- Plans are stored under `~/docket-plans` by default, one folder per GitHub Project, in a git repository so you can see what changed.

## Configuration

All settings are in **Settings**, from the account menu at the top right. They are saved when you press **Save**, and can be exported to and imported from `docket-settings.json`. They belong to the workspace you are in, except those marked **All workspaces**.

- **This workspace**: its name, where there is no OS sandbox what that opens (see below), its GitHub login, its AI (Claude Code, OpenCode or Hermes Agent, see below), who AI runs commit as, the name of branches a fix splits off (`{pr}`, `{head}`, `{name}`; empty lets the AI name them).
- **Execution & logs**: how many runs at once for the whole PC (2), the most turns and minutes of one run (200 and 120; 0: no limit), how long to keep logs (empty: until you delete them; a number of days deletes older ones every day).
- **Local-model runs** (in the same pane, for the whole PC): how many OpenCode or Hermes runs go at once across all workspaces (1), and the free memory in GB the PC must have before one starts (2; 0: no check). A run past either waits, and its card says why: a local-model run ahead of it, or how much memory is free and needed. Claude runs follow only the first limit.
- **Work targets**: working directory, repositories (each can have its own working directory), whether review requests show only from those repositories (on in new workspaces, so two workspaces on one GitHub account never mix), pull request authors to show, how long merged and done pull requests stay on the board.
- **Skills**: the skill of each step, for the workspace and per repository (below), and copy to customise.
- **Claude settings**: model, effort, each repository's setup and test commands, and the workspace's **Registry credentials** for setup commands (shown once a repository has a setup command; see [Security](SECURITY.md#the-setup-step)). Reviews and self-reviews only read the code by default (the author has run the tests); **Run the tests in reviews too** has them run the checks as well.
- **Checks before publishing**: check steps (below), the paths whose changes need an extra confirmation (one glob per line from the repository root, `*` within a folder, `**` across folders), how many self-review rounds auto mode runs, and whether auto mode waits on those paths.
- **Roadmap**: GitHub Projects, iterations and periods to list, plan folder.
- **Refresh**: how often the screen and GitHub are refreshed, and during which hours.
- **Language**: display language (English / 日本語 / 한국어), the language the AI writes in, a language per pull request author, and the agree / disagree marks.
- **Theme**.
- **Board lanes**: add, remove, rename and reorder the lanes of the three boards, and choose the lane for each state of a card (on the requirements board: not started, each step of the flow, waiting for you after the last step, done; a step you add starts in the lane of the step before it). Every state is in exactly one lane, so no card is left off the board. **Edit lanes** on the board changes the order and names too.

### Without an OS sandbox

Where this PC has no OS sandbox (Windows, or Linux where `bubblewrap` can't start), every step runs without one, as you. The header shows **No sandbox**, and **Settings → This workspace** says what that opens. See [SECURITY.md](SECURITY.md#without-an-os-sandbox) before you use it on repositories others write to.

### Claude Code, OpenCode or Hermes Agent

Each workspace picks the AI its runs use under **Settings → This workspace → AI**: **Claude Code** (the default), **OpenCode** ([opencode.ai](https://opencode.ai)) or **Hermes Agent** ([Nous Research](https://github.com/NousResearch/hermes-agent)).

- **OpenCode** is the one you already use, as you set it up: docket-gits finds `opencode` on `PATH`, the path you give, or the CLI that OpenCode Desktop bundles, and shows its version, the model your OpenCode config names (`"model": "provider/model"`; without one, that OpenCode picks its own default), the hosts runs will reach, your MCP servers, which are off in runs, and your plugins, which run. There is nothing else to fill in: change the model or provider in your OpenCode config, as you would for OpenCode itself. Only for a provider whose hosts docket-gits can't tell, list them under **Hosts OpenCode runs may reach**. A version docket-gits wasn't checked with (1.19.6, 2.5.1) gets a notice, not a refusal; one that lacks what runs need is refused with what to update ([Setup](setup.md#requirements)). A workspace that had a model server and model of its own for OpenCode in older settings keeps them as an **override** when they differ from what your OpenCode uses (the settings say so, with a button to remove it), and drops them when they are the same.
- **Hermes** is also the one you already use, as you set it up: docket-gits runs `hermes` (on `PATH`, or the path you give) with your config (`config.yaml` in your Hermes home: its `model`, provider and plugins) and your provider's keys, and shows the model, the provider, the hosts runs will reach, your MCP servers, which are off in runs, and your plugins, which run. There is nothing else to fill in: change the model or provider in your Hermes config, as you would for Hermes itself. Only for a provider whose hosts docket-gits can't tell (`provider: auto` without a `base_url`, a provider it doesn't know), list them under **Hosts Hermes runs may reach**. A workspace that had a model server and model of its own for Hermes in older settings keeps them as an **override** when they differ from what your Hermes uses (the settings say so, with a button to remove it), and drops them when they are the same.
- Every run of the workspace (reviews, self-reviews, fix plans, post text, setup suggestions, fixes, check steps) then runs with OpenCode or Hermes. Runs on a model server on this PC (OpenCode and Hermes runs whose provider is on this PC) go as many at once as the PC-wide local-model limit allows (see [Configuration](#configuration)); runs on a cloud provider follow only the general limit.
- They run inside the OS sandbox where there is one (macOS, or Linux with `bubblewrap`), and without it on Windows ([Without an OS sandbox](#without-an-os-sandbox)). See [SECURITY.md](SECURITY.md#opencode) and [SECURITY.md](SECURITY.md#hermes-agent).
- OpenCode: its sandbox reads your OpenCode config and sign-ins (read-only) and reaches only your provider's hosts (a model server on this PC directly, others through an allow-list proxy), the run's `docket-act`, and what the settings give every AI run (registries for repositories turned on, local ports, the browser for Playwright). Skills: your OpenCode skill folders (`~/.config/opencode/skills`, `~/.agents/skills`, your config's `skills.paths`) and your Claude Code skills, read-only, with docket-gits' own (as `docket-gits-<name>`, since OpenCode can't read the Claude Code plugin); a step's skill is called with `--command` (or its text goes in the message, where that OpenCode has no `--command`), and the step pickers list your skills from those folders that declare a step. Your MCP servers and sessions are not used (your plugins are, inside the sandbox), and neither is the repository's own OpenCode setup (`opencode.json`, `.opencode/`). In **Which AI runs each step** of the requirements flow, an OpenCode model is `provider/model` of your config.
- Each OpenCode run is recorded: docket-gits writes its events (`opencode run --format json`) as they come to one jsonl file per run, under `runs/docket-gits` in OpenCode's data folder (`~/.local/share/opencode`, or `opencode` in `XDG_DATA_HOME`; **OpenCode run records** in the settings changes the folder), first line as for Hermes below with `"agent":"opencode"`. OpenCode's own database for the run stays in the run's home and goes with it.
- Hermes: its sandbox reads your Hermes config (as a copy without your MCP servers and messaging platforms), sign-ins (`auth.json`) and plugins (read-only), gets only the keys its provider takes, and reaches only your provider's hosts (a model server on this PC directly, others through an allow-list proxy), the run's `docket-act` and what the settings give every AI run (registries for repositories turned on, local ports, the browser for Playwright), so a Hermes run reads the pull request with `docket-act` (and from git in its worktree), like a Claude run. Skills come from your Hermes skills folder (`skills` in your Hermes home: **Hermes home** in the settings, else where Hermes itself looks: `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` elsewhere), and the skills you pick for steps are found there. Only the skill a run uses is copied into it, read-only, with docket-gits' own skills (as `docket-gits-<name>`, since Hermes can't read the Claude Code plugin); your Hermes sessions, memory and the rest of its `.env` are not used. In **Which AI runs each step** of the requirements flow, a Hermes model is a model of your Hermes config's provider (`hermes -m`).
- Each run is recorded: docket-gits writes its events (Hermes' `--format stream-json`) as they come to one jsonl file per run, under `runs/docket-gits` in your Hermes home (**Hermes run records** in the settings changes the folder). The first line says what was run, in the shape every docket app writes (`{"type":"docket-run","v":1,"app":"docket-gits","agent":"hermes","skills","model","prompt","startedAt","meta"}`, with the kind of run, repository, pull request and log name in `meta`). docket-gits never deletes these files. Claude Code runs keep theirs where Claude Code always does, under `~/.claude/projects`.
- Costs are not shown for OpenCode and Hermes runs, and a board card's run that was going when the server restarted is not picked up again: the card goes back to where it was. A requirement step's run is (see the requirements flow).

### Check steps

A check step is a check of your own, for example a security check, that runs before a review result is posted or before a fix is published. Add them under **Settings → Checks before publishing**, each with a skill (and its arguments) or instructions, and the repositories it applies to (none ticked: all).

- It runs right after the review or the fix run, in the same worktree, as a run that only reads: it runs the tests only when **Run the tests in reviews too** is on. A fix check is told which commits the fix added.
- Steps run from the top and stop at the first failure. The card shows **Checking: <name>** while one runs, and **Check failed** after.
- A failed check doesn't block: the review or publish dialog shows why, and you tick that you read it to post or publish anyway. Auto mode leaves the card to you instead.
- A check that fails to run or gives no readable answer counts as failed.

A check step's skill arguments can use `{pr-number}`, `{pr-url}`, `{repo-name}`, `{owner-name}` and `{full-repo-name}`, for example `{pr-number} --repo {repo-name}`.

### Skills

What runs do is made of skills in three layers, all in docket-gits' own Claude Code plugin `docket-gits` ([skills/](../skills), standard Agent Skills folders). Every skill has a fixed input and output, declared in its `SKILL.md` under `metadata` (`docket-gits-layer`, `docket-gits-input`, `docket-gits-output`, `docket-gits-uses`):

- **Function skills** do one action: the `docket-act` actions (`read-pr`, `comment`, `line-comment`, `reply`, `push`, `merge`; the same in every run, never replaced, and an AI can't call one on its own, `disable-model-invocation`, so the skills above follow them by reading their files), and `review`, `triage-comments`, `fix-finding`, `implement-ticket`, `check-requirement`, `plan`, `report`, `suggest-base` (a new repository's merge target).
- **Module skills** bundle function skills: `review-summary-comment` and `review-line-comments` (review, then one comment or a comment per line; on someone else's pull request each waits for your approval), `self-review-loop` (review and fix until no finding asks for a change), `implement` (every ticket, one commit each), `address-comments` (fix each approved comment and draft its reply).
- **Step skills** are the steps of the two flows, made of function and module skills: `step-review` (or `step-review-summary-comment`, `step-review-line-comments`), `step-fix-plan`, `step-fix-apply`, `step-self-fix`, `step-check`, `step-plan`, `step-code`, `step-loop`, `step-show` and `step-report`.

docket-gits fixes only the shapes: it checks each step's answer (a review lists findings with file, line, severity, what is wrong and how to fix it), and stops the run and says what is wrong when it doesn't keep its shape. What shows a result is your composition, not the app's. docket-gits keeps only the outer limits of a run: its turns and minutes.

**Settings → Skills** picks the step skill of each step, for the review flow (review of others' pull requests, self-review, the plan for review comments, carrying out the approved plan, fixing the self-review findings you agreed with) and the requirements flow (check, plan, code, review loop, show the result, report), and shows which function and module skills it uses. The default is the plugin's (**Show the result** is off). A skill of your own can be picked only when it declares the step's layer, input and output; otherwise saving says why. **Step skills per repository** lets a repository use another skill than the workspace's for any step, checked the same way, before a run too. Every run starts with its step's skill and the pull request's URL: there is no other way in.

Settings of earlier versions move onto the steps by themselves, and **Settings → Skills** says what moved where until you have seen it:

- A skill you picked for a role becomes the skill of its step(s). A repository's own review, self-review or fix skill becomes that repository's pick for the steps it ran (self-review: also fixing the findings you agreed with; fix: the plan for review comments and carrying it out). One that declares no layer, input and output is marked as carried over: it runs as before, and its answer is checked. A skill you called with arguments of your own goes into a new step skill that calls it with them.
- Your own review or address-comments prompt goes, word for word, into new step skills, picked for the steps it ran as. A default an earlier version saved just goes.
- A repository's setup command becomes the input of its **setup** step, which docket-gits' own step skill (`docket-gits:step-setup`, made of the function skill `setup-command`) runs as it is, with no model. A repository can pick a setup skill of yours instead (see [Security](SECURITY.md#setup-skills-of-your-own)).
- The npmrc set for the workspace, or your `~/.npmrc` when it was empty (as earlier versions read it), becomes **Registry credentials** that read that file, one per registry it signs in to or names. The tokens stay in the file; nothing is copied. A new workspace reads no `~/.npmrc` of its own accord: list the registries its setup commands sign in to.
- These new step skills are kept in the workspace's settings (picked as `kept:<name>`, listed under **Skills moved from earlier settings**), and a run starts with their text: nothing is written into your skills folders. **Copy to my skills** copies one, as a step skill of your own, into your skills folder (Claude Code's, or your Hermes home's); pick the copy for its step to use your edits. A start that stops halfway, or importing the same settings again, keeps no second copy.

To change a default skill a little, **Copy to customise** copies it, of any layer but the `docket-act` actions, under a new name into your skills folder (Claude Code's, or your Hermes home's when the workspace uses Hermes). The copy keeps its layer, input and output: pick a copied step skill for its step; to use a copied function or module skill, point a copied step skill at it. The plugin's own files are written over when it updates.

Runs don't need the plugin installed: a Claude run loads it from this folder for itself (`--plugin-dir`) unless Claude Code has the same version installed, and still calls its skills as `/docket-gits:<name>`, so the session records show which skill ran. To use the skills in Claude Code yourself, install the plugin there:

```
/plugin marketplace add ruridev/docket-gits
/plugin install docket-gits@docket-gits
```

OpenCode and Hermes can't read the Claude Code plugin. To use the skills in your own OpenCode or Hermes, press **Install in OpenCode** or **Install in Hermes** under **docket-gits' skills** in the settings: it copies the skills their runs get (named `docket-gits-<name>`, linking to each other) into OpenCode's skills folder (`~/.config/opencode/skills`), or into a `docket-gits` folder in your Hermes home's `skills`. Nothing is installed until you press it, and no settings file of OpenCode or Hermes is changed. docket-gits remembers what it wrote (a hash of each copy, in `data/skill-installs.json`), so after an update the settings say a new version is there; press the button again to install it. A copy you edited is never written over: it is listed and left as it is, unless you press **Replace my edited copies** twice. Copies of skills a new version no longer has are removed, unless you edited them.

### Claude

- Skills are read from `.claude/skills` in the working directories and your home directory.
- Every run works in the pull request's worktree (see [SECURITY.md](SECURITY.md#claude-settings-and-worktrees)), with your working directory added read-only so its other repositories can be read. Its skills are passed to the run as a plugin (still invoked as `/<skill>`); the settings, hooks, skills and plugins in the pull request's own `.claude/` are not loaded (its `CLAUDE.md` still is, as text like the rest of the code). Bash commands run in Claude Code's sandbox and need no allow list; `allowed-tools` in a skill is not needed for docket-gits (it still applies when you use the skill yourself).
- Steps of a skill that write outside the worktree (for example `git fetch` or `git worktree add` in a clone under your working directory) fail. The worktree is already at the pull request head, with the base branch fetched (`origin/<base>`), so skills can work in the current directory.
- A run reaches GitHub only with `docket-act` (`docket-act --help` in a run), pinned to its pull request: `gh` in a run has no login. docket-gits' own review and fix runs are told to hand what they would post back instead, and docket-gits publishes it after you check it. Opening pull requests and creating issues are not `docket-act` actions.

### Approvals

What an AI run asks `docket-act` to send (a comment, a line comment, a reply, a push) waits under **Approvals** in the header when the pull request is someone else's, and on your own pull requests unless **Settings → Checks before publishing → Writes to your own pull requests** sends them right away (up to a number per run). A pull request is yours when its author is the workspace's GitHub login.

- Each item shows exactly what will be sent. **Approve and send** sends it as it is; **Reject** drops it. A push is refused if the branch moved since.
- The workspace's check steps run on new items; a failed one asks you to tick that you read it.
- docket-gits never merges someone else's pull request. It merges your own only when the [requirements flow](#requirements) opened it, after its checks.
- When the review step's skill posts by itself (for example `docket-gits:review-summary-comment`), its comment is what goes out: the card moves to the posted lane and the board doesn't post the findings again.
- **Recent** lists the latest writes, approvals, rejections and refusals; all of them are kept in `acts.jsonl` in the workspace's data folder.

## Workspaces

A workspace is a world of its own on one PC, for example one for work and one for personal projects. The switcher in the middle of the header shows the workspace you are in; open it to go to another or to create one. Nothing of one workspace shows on another, and there is no view of all of them.

- **Its own**: repositories and working directory, GitHub login, commit author, Claude and run settings, step skills, roadmap, polling, lanes, filters and board layout, and its data: the board, logs, results waiting to be published (`data/workspaces/<id>/`), and the clones, worktrees and package cache of its runs (`~/.docket-gits/workspaces/<id>/`).
- **Shared by all**: the sign-in, the theme, the display language, the screen refresh interval, how many AI runs the PC runs at once, and the local-model limit and memory check.
- **Keep running**: switching only changes what the page shows. Runs, polling and auto mode of the other workspaces go on (polling and auto mode only while some page shows that workspace).
- **New workspaces** start empty or with a copy of another workspace's settings (not its board or data). After that the two are independent, except that you can [import requirement checks](#requirements) from one into another.
- **The first start** after updating moves your settings and data into a workspace named **Default**, and keeps the GitHub sign-in it used: when the server has `GH_TOKEN` (or `GITHUB_TOKEN`) in its environment, that variable becomes the workspace's **Token environment variable**; otherwise the workspace is pinned to the `gh` account you are signed in with. Nothing is lost; its clones and worktrees stay where they were.

### GitHub login per workspace

Under **Settings → This workspace**, give each workspace the login it uses for GitHub: fetching, posting and pushing, and the reads of its AI runs through docket-gits.

- **Token environment variable**: the name of an environment variable of the server that holds a token, for example `WORK_GH_TOKEN`. Only the name is saved.
- **gh account**: an account signed in with `gh auth login` (`gh auth status` lists them). docket-gits asks `gh auth token --user <account>`, so `gh auth switch` doesn't change which account a workspace uses.
- Both empty: the account active in `gh`.

When a workspace's login can't be had, its GitHub calls fail; docket-gits never falls back to another workspace's login.
