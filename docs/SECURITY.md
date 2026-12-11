# Security

docket-gits runs an AI agent on pull requests that anyone can write. The diagram is in the [README](../README.md#how-ai-runs-are-contained).

**Why.** Anyone who can open a pull request or write a comment can put instructions in it, and an AI agent that reads them may follow them (prompt injection). Running tests also runs the pull request's own code. With your `gh` login, either could merge, push, or send your tokens out. Telling the agent not to is not enough, so docket-gits limits what it can reach instead.

**How.** Only the server holds your `gh` login. Everything that handles a pull request's files runs in a sandbox with no credentials. A run reaches GitHub only with `docket-act`, a command that asks the server for actions on the one pull request the run was started on; the server decides what is allowed and adds your token itself.

**What you get.**

- A hostile pull request or comment can't write to someone else's pull request as you: nothing is posted or pushed there until you approve it, and docket-gits never merges it.
- Your tokens, SSH keys and other credentials never enter a run, so a run can't leak them.
- You can let the AI review, run tests and fix pull requests from people you don't fully trust. You read what it made before publishing, but you don't have to watch the run.

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-gits/security/advisories/new), not in a public issue.

## The rules

| Part | Rule |
| --- | --- |
| GitHub | A run reaches it only with `docket-act`, over a socket of its own, pinned to the pull request the run started on: any other repository or pull request is refused. Runs hold no token; `gh` in a run has no login. |
| Writes from runs | Comments, replies and pushes on someone else's pull request wait in **Approvals** and are sent exactly as stored once you approve them; docket-gits never merges them. On your own pull requests the settings decide (off by default: they wait too). Every write, approval and refusal is recorded. |
| Publishing | Posts, pushes, replies, issues and pull requests are made by docket-gits itself, after you approve them on the board. It pushes exactly the commits you saw, never forced. |
| AI run | Claude runs in Claude Code's sandbox, OpenCode and Hermes runs in docket-gits' own (`sandbox-exec` on macOS, `bubblewrap` on Linux): no `gh` login or other credentials, no docket-gits data, writes only its worktree and the package cache. Claude reaches no internet; OpenCode and Hermes get your model provider's key and reach only its hosts. Registries and local ports are off by default. |
| The pull request's `.claude/` | Not loaded. Its settings, hooks, skills and plugins can't widen the sandbox. |
| Comments | Read only by runs that commit and publish nothing (review, self-review, fix plan). A fix run gets only the plan you approved. |
| Setup command | Its own sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux). Network only through a proxy that passes reads and adds your registry token itself. |
| Browser for Playwright | Its own sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux), off by default. Reaches loopback only. Turning it on also lets runs use local ports. |

`npm run check:sandbox` checks all this with one short real run. Where this PC has no OS sandbox (Windows), the sandbox rows don't hold: see [Without an OS sandbox](#without-an-os-sandbox).

## What a run can still do

