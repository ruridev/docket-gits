# Security

docket-gits runs an AI agent on pull requests that anyone can write. The diagram is in the [README](../README.md#how-ai-runs-are-contained).

**Why.** Anyone who can open a pull request or write a comment can put instructions in it, and an AI agent that reads them may follow them (prompt injection). Running tests also runs the pull request's own code. With your `gh` login, either could merge, push, or send your tokens out. Telling the agent not to is not enough, so docket-gits limits what it can reach instead.

**How.** Only the server holds your `gh` login. Everything that handles a pull request's files runs in a sandbox with no credentials, and reaches the outside only through a proxy in the server that lets reads through and adds your token itself.

**What you get.**

- A hostile pull request or comment can't write to GitHub as you: nothing is posted or pushed until you check it on the board.
- Your tokens, SSH keys and other credentials never enter a run, so a run can't leak them.
- You can let the AI review, run tests and fix pull requests from people you don't fully trust. You read what it made before publishing, but you don't have to watch the run.

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-gits/security/advisories/new), not in a public issue.

## The rules

| Part | Rule |
| --- | --- |
| GitHub | `gh` in a run talks only to docket-gits, which lets reads through with your login and refuses anything that could write. Runs hold no token. |
| Publishing | Posts, pushes, replies, issues and pull requests are made by docket-gits itself, after you approve them on the board. It pushes exactly the commits you saw, never forced. |
| AI run | Claude Code's sandbox: no credentials, no docket-gits data, no internet, writes only its worktree and the package cache. Registries and local ports are off by default. |
| The pull request's `.claude/` | Not loaded. Its settings, hooks, skills and plugins can't widen the sandbox. |
| Comments | Read only by runs that commit and publish nothing (review, self-review, fix plan). A fix run gets only the plan you approved. |
| Setup command | Its own sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux). Network only through a proxy that passes reads and adds your registry token itself. |
| Browser for Playwright | Its own sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux), off by default. Reaches loopback only. Turning it on also lets runs use local ports. |

`npm run check:sandbox` checks all this with one short real run.

## What a run can still do

