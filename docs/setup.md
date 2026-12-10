# Setup

## Requirements

- Node.js 22 or later
- macOS, Linux or Windows. Windows has no OS sandbox, so runs there go without one (see [Windows](#windows)). On Linux the sandbox is `bubblewrap` (for example `sudo apt install bubblewrap`), with `socat` for Claude Code's; without them runs go without a sandbox, as on Windows. Where unprivileged user namespaces are turned off (some systems do this with AppArmor, as Ubuntu 24.04 can), bubblewrap can't start, and runs go without it too
- [GitHub CLI](https://cli.github.com/), logged in with `gh auth login` (not needed for a workspace whose repositories are on git only)
- Your AI agent, one of:
  - **OpenCode, the one you already use.** docket-gits runs your `opencode` (on `PATH`, the path you give in the settings, or else the CLI OpenCode Desktop bundles: `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` on Windows, and by the same layout `OpenCode.app/Contents/Resources/opencode-cli` on macOS and `/opt/OpenCode/resources/opencode-cli` on Linux, not checked there) with your own setup: the config in `~/.config/opencode` (its `model`, providers and skills), the keys of `opencode auth login` (`~/.local/share/opencode/auth.json`) or of your provider's environment variable. Any provider works whose hosts docket-gits can tell: a model server on this PC, a built-in provider such as Anthropic, OpenAI or OpenRouter, or one with a `baseURL` in your config (where there is no OS sandbox, any provider: nothing is pinned to hosts there). If your config names no `model`, OpenCode picks its own default (its free models, or a provider you signed in to); the settings say so, and runs may reach any provider it could pick. Your MCP servers are off in docket-gits' runs (not in your own OpenCode); your plugins run, inside the sandbox. A provider whose hosts docket-gits can't tell runs in the sandbox once you list its hosts in the settings (**Hosts OpenCode runs may reach**). Also install `ripgrep` (`rg` on `PATH`; without it OpenCode tries to download it, which the sandbox blocks). It runs inside the OS sandbox where there is one (macOS, or `bubblewrap` on Linux), and without it elsewhere (see [Windows](#windows)). Which versions work: docket-gits reads what your `opencode run --help` offers (once per version) and adapts, so no version needs a change in docket-gits. It needs `opencode run --format json`, and, where OpenCode runs through a background service (`--server`), `opencode run --standalone`, so the run has its own process inside the sandbox (only where there is one); without them it refuses and says to update. It uses `--command`, `--title`, `--file` and `--auto` when they are there (without `--command` the skill's text goes in the message; without `--title` OpenCode may make a second model call per run). Checked with 1.19.6 and 2.5.1; another version gets a notice in the settings, not a refusal
  - **Claude Code** (`claude`), logged in. Its runs use its [sandbox](https://docs.anthropic.com/en/docs/claude-code/sandboxing), which is built in on macOS and needs `bubblewrap` and `socat` on Linux; without them Claude runs go without it, as on Windows, and the header shows **No sandbox**. It is also what reads a requirement from an MCP source
  - **Hermes Agent, the one you already use** (`hermes` on `PATH`, or the path you give in the settings), with your own setup: the `config.yaml` in your Hermes home (its `model`, provider and plugins) and the keys in its `.env` or your environment (only those of the run's provider are given to a run). Any provider works whose hosts docket-gits can tell: a model server on this PC, a built-in provider such as OpenRouter or Anthropic, or one with a `base_url` in your config (where there is no OS sandbox, any provider). Your MCP servers and messaging platforms are off in docket-gits' runs (not in your own Hermes); your plugins run, inside the sandbox. A provider whose hosts docket-gits can't tell (`provider: auto` without a `base_url`) runs in the sandbox once you list its hosts in the settings (**Hosts Hermes runs may reach**). It runs inside the OS sandbox where there is one (macOS, or `bubblewrap` on Linux), and without it elsewhere (see [Windows](#windows))
- `git`. AI runs work in a git worktree of the pull request; tests that need a database or other service use the one you already run on `localhost` (turn on **Let AI runs use local ports** in Claude settings for that). Tests that start containers themselves (for example `docker compose run`) can't run inside the sandbox: start the services first

## Windows

Windows has no OS sandbox that docket-gits or Claude Code can use, so docket-gits runs every step there without one: AI runs, setup commands, the browser for Playwright, OpenCode and Hermes run as you. Use it that way only for your own requirements and repositories; what it opens is in [SECURITY.md](SECURITY.md#without-an-os-sandbox). The header then shows **No sandbox**.

## First run

1. Clone the repository and start the server:

   ```bash
   git clone https://github.com/ruridev/docket-gits.git
   cd docket-gits
   npm start
   ```

   There are no dependencies, so there is no `npm install`.

2. Open http://127.0.0.1:4649 and create your account (see [Signing in](usage.md#signing-in)).
3. Read the notice about the risks and agree to it. Nothing that starts `claude` works until you do.
4. Open **Settings** from the account menu at the top right. What a new workspace needs:
   - **This workspace**: its name; where there is no OS sandbox, what that opens (see [Windows](#windows)); **Git hosting** (GitHub, or git only) and the GitHub login; **AI**: OpenCode, Claude Code or Hermes Agent. For OpenCode it shows the `opencode` found, its version (a notice if docket-gits wasn't checked with it), the model your OpenCode config names and the hosts runs may reach, and nothing to fill in: only a path if `opencode` is not on `PATH`. For Hermes the same: the `hermes` found, the model and provider of your Hermes config and the hosts runs may reach. Also who AI runs commit as.
   - **Agent settings → Work targets**: the working directory and the repositories to watch (`owner/name`, one per line). Runs refuse to start until a working directory is set, and never run in your home directory or `/`.
   - **Agent settings → Skills**: the skill of each step of a run (review, self-review, fix, post, the steps of the requirements flow). docket-gits' own skills are the default; pick a skill of yours for a step, for the workspace or per repository. The lists show your OpenCode and Claude Code skills (Hermes' for Hermes) that declare a step's layer, input and output.
   - **Agent settings → Claude settings**: each repository's setup and test commands (the requirements flow merges nothing without a test command) and, for git only, its remote; whether AI runs may use local ports (for test databases) and which repositories' runs may reach package registries (none by default; see [Security](SECURITY.md#local-ports-and-package-registries)). They apply to every AI, not only Claude.
   - **Agent settings → Requirements flow → Merge and commits**: per repository, the branch to merge into and the merge method (merge commit, squash or rebase).
5. Press **Refresh** in the left sidebar. Review requests show up under **Requested**.

## Environment variables

| Environment variable | Default | |
| --- | --- | --- |
| `PORT` | `4649` | Port to listen on |
| `DOCKET_DATA` | `./data` | Where settings, state and logs are stored (created with mode 0700), one folder per workspace under `workspaces/` |
| `DOCKET_HOME` | `~/.docket-gits` | docket-gits' clones of your repositories, the worktree of each pull request, and the package cache of AI runs (other workspaces than the first under `workspaces/`) |
| `DOCKET_HOST` | `127.0.0.1` | Address to listen on. Don't change it: another address opens docket-gits to other machines |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR` | | Where your OpenCode keeps its config and sign-ins, as OpenCode reads them; docket-gits looks in the same places |

## Troubleshooting

If you start the server without a login shell (from launchd, for example), `gh` and `claude` may not be on `PATH` (`spawn claude ENOENT`). Add the directories that `which gh claude` prints to `PATH`.