- Read its own pull request on GitHub (its body, diff, files, comments and checks), and files your user can read outside the denied paths (other repositories in your working directory, shell history, other tools' settings, the data of other apps on this PC). Add folders where you keep secrets under **Folders AI runs can't read**.
- Reach the local ports you allow. A local service without authentication would be reachable, and so would the API of any other app on this PC that listens on a local port, with whatever sign-in secret the run could read.
- Read the values you put in **Env vars for AI runs**: they reach runs and the setup command, and so the pull request's code.
- Leave files in the worktree. Files that are not in git stay for the next run, so a review run that read a hostile comment can leave something a later fix run uses.
- Send what it read to a package registry you turned on for the repository, by publishing with a token of its own.
- Put what it read into the text it hands back.

So configure only repositories you trust, turn registries on only where everyone who can open a pull request or comment is trusted, and read findings, replies, plans and diffs before you publish them.

## Claude settings and worktrees

- Runs start Claude with your user settings only (`--setting-sources user`), so a `.claude/settings.json`, hook, skill or plugin committed in the pull request can't run commands outside the sandbox or widen it.
- docket-gits keeps a clone of each repository under `~/.docket-gits/repos` (`~/.docket-gits/workspaces/<id>/repos` for workspaces other than the first) (borrowing the objects of your own clone under the working directory, if it finds one, so it is quick) and makes a worktree per pull request under `~/.docket-gits/worktrees`, on a branch `docket/pr-<number>`. Each run starts it at the pull request head. Untracked files such as installed dependencies stay, so they are installed once per pull request. The worktree is removed when the pull request leaves the board. Your own clones are never written to.

## docket-act and publishing

- `docket-act` is a run's only way to the Git hosting, for reading and writing. When a run starts, docket-gits pins its target (the repository and pull request) and opens a socket and key for that run alone, closed when the run ends. The command sends each action there; called anywhere else (your terminal, after the run) it fails. The rules are all in the server, so a run that ignores its instructions can't get around them.
- Reads: the pull request, its diff, files, comments and checks. Writes: a comment, a line comment, a reply in a review thread, a push of the run's commits on top of the pull request head (never forced), a merge.
- **Whose it is decides what a write does.** A pull request is yours when its author is the workspace's GitHub login, else it is someone else's. This is not a setting and holds in every mode:

  | | Read, report, change the worktree | Comment, push, merge |
  | --- | --- | --- |
  | Yours | Right away | As the settings say (**Settings → Checks before publishing**): wait in **Approvals** (the default), or sent right away up to a number per run. Pushes that change flagged paths wait. Merged only when it is a pull request the requirements flow opened, by the flow itself, after its checks and the gate (below) |
  | Someone else's | Right away | Waits in **Approvals**; sent exactly as stored once you approve it. Never merged |

  Your own pull request isn't fully trusted either: it holds other people's comments and dependency code.
- The workspace's check steps run on what a run left in **Approvals**, in the same worktree; a failed one asks for a tick before you approve.
- Every write, approval, rejection and refusal is recorded in `acts.jsonl` in the workspace's data folder, and the latest are shown under **Approvals**.
- The Git hosting sits behind one interface in the server (`hosting.js`): GitHub through `gh` with the workspace's login, or a hosting with git only, which has no pull request actions (only push and merge).
- Each [workspace](usage.md#workspaces) uses only its own GitHub login, for docket-act and for docket-gits' own `gh` and `git` calls; when it can't be had they fail instead of using another. Runs can't read the other workspaces' clones, worktrees and caches.
- The `docket-act` function skills ([Skills](usage.md#skills)) only tell a run how to use `docket-act`; they are not a lock. A run that ignores its skills can call `docket-act` directly, and the server's rules above are what hold.
- `docket-act`'s safety rests on the sandbox: a run can't read your token only because the sandbox denies the files that hold it.
- docket-gits reads the run's commits from its clone, checks that they build on the pull request head, shows them, and pushes exactly those commits from that clone without force. Agent runs never run git hooks (`core.hooksPath` is `/dev/null`).
- The agent's commits are code you push to your repository: read the diff. Changes to CI or repository settings and executable files are flagged and need an extra confirmation, because they run with the repository's secrets once pushed. Which paths count is a list per workspace (CI and repository settings by default); executable files always count. Protect your default branches.
- A fix run starts a new session that gets only the plan you approved (or, with **Follow PR comments**, your own last comment, which docket-gits fetches by your login) and the code. The plan was written by an AI that read the comments, so read it before you approve it. A post is written by a run with no tools that sees only the findings and your decisions.

## The requirements flow

The requirements flow turns a requirements document into a merged pull request with no human check in between, so the gate before merging is the machines' and the gate for risky changes'. Its untrusted input is the requirements document: other people can edit it.

- **The text is pinned at the start.** You read the text and press **Start**; docket-gits pins exactly that text (and its SHA-256, which the page sends with the request, so a text that changed after you looked is refused). Every step works from the pinned text, given to the AI as data in a tag it can't close. A later change to the document never reaches the running flow.
- **The checks before the start** read the draft in a run whose one tool reads docket-gits' skill files and nothing else (no other files, commands, network beyond the model, or `docket-act`), and their questions and answers are only shown to you; your answers are pinned with the text. The report at the end is written the same way, from what the flow kept.
- **Steps you add or move** (**Settings → Requirements flow → Steps of the flow**) are AI steps only, each a step skill run with the tools and sandbox of its kind. The push, tests, update, gate and merge are the server's: no setting removes, skips or reorders them, and a code step can't come after the push and a review step (which may push fixes) can't come after the tests, so everything merged went through them. The list is checked when it is saved and again before a requirement starts or starts over, and a requirement keeps the list it started with.
- **Waits after a step** (**Settings → Requirements flow**) only add you: none of them, and no other setting there, lets through what the tests, the gate or `docket-act`'s rules stop. The AI picked for a step runs in the same sandbox and under the same rules as the workspace's.
- **Reading from an MCP server** happens in a step of its own: one Claude Code run with only that MCP server (`--strict-mcp-config`), only the read tools you listed, and no other tools (no files, commands or `docket-act`). The text it brings back is a draft you check before it is pinned. No other run loads the MCP server. Keep the server's secrets in environment variables (`${VAR}` in its config), not in docket-gits' settings.
- **The flow's own pull request.** The flow writes in a branch of its own (`docket/req-<id>`), pushes it without force and opens the pull request with the workspace's login, so it is yours. Runs on it get it as their `docket-act` target marked as the flow's: their pushes and comments go out within the per-run limit, and a push that changes flagged paths waits in **Approvals** like any other. The server pushes the code step's commits itself and holds them, before pushing, when they change flagged paths.
- **Merging.** Only the server merges, through the same rule as `docket-act merge`: the pull request must be the user's own, opened by this requirement's flow, at its merge step, with the repository's test command passed and the gate cleared on exactly the head being merged; GitHub is told that head, so a push after the checks fails the merge. Just before merging, the base branch's latest commit must already be in that head (the update step merges it in and the tests run again), so what lands is what was tested. That holds for each merge method: the commit the base becomes must have exactly the tested head's files, checked before the merge (a rebase that would change them is refused) and, on GitHub, on GitHub's merge commit after it. The flow's commit rule is checked before its commits are pushed, by the server and by `docket-act push`. The merge target an AI suggests for a new repository comes from a run that can only read its skill files, given the branch names and history as data; it is never used until you pick it. Someone else's pull request is never merged, whatever its state, and a run calling `docket-act merge` on the flow's pull request is refused.
- **Several repositories**: each repository of a requirement is its own flow with its own branch, pull request, checks and gate, and the merge rule above holds for each one separately; "together" only waits longer before merging, it never merges a repository whose own checks and gate didn't pass on its head.
- **Issues** (off by default): the server opens the plan's tickets as issues of the flow's own repository, and later comments the report on them and closes them, through `docket-act`'s issue rule: only that repository, and only the issues this flow opened. Runs have no issue actions. Their text comes from the AI's plan of the pinned requirement; turn this on only for repositories where that text may be public.
- **Git only** (no hosting): there is no author to compare, so the only target a run can get is the flow's own branch, which the server made; the merge moves the base branch to exactly the checked head with a plain push, and only when that head already holds the base (nothing is forced or rewritten). A repository's remote in the settings must be a plain git address: options and remote helpers (`ext::`) are refused.
- **Done conditions** come from the pinned text's done section and reach the plan, code and show steps as data in a tag they can't close, like the requirement. Checking them adds no command: docket-gits only reads the names of the passing tests from the output of the repository's own test command. A condition can only hold the change back (its named tests did not pass), never let anything through.
- **The independent review** (the verify step, in the steps by default): a new run reviews the change after the review loop, given only the pinned requirement, the repository's rules and the change, with no tool that writes and a `docket-act` that only reads, so it can't push, post or fix away what it found. Its findings can only send the change back; it never lets through what the review loop, the tests or the gate stop.
- **Machine checks**: the repository's test command (**Settings → Claude settings**), run by the server in the OS sandbox with no network but local ports (when **Let AI runs use local ports** is on, for a database the tests use), writing only the worktree, the package cache and its own temp folder. Without a test command nothing is merged; without an OS sandbox (Windows) the tests run [without it](#without-an-os-sandbox). Dependencies are installed by the setup command through the setup proxy (registries only), and runs reach registries only for the repositories you turned on.
- **The gate for risky changes** (on by default, **Settings → Requirements flow**): a change to CI settings, dependency manifests and lock files, migrations, files named for sign-in, permissions, security or credentials, or the workspace's flagged paths, waits for you before it is merged; approving covers that head only. Turned off, whoever can edit a requirements document can get such changes merged once the tests pass.
- Every step is an AI run like the others, in the same sandbox, with the same record (Claude Code's session file, or the OpenCode or Hermes run's jsonl) and log; docket-gits never deletes them, and Claude Code doesn't either when a run starts (each run sets `cleanupPeriodDays` to 100 years for itself; your own Claude Code still removes old sessions as its settings say). Removing a requirement from the list leaves its records.

## Auto mode

Auto mode takes away the human check before posting and pushing, for the repositories you turn it on for. Runs keep the same sandbox and `docket-act` rules, and docket-gits still does the posting, but nobody reads the findings, plans or diffs first. So:

- It skips pull requests and comments by anyone outside the repository (`authorAssociation` other than `OWNER`, `MEMBER` or `COLLABORATOR`, bots included), and changes to the flagged paths or executable files (you can let it publish the flagged paths; executable files and outside authors always stop it). A collaborator's account that is taken over can still steer it.
- What the AI hands back is pushed and posted with your `gh` login, approvals included. Turn it on only for repositories where you accept that, and protect your default branches.
- It runs only while the board is open, so it never works without you knowing.

## Without an OS sandbox

On macOS, and on Linux with a working `bubblewrap`, everything above holds. Where there is no OS sandbox (Windows, or Linux where `bubblewrap` can't start), every step runs the same, only without the sandbox: AI runs, the repository's commands, setup commands and the browser run on this PC as you. There is no mode to choose. On Linux with `bubblewrap` but without `socat`, which Claude Code's sandbox also needs, Claude runs go without it the same way (the other steps stay in docket-gits' sandbox), and the header shows **No sandbox** too.

- A run can then read your credentials, write outside its worktree and reach any host. It can also read your GitHub token and use it directly, going around `docket-act` and your approval. Pull requests others opened can run commands on this PC.
- Use docket-gits there only for your own requirements and repositories: what happens is your responsibility.
- The header marks such a PC with **No sandbox**, and **Settings → This workspace** says what that opens.
- docket-gits' own rules don't change: writes to others' pull requests still wait in **Approvals**, and docket-gits never merges them. Only the sandbox that kept runs from going around those rules is gone.

What each part keeps and loses there:

| Part | With the OS sandbox | Without it |
|---|---|---|
| Claude runs | [Claude Code's sandbox](#claude-codes-sandbox) | Run as you |
| OpenCode and Hermes runs | docket-gits' sandbox; the provider's hosts only, through the allow-list proxy ([OpenCode](#opencode), [Hermes Agent](#hermes-agent)) | Run as you, with no proxy: any host. They also read the repository's own OpenCode setup |
| Setup command | Its own sandbox; registries only, through the setup proxy ([The setup step](#the-setup-step)) | Runs as you. It still goes through the setup proxy, but nothing holds it there |
| The repository's tests | The sandbox, local ports only ([The requirements flow](#the-requirements-flow)) | Run as you |
| Browser for Playwright | Its own sandbox; loopback only ([The browser for Playwright](#the-browser-for-playwright)) | Runs as you. Page traffic still goes through the loopback-only proxy |
| `docket-act`, approvals, merging | Pinned to the run's pull request; writes to others' wait for you | The same rules, but a run can read your `gh` login and go around them |

## Claude Code's sandbox

- Bash commands run in [Claude Code's sandbox](https://docs.anthropic.com/en/docs/claude-code/sandboxing). A run can't read credential stores (`~/.ssh`, `~/.config/gh`, the macOS keychain, `~/.aws`, `~/.netrc`, `~/.npmrc`, `~/.gitconfig` (runs get a copy with only your name and email), ...) or docket-gits' `data/`, nor the folders listed under **Folders AI runs can't read** (settings of the workspace; the setup command, Hermes and the browser for Playwright can't read them either).
- It can write only to its worktree, to what a commit needs in docket-gits' clone, and to the package cache. It can't change that clone's git config or hooks, or any branch outside `docket/`.
- Where the OS has the sandbox, runs refuse to start if it is unavailable. Where there is none, they run without it ([Without an OS sandbox](#without-an-os-sandbox)).
- Claude's own tools follow the same rules: reading those paths and editing your working directory are denied, web fetch and search are off, and your MCP servers are not loaded.
- A run gets only the Claude Code tools its kind needs, never your whole tool list (no subagents, web, schedules, messages to other sessions or other shells): reviews, self-reviews, fix plans, check steps, setup suggestions and the requirements flow's plan and independent review steps get Read, Glob, Grep and Bash; fix runs and the flow's code and review loop also get Edit and Write; the checks before the start and the report get Read for docket-gits' skill files only; a post's text gets none.
- Only an allow list of environment variables reaches a run, so tokens in the server's environment don't (`AWS_*` and `GOOGLE_*` only when Claude itself uses Bedrock or Vertex). The values in **Env vars for AI runs** are added on top, so write local development values only there.
- Review, self-review, fix plan and check step runs can't use Claude's Edit and Write tools, but their Bash commands can still write in the worktree.

## Local ports and package registries

- Local ports (for a test database or other service you run as usual) and package registries per repository are turned on under **Settings → Agent settings → Claude settings**. **Give AI runs a browser for Playwright** turns local ports on too, since the tests reach the dev server through them.
- The sandbox tells hosts apart, not what is sent to them: a run can publish to an allowed registry with a token of its own (`npm publish`, `gem push`, `cargo publish`), and so send out anything it read. Runs of repositories without registries can't install dependencies, and use only what is already in their worktree.
- A host that fetches URLs for you is a way out to any host: the Go module proxy (`proxy.golang.org`) is not allowed by default for that reason, so add it only for repositories you trust.

## The setup step

A run can't read any credential file, so it can't install from a registry you sign in to. The setup step fills that gap: it is a step like the others in the three layers, with a fixed input (the worktree and its repository) and output (whether it worked, and the last lines it wrote), but docket-gits runs it itself, with its own step skill and no model: the repository's setup command, as you set it under **Settings → Agent settings → Claude settings** (for example `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`). docket-gits runs it in the worktree before each run, and the run starts with the dependencies in place. If it fails, the run stops with its output.

What it installs and how is up to the pull request (the lockfile, `.npmrc`, install code) and to files earlier runs left in the worktree, so the command runs in a sandbox of its own (`sandbox-exec` on macOS, `bubblewrap` on Linux):

- It can't read credentials (`~/.npmrc` included, and every file registry credentials are read from) or docket-gits' data, can't open apps or send Apple events (macOS), can't see or signal other processes, and writes only the worktree, the package cache and its own temp folder.
- It reaches the network only through docket-gits' setup proxy: the registries of the workspace's registry credentials, the npm registry (when no `.npmrc` they name sets another default registry) and GitHub's download hosts (`codeload.github.com`, `*.githubusercontent.com`). The other package registries and the hosts you allow for runs are reachable only for repositories whose runs may reach registries.
- docket-gits ends TLS with a certificate authority of its own (made in `data/`, trusted only by the setup command through `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `PIP_CERT` and the like), for every host. Only reads (GET and HEAD, without a body) go through, so the command can upload nothing anywhere.
- The command gets the env vars of runs (not the server's, and never the variables registry credentials are read from, even when you set them for runs), the npm settings of the `.npmrc` files the credentials name without their tokens, and a proxy address that works only while it runs.
- On Linux the sandbox has a network of its own with nothing in it but its loopback; docket-gits carries only the proxy's port into it (over a Unix socket, `jail-bridge.js`).
- Without that sandbox (no `bubblewrap`, user namespaces turned off, Windows) the setup command runs as you, without the sandbox, but still through the setup proxy, with the same npm settings and environment: the same registries are reachable and registry credentials are added the same way. Nothing holds the command to the proxy there, so it can ignore it and read your own tool config. Where the proxy can't start (it needs `openssl` on `PATH`), the command runs without it, as you, and registry credentials are not added.

### Setup skills of your own

A repository can pick a step skill of yours for its setup step (**Step skills per repository**) when it declares the step's layer, input and output (`docket-gits-layer: step`, `docket-gits-input: worktree`, `docket-gits-output: setup-result`). Whatever skill it is, what runs in the worktree is one shell command, run by docket-gits in the sandbox above, through the setup proxy:

- A skill that declares `docket-gits-command: <command>` under metadata: docket-gits runs that command, with no model.
- Any other: an AI run of the skill reads the worktree and answers with the command, then docket-gits runs it. That run can only read (no tool that runs a command, no `docket-act`) and reaches only its model, as other runs do. A model is reached with requests the setup proxy never lets through (it only reads registries), so the AI itself is never in the setup sandbox; only its command is.

The risk is the setup command's, and a little more for an AI skill. The command, or the install code it starts, can fetch anything from the listed private registries through the proxy, and could send out what it can read slowly through what it fetches; it never sees a token. An AI skill picks its command after reading files the pull request's author wrote, who could word them to steer it to another command; that command still runs only in this sandbox. Pick an AI setup skill only for repositories where you would accept any setup command a pull request suggests.

### Registry credentials

**Settings → Claude settings → Registry credentials** lists, per workspace, the registries setup commands sign in to (`https://host/path/`) and where each token is read from: an environment variable of the server, or a file (an `.npmrc`, a `pip.conf` / `pip.ini`, a Maven `settings.xml` with the `<server>` id, or a file holding only the token). Only the server reads them, each time a setup command starts, so a changed token is used from the next setup on.

- The proxy adds the header (`Authorization: Bearer <token>`, or `Basic` for a user and password) only to requests for that host under that path, and drops any `Authorization` header the command sends. A token is never in the sandbox, the command's environment or an AI run, and another workspace's proxy never has it; a new workspace, even one copied from another, starts with none.
- What the proxy sees: every request the setup command makes, in the clear (it ends TLS), its host, path and headers. It keeps nothing but a log line for each refused request (method and URL without the query).
- What it can't do: anything that signs in other than with a header on an HTTPS read. Not available to a setup command: `git+ssh` dependencies (SSH keys), client certificates (mutual TLS), registries that hand out short-lived tokens after a login request (for example a cloud registry whose token comes from its own CLI), encrypted Maven passwords (`settings-security.xml`), and credentials only a tool's own config holds (`~/.bundle/config`, `~/.gem/credentials`): name them here as an environment variable or file instead.

Downloads alone can still leak data slowly, since which packages are fetched can be seen in public download counts. A command that runs the pull request's code (install scripts, a `Gemfile`, a `yarnPath`, `pip install -e`) could use that to send out files your user can read. So give the setup command flags that run nothing from the pull request:

- `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`
- `npm ci --ignore-scripts`

Count any other command (yarn, bundler, pip, ...) as running the pull request's code, and use it only for repositories where everyone who can open a pull request or comment is trusted.

**Suggest a setup command** (on a review result that lists checks it could not run) has an AI run propose a setup command. That run reads the pull request's worktree, and what it is told the review could not check was written by a run that read the pull request, so the proposal can carry an instruction hidden in the pull request. docket-gits never runs a proposal on its own: it shows the current and the proposed command, and changes the setting only when you press **Apply** (twice). Read the whole command first, as if you wrote it: check that it runs none of the pull request's code and copies no credentials or private files. A proposal made against a setup command that has changed since is refused.

## The browser for Playwright

**Give AI runs a browser for Playwright** (off by default) starts Chromium outside Claude Code's sandbox, since it can't start inside. docket-gits puts the browser and its Playwright server in a sandbox of their own (`sandbox-exec` on macOS, `bubblewrap` on Linux) instead:

- They can't read what a run can't (credentials, docket-gits' data), write only their temp folder, can't open apps or send Apple events (macOS), and can't see or signal other processes.
- They reach only loopback. Page traffic goes through a proxy that lets through only hosts resolving to loopback, loopback addresses included. On Linux that proxy's port is the only way out of the sandbox's own network, and docket-gits reaches the Playwright server through a Unix socket.
- Chromium's own sandbox is off there; this outer sandbox is the fence.
- Without that sandbox (no `bubblewrap`, user namespaces turned off, Windows) the browser and its Playwright server run as you, without it ([Without an OS sandbox](#without-an-os-sandbox)); page traffic still goes through the proxy that reaches only loopback.

## OpenCode

A workspace can run its AI work with [OpenCode](https://opencode.ai): the user's own, as they set it up, with whatever provider it uses (a model server on this PC, or a cloud provider such as Anthropic, OpenAI or OpenRouter). docket-gits gives it the skills and the work folder, and the whole OpenCode process runs inside docket-gits' sandbox. docket-gits was checked with OpenCode 1.19.6 and 2.5.1; with another version the settings show a notice, and the fence below is the sandbox's, not OpenCode's, so it holds for any version. Where OpenCode runs its work through a background service (newer versions), a run always gets its own server (`--standalone`), so its tools run inside the sandbox and never in that service; an OpenCode with a service but no `--standalone` is refused.

What a run can read that a Claude run can't:

- **Your OpenCode config folder** (`~/.config/opencode`, or `XDG_CONFIG_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`): your config, agents, commands, plugins and skills, read-only. A key written into your config (an `apiKey` in a provider's options) is readable there too.
- **Your OpenCode credentials** (`auth.json` in `~/.local/share/opencode`): read-only, through a link in the run's own home, never copied. It holds the keys and sign-ins of **every** provider you logged in to with `opencode auth login`, not only the one the run uses, and the run's commands (the pull request's code included) can read them. They can send them only where the network below allows.
- **Your provider's key from the environment** (for example `ANTHROPIC_API_KEY`): only the variables the run's providers take, nothing else of the server's environment.

What it can't:

- The rest of your OpenCode data folder (your sessions and history), its cache and state, what a Claude run can't read (credentials of other tools, docket-gits' data, other workspaces' folders), and the run records. Nothing of your OpenCode can be written: the run writes only its own fresh home (with its own session database, removed afterwards), plus the worktree and what a commit needs in the clone for runs that change code or run tests. If OpenCode wants to renew a sign-in (an account login rather than a key), it can't write the renewed one back; sign in again with `opencode auth login` when it expires.
- docket-gits never writes a key to its data, logs or records. The run's record holds its events, its prompt and the model's name.

Where it connects:

- **Exactly the endpoints of the providers your model needs**, read from your config (if it names no model, those of every provider OpenCode could pick its default from: its free models at `opencode.ai` and the providers you signed in to or have a key for): a model server on this PC on its own port; any other host only through an allow-list proxy docket-gits starts for the run, which connects to those host:port pairs and refuses everything else before any name lookup (HTTPS passes through it as a tunnel; the proxy can't see inside). For a built-in provider these are its API hosts (for Anthropic `api.anthropic.com`, plus `console.anthropic.com` when you signed in with an account); a provider with a `baseURL` in your config gets that host. The small model of your config, if set, counts too. If docket-gits can't tell a provider's hosts (an unknown provider without `baseURL`, an address read from a file), it refuses to run instead of opening the network, and says why (in the sandbox: without it nothing is pinned to hosts, so it runs). You can then add the hosts it needs under **Hosts OpenCode runs may reach** (host or host:port): runs reach them through the same proxy, and such a provider runs.
- Commands in the run (including the pull request's code) can reach those same hosts through the proxy, with the keys above. So the provider's API is a way out: what the run reads can be sent there, as it is sent to the model anyway. For GitHub Copilot that includes `api.github.com`.
- What the settings give every AI run, as for Claude runs: the hosts under **Hosts AI runs may reach** for repositories turned on, through the same proxy (on port 443); local ports when **Let AI runs use local ports** is on (any loopback port on macOS; on Linux, whose sandbox has its own loopback, the ports listening on this PC's loopback when the run starts); and the browser for Playwright when it is on.
- The run's `docket-act`, its only way to the Git hosting. Your MCP servers are off in runs (least privilege, as Claude runs load no MCP servers of yours): each MCP server of your config is turned off for the run, in the shape your config uses. Your plugins run, as Claude runs load your Claude Code plugins: those in your config folder (`plugin`, `plugins`, `node_modules`), read-only, inside the sandbox, with its files and network. An npm plugin your config lists that is not installed yet needs a registry, which runs reach only for repositories turned on. The settings list your MCP servers and plugins. Update checks, model list and LSP downloads and sharing are off, and each run has a title, so OpenCode makes no second model call to name it.
- The settings show the hosts a run will reach (**Settings → This workspace → AI**).

A pull request's own OpenCode setup is not used. OpenCode reads a repository's `opencode.json`, `.opencode/` (agents, commands, tools, and plugins: JavaScript it runs) and its `.claude/skills` and `.agents/skills`. docket-gits turns these off with the switches each version knows (`OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_CONFIG_PROJECT_DISABLE`, `OPENCODE_DISABLE_CLAUDE_CODE`, `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS`, `OPENCODE_DISABLE_EXTERNAL_SKILLS`), but OpenCode 1.19.6 still imports the plugins in `.opencode/plugin(s)/` and those `opencode.json` names. So a run also can't read `.opencode`, `opencode.json` and `opencode.jsonc` from where it starts up to the top of the worktree, and none of their code starts. The cost: a run doesn't see those files when it reviews a change to them. Your own skills come from your OpenCode and Claude Code skill folders by their full path, read-only, with docket-gits' own (copied for the run as `docket-gits-<name>`).

Without that sandbox (Windows), OpenCode runs as you ([Without an OS sandbox](#without-an-os-sandbox)), with your OpenCode as it is, no proxy, and it also reads the repository's own OpenCode setup. What it hands back goes through the same checks as Claude's.

## Hermes Agent

A workspace can run its AI work with [Hermes Agent](https://github.com/NousResearch/hermes-agent) instead of Claude Code: the Hermes you already use, with your own config (its provider, model and plugins) and your provider's keys, whatever the provider (a model server on this PC, OpenRouter, Anthropic, ...). Hermes has no sandbox of its own that docket-gits can rely on, so the whole Hermes process runs inside docket-gits' (`sandbox-exec` on macOS, `bubblewrap` on Linux), the same one as the setup command.

Each run gets a fresh home and Hermes home (0700), removed afterwards: the run's sessions and state stay apart from yours, and the gateway Hermes starts for a run starts inside the sandbox and ends with it (where no sandbox ends it, docket-gits stops it when the run ends). The run's record (its events, one jsonl file per run, see [Claude Code, OpenCode or Hermes Agent](usage.md#claude-code-opencode-or-hermes-agent)) is written outside it by docket-gits, where the run can't read it.

What the run reads of your Hermes:

- **Your config** (`config.yaml` in your Hermes home): as a copy in the run's home, without its `mcp_servers` and `gateway` sections. So your MCP servers are off in runs (least privilege, as Claude and OpenCode runs load no MCP servers of yours; the run also asks Hermes for no MCP tools, for those a plugin brings), and the gateway a run's Hermes starts connects none of your messaging platforms: no bot of yours logs in from a run. Nothing of your own config changes.
- **Your credentials** (`auth.json`): read-only, through a link in the run's home, never copied. It holds every provider you signed in to with Hermes, not only the one the run uses, and the run's commands (the pull request's code included) can read it. They can send it only where the network below allows. Hermes writes `auth.json` by replacing it, so a sign-in it renews during a run lands in the run's home, not in yours.
- **Your plugins** (`plugins` in your Hermes home): read-only, through a link, and they run inside the sandbox, with its files and network.
- **Your provider's keys**: only the variables the run's providers take (for example `OPENROUTER_API_KEY`, or the `key_env` of a provider of your own), from your Hermes `.env` first, as Hermes reads them, then the environment. The run gets them in its environment; `.env` itself is not given to it, so the other secrets there (bot tokens, other services' keys) are not either.

What it can't:

- The rest of your Hermes home (`.env`, sessions, memories, state, logs, other skills) and other Hermes homes; what a Claude run can't read (credentials of other tools, docket-gits' data, other workspaces' folders); and the run records. The Hermes install in your Hermes home (`hermes-agent`, `bin`) stays readable: it is the code the run executes. `--ignore-rules` keeps the repository's `AGENTS.md` and your `SOUL.md` and memory out. Nothing of your Hermes can be written: the run writes only its own fresh home, plus the worktree and what a commit needs in the clone for runs that change code or run tests.
- docket-gits never writes a key to its data, logs or records. The run's record holds its events, its prompt and the model's name.

Where it connects:

- **Exactly the endpoints of the providers your config uses**: the model's (`model.provider`, `model.base_url`, a provider of yours under `providers:` or `custom_providers:`), and those of an auxiliary task or a fallback with a provider of its own. A model server on this PC on its own port; any other host only through an allow-list proxy docket-gits starts for the run, which connects to those host:port pairs and refuses everything else before any name lookup (HTTPS passes through it as a tunnel). For a built-in provider these are its API hosts (for OpenRouter `openrouter.ai`), or the address its `*_BASE_URL` variable gives; a provider with a `base_url` gets that host. If docket-gits can't tell where a run connects (`provider: auto` without a `base_url`, a provider it doesn't know), it refuses to run instead of opening the network, and says why (in the sandbox: without it nothing is pinned to hosts, so it runs). You can then add the hosts it needs under **Hosts Hermes runs may reach** (host or host:port): runs reach them through the same proxy, and such a provider runs. A fallback whose hosts can't be told is left out, not refused.
- Commands in the run (including the pull request's code) can reach those same hosts through the proxy, with the keys above. So the provider's API is a way out: what the run reads can be sent there, as it is sent to the model anyway.
- What the settings give every AI run, as for Claude runs: the hosts under **Hosts AI runs may reach** for repositories turned on, through the same proxy (on port 443); local ports when **Let AI runs use local ports** is on (on Linux, the ports listening on this PC's loopback when the run starts); and the browser for Playwright when it is on. No GitHub: it reads the pull request from git and `docket-act`.
- The settings show the model, the hosts a run will reach, your MCP servers (off) and your plugins (**Settings → This workspace → AI**).

A skill set for the repository is looked up in your Hermes skills folder (`skills` in your Hermes home), not in Claude's, and only that skill is copied into the run's Hermes home, with docket-gits' own skills, where none can be changed.

Without that sandbox (Windows), Hermes runs as you ([Without an OS sandbox](#without-an-os-sandbox)), with your config as above (still without MCP servers and messaging platforms) and no proxy. What it hands back goes through the same checks as Claude's: nothing is posted or pushed until you check it, and auto mode keeps its limits.

## The server and your data

- **AI runs cost money.** Costs are shown per pull request and in total.
- The server listens on `127.0.0.1` only, and rejects requests from other web pages. The API needs the signed-in session (see [Signing in](usage.md#signing-in)); a program running as your user can still read `data/`, so this is no defense against malware on your account. Don't run docket-gits on a PC you share with other people.
- `data/` (settings, state, logs, results waiting to be published) is readable only by you (0700, files 0600).
- Fix runs may edit files under `.claude/skills` of their worktree without asking only when **Let fix runs edit .claude/skills** is on in Claude settings (off by default), so an instruction hidden in a comment can't slip into a skill unnoticed; such edits are part of the commits you check before publishing.
- Importing `docket-settings.json` never changes what AI runs may reach (skill edits, local ports, hosts, env vars, folders they can't read, the browser) or local folders (working directories, plan folder). **Extra claude args** and **Read-only tools** were removed: saved values are ignored and dropped on the next save.