- Read what your `gh` login can read on GitHub, and files your user can read outside the denied paths (other repositories in your working directory, shell history, other tools' settings, the data of other apps on this PC). Add folders where you keep secrets under **Folders AI runs can't read**.
- Reach the local ports you allow. A local service without authentication would be reachable, and so would the API of any other app on this PC that listens on a local port, with whatever sign-in secret the run could read.
- Read the values you put in **Env vars for AI runs**: they reach runs and the setup command, and so the pull request's code.
- Leave files in the worktree. Files that are not in git stay for the next run, so a review run that read a hostile comment can leave something a later fix run uses.
- Send what it read to a package registry you turned on for the repository, by publishing with a token of its own.
- Put what it read into the text it hands back.

So configure only repositories you trust, turn registries on only where everyone who can open a pull request or comment is trusted, and read findings, replies, plans and diffs before you publish them.

## Claude settings and worktrees

- Runs start Claude with your user settings only (`--setting-sources user`), so a `.claude/settings.json`, hook, skill or plugin committed in the pull request can't run commands outside the sandbox or widen it.
- docket-gits keeps a clone of each repository under `~/.docket-gits/repos` (`~/.docket-gits/workspaces/<id>/repos` for workspaces other than the first) (borrowing the objects of your own clone under the working directory, if it finds one, so it is quick) and makes a worktree per pull request under `~/.docket-gits/worktrees`, on a branch `docket/pr-<number>`. Each run starts it at the pull request head. Untracked files such as installed dependencies stay, so they are installed once per pull request. The worktree is removed when the pull request leaves the board. Your own clones are never written to.

## The GitHub gatekeeper and publishing

- Each [workspace](usage.md#workspaces) has a gatekeeper of its own, and a run's `gh` is pointed only at its workspace's. The gatekeeper, and docket-gits' own `gh` and `git` calls for that workspace, use only that workspace's GitHub login; when it can't be had they fail instead of using another. Runs can't read the other workspaces' clones, worktrees and caches.
- `gh` in a run sends every request to docket-gits, which lets through `GET` and `HEAD` to `api.github.com` and GraphQL queries by `POST`, adding the workspace's GitHub login. It refuses every other method, GraphQL by `GET`, and any GraphQL text that contains the word `mutation` or `subscription`. Runs hold no token, and need none set up.
- docket-gits reads the run's commits from its clone, checks that they build on the pull request head, shows them, and pushes exactly those commits from that clone without force. Agent runs never run git hooks (`core.hooksPath` is `/dev/null`).
- The agent's commits are code you push to your repository: read the diff. Changes to CI or repository settings and executable files are flagged and need an extra confirmation, because they run with the repository's secrets once pushed. Which paths count is a list per workspace (CI and repository settings by default); executable files always count. Protect your default branches.
- A fix run starts a new session that gets only the plan you approved (or, with **Follow PR comments**, your own last comment, which docket-gits fetches by your login) and the code. The plan was written by an AI that read the comments, so read it before you approve it. A post is written by a run with no tools that sees only the findings and your decisions.

## Auto mode

Auto mode takes away the human check before posting and pushing, for the repositories you turn it on for. Runs keep the same sandbox and gatekeeper, and docket-gits still does the posting, but nobody reads the findings, plans or diffs first. So:

- It skips pull requests and comments by anyone outside the repository (`authorAssociation` other than `OWNER`, `MEMBER` or `COLLABORATOR`, bots included), and changes to the flagged paths or executable files (you can let it publish the flagged paths; executable files and outside authors always stop it). A collaborator's account that is taken over can still steer it.
- What the AI hands back is pushed and posted with your `gh` login, approvals included. Turn it on only for repositories where you accept that, and protect your default branches.
- It runs only while the board is open, so it never works without you knowing.

## Claude Code's sandbox

- Bash commands run in [Claude Code's sandbox](https://docs.anthropic.com/en/docs/claude-code/sandboxing). A run can't read credential stores (`~/.ssh`, `~/.config/gh`, the macOS keychain, `~/.aws`, `~/.netrc`, `~/.npmrc`, `~/.gitconfig` (runs get a copy with only your name and email), ...) or docket-gits' `data/`, nor the folders listed under **Folders AI runs can't read** (settings of the workspace; the setup command, Hermes and the browser for Playwright can't read them either).
- It can write only to its worktree, to what a commit needs in docket-gits' clone, and to the package cache. It can't change that clone's git config or hooks, or any branch outside `docket/`.
- Runs refuse to start if the sandbox is unavailable.
- Claude's own tools follow the same rules: reading those paths and editing your working directory are denied, web fetch and search are off, and your MCP servers are not loaded.
- Only an allow list of environment variables reaches a run, so tokens in the server's environment don't (`AWS_*` and `GOOGLE_*` only when Claude itself uses Bedrock or Vertex). The values in **Env vars for AI runs** are added on top, so write local development values only there.
- Review, self-review, fix plan and check step runs can't use Claude's Edit and Write tools, but their Bash commands can still write in the worktree.

## Local ports and package registries

- Local ports (for a test database or other service you run as usual) and package registries per repository are turned on under **Settings → Agent settings → Claude settings**. **Give AI runs a browser for Playwright** turns local ports on too, since the tests reach the dev server through them.
- The sandbox tells hosts apart, not what is sent to them: a run can publish to an allowed registry with a token of its own (`npm publish`, `gem push`, `cargo publish`), and so send out anything it read. Runs of repositories without registries can't install dependencies, and use only what is already in their worktree.
- A host that fetches URLs for you is a way out to any host: the Go module proxy (`proxy.golang.org`) is not allowed by default for that reason, so add it only for repositories you trust.

## The setup command

A run can't read any credential file, so it can't install from a registry you sign in to. A setup command fills that gap for npm registries only: docket-gits adds the tokens from your `~/.npmrc` (or the npmrc set for the workspace, whose tokens no other workspace gets) for it. Give the repository a setup command under **Settings → Agent settings → Claude settings** (for example `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`): docket-gits runs it in the worktree before each run, and the run starts with the dependencies in place. If it fails, the run stops with its output.

What it installs and how is up to the pull request (the lockfile, `.npmrc`, install code) and to files earlier runs left in the worktree, so the command runs in a sandbox of its own (`sandbox-exec` on macOS, `bubblewrap` on Linux):

- It can't read credentials (`~/.npmrc` included) or docket-gits' data, can't open apps or send Apple events (macOS), can't see or signal other processes, and writes only the worktree, the package cache and its own temp folder.
- It reaches the network only through docket-gits: the registries in your `~/.npmrc` (or the npm registry when it names none) and GitHub's download hosts (`codeload.github.com`, `*.githubusercontent.com`). The other package registries and the hosts you allow for runs are reachable only for repositories whose runs may reach registries.
- docket-gits ends TLS with a certificate authority of its own (made in `data/`, trusted only by the setup command through `NODE_EXTRA_CA_CERTS`), for every host. Only reads (GET and HEAD, without a body) go through, with your token added for the registry it belongs to, so the command never holds the token and can upload nothing anywhere.
- The command gets your `~/.npmrc` without its tokens, the env vars of runs (not the server's), and a proxy address that works only while it runs. Credentials other than `~/.npmrc` tokens (SSH keys for `git+ssh` dependencies, `~/.bundle/config`, ...) are not available to it.
- On Linux the sandbox has a network of its own with nothing in it but its loopback; docket-gits carries only the proxy's port into it (over a Unix socket, `jail-bridge.js`).
- Without that sandbox (no `bubblewrap`, user namespaces turned off, Windows outside Docker) the setup command is not run, and the run goes on without it.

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
- Without that sandbox (no `bubblewrap`, user namespaces turned off, Windows outside Docker) there is no browser, and runs are told so.

## Hermes Agent

A workspace can run its AI work with [Hermes Agent](https://github.com/NousResearch/hermes-agent) instead of Claude Code, and that is the only way docket-gits uses a local model. Hermes has no sandbox of its own that docket-gits can rely on, so the whole Hermes process runs inside docket-gits' (`sandbox-exec` on macOS, `bubblewrap` on Linux), the same one as the setup command:

- Each run gets a fresh home and Hermes home (0700, no `.env`, so no keys; Hermes' gateway starts inside the sandbox and ends with it), removed afterwards. The run's record (its events, one jsonl file per run, see [Claude Code or Hermes Agent](usage.md#claude-code-or-hermes-agent)) is written outside it by docket-gits, where the run can't read it. `--ignore-user-config` and `--ignore-rules` keep your Hermes settings, rules, memory and other skills out.
- It can't read what a Claude run can't (credentials, docket-gits' data, other workspaces' folders) nor your own Hermes folder (`~/.hermes`, `HERMES_HOME`, `%LOCALAPPDATA%\hermes`, or the **Hermes home** set for the workspace). It writes only its home, plus the worktree and what a commit needs in the clone for runs that change code or run tests.
- Its network is the model server's port on this PC, and nothing else: no GitHub (it reads the pull request from git), no registries, no other local ports. The model server address must be on this PC.
- A skill set for the repository is looked up in your Hermes skills folder (`skills` in your Hermes home), not in Claude's, and only that skill is copied into the run's Hermes home, where it can't be changed. Nothing else in your Hermes home is read: not its `.env`, `auth.json`, settings or memory.
- Without that sandbox (Windows outside Docker), Hermes is not run at all.
- What it hands back goes through the same checks as Claude's: nothing is posted or pushed until you check it, and auto mode keeps its limits.

## The server and your data

- **AI runs cost money.** Costs are shown per pull request and in total.
- The server listens on `127.0.0.1` only, and rejects requests from other web pages. The API needs the signed-in session (see [Signing in](usage.md#signing-in)); a program running as your user can still read `data/`, so this is no defense against malware on your account. Don't run docket-gits on a PC you share with other people.
- `data/` (settings, state, logs, results waiting to be published) is readable only by you (0700, files 0600).
- Fix runs may edit files under `.claude/skills` of their worktree without asking only when **Let fix runs edit .claude/skills** is on in Claude settings (off by default), so an instruction hidden in a comment can't slip into a skill unnoticed; such edits are part of the commits you check before publishing.
- Importing `docket-settings.json` never changes what AI runs may reach (skill edits, local ports, hosts, env vars, folders they can't read, the browser) or local folders (working directories, plan folder). **Extra claude args** and **Read-only tools** were removed: saved values are ignored and dropped on the next save.

