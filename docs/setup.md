# Setup

## Requirements

- Node.js 22 or later
- macOS or Linux; on Windows, Docker (see [Windows](#windows)). On Linux the repository setup command and the browser for Playwright need `bubblewrap` (for example `sudo apt install bubblewrap`); without it they are off. Where unprivileged user namespaces are turned off (some systems do this with AppArmor, as Ubuntu 24.04 can), bubblewrap can't start and they stay off; Claude Code's sandbox needs them too
- [GitHub CLI](https://cli.github.com/), logged in with `gh auth login` (not needed for a workspace whose repositories are on git only)
- Your AI agent, one of:
  - **OpenCode, the one you already use.** docket-gits runs your `opencode` (on `PATH`, the path you give in the settings, or else the CLI OpenCode Desktop bundles: `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` on Windows, and by the same layout `OpenCode.app/Contents/Resources/opencode-cli` on macOS and `/opt/OpenCode/resources/opencode-cli` on Linux, not checked there) with your own setup: the config in `~/.config/opencode` (its `model`, providers and skills), the keys of `opencode auth login` (`~/.local/share/opencode/auth.json`) or of your provider's environment variable. Any provider works whose hosts docket-gits can tell: a model server on this PC, a built-in provider such as Anthropic, OpenAI or OpenRouter, or one with a `baseURL` in your config. If your config names no `model`, OpenCode picks its own default (its free models, or a provider you signed in to); the settings say so, and runs may reach any provider it could pick. Your MCP servers and plugins are off in docket-gits' runs (not in your own OpenCode). Also install `ripgrep` (`rg` on `PATH`; without it OpenCode tries to download it, which the sandbox blocks). It runs only inside the OS sandbox (macOS, or `bubblewrap` on Linux). Which versions work: docket-gits reads what your `opencode run --help` offers (once per version) and adapts, so no version needs a change in docket-gits. It needs `opencode run --format json`, and, where OpenCode runs through a background service (`--server`), `opencode run --standalone`, so the run has its own process inside the sandbox; without them it refuses and says to update. It uses `--command`, `--title`, `--file` and `--auto` when they are there (without `--command` the skill's text goes in the message; without `--title` OpenCode may make a second model call per run). Checked with 1.19.6 and 2.5.1; another version gets a notice in the settings, not a refusal
  - **Claude Code** (`claude`), logged in. Its runs use its [sandbox](https://docs.anthropic.com/en/docs/claude-code/sandboxing), which is built in on macOS and needs `bubblewrap` and `socat` on Linux; runs refuse to start without it. It is also what reads a requirement from an MCP source
  - **Hermes Agent** (`hermes` on `PATH`) and a model server on this PC. It needs the OS sandbox (macOS, or `bubblewrap` on Linux)
- `git`. AI runs work in a git worktree of the pull request; tests that need a database or other service use the one you already run on `localhost` (turn on **Let AI runs use local ports** in Claude settings for that). Tests that start containers themselves (for example `docker compose run`) can't run inside the sandbox: start the services first

## Windows

AI runs, setup commands, the browser for Playwright, OpenCode and Hermes run only inside an OS sandbox, and Windows has none that docket-gits or Claude Code can use, so on Windows itself they don't run. On Windows, run docket-gits in Docker, in a Linux container, where the sandbox (bubblewrap) works. macOS and Linux don't need Docker: run docket-gits directly there (on a Linux where bubblewrap can't start, the image works too).

Without Docker, a workspace on Windows can still be switched to **easy mode** (**Settings → This workspace → Run mode**): every step then runs on Windows without the sandbox, as you, at your own risk. Use it only for your own requirements and repositories; what it opens is in [Run mode](usage.md#run-mode) and [SECURITY.md](SECURITY.md#run-modes-safe-and-easy). In the default safe mode those steps don't run, and their cards link here.

You need a Docker engine with Compose v2 (`docker compose version` prints v2 or later; for example [Docker Desktop](https://www.docker.com/products/docker-desktop/), [Rancher Desktop](https://rancherdesktop.io/) with its `moby` engine, or Docker Engine in WSL), Claude Code on Windows (only to make a sign-in token), and a clone of this repository. In PowerShell, in the clone:

1. Pick the image. There is one per AI agent, built from the same `Dockerfile`, so you download and build only what you use:

   | `DOCKET_GITS_AGENT` | What it has |
   | --- | --- |
   | `base` (default) | Node.js, git, gh, bubblewrap, ripgrep, Claude Code |
   | `opencode` | `base` and OpenCode (the latest when built; `OPENCODE_VERSION` in `.env` picks one, for example the one you use on Windows) |
   | `hermes` | `base` and Hermes Agent (a fixed release, with its own Python) |

   To use another agent later, change `DOCKET_GITS_AGENT` and start again with `--build`.

   The versions the images install are build arguments, set in `.env` (or with `docker build --build-arg NAME=value` without compose); rebuild with `--build` after changing one:

   | Build argument | Default | |
   | --- | --- | --- |
   | `OPENCODE_VERSION` | `latest` | The `opencode-ai` version of the `opencode` image. docket-gits reads what that version's `opencode run` offers (see [Requirements](#requirements)) |
   | `CLAUDE_CODE_VERSION` | `latest` | The Claude Code version of every image |
   | `HERMES_REF` | the release in the `Dockerfile` | A release tag of [Hermes Agent](https://github.com/NousResearch/hermes-agent) for the `hermes` image |

2. Make a `.env` file next to `compose.yaml` (git ignores it). It holds your sign-ins, so keep it to yourself:

   ```
   DOCKET_GITS_AGENT=base
   CLAUDE_CODE_OAUTH_TOKEN=<what `claude setup-token` prints>
   GH_TOKEN=<what `gh auth token` prints>
   ```

   With the `hermes` image, also name your Hermes home: Hermes keeps it in `%LOCALAPPDATA%\hermes` on Windows (unless you set `HERMES_HOME`), and `.env` can't expand `%LOCALAPPDATA%`, so write the path out. In PowerShell:

   ```powershell
   "DOCKET_GITS_HERMES_HOME=$env:LOCALAPPDATA\hermes" | Add-Content .env
   ```

   Without it, `compose.yaml` uses `~/.hermes`, Hermes' own home on macOS and Linux.

   The container can't read Claude Code's or gh's sign-in on Windows, so it gets them as these two variables; they are never written into the image. `claude setup-token` makes a token for this use (valid for a year). With the `opencode` image you need no Claude token: the container uses your OpenCode's config and sign-ins from Windows, read-only (below). If your provider's key is in an environment variable rather than in `opencode auth login`, add that variable to `.env` and to `environment:` in `compose.yaml`.

3. Make the folders of your PC the container writes, before it starts the first time. A folder Docker makes for a mount itself can belong to root in the container (Rancher Desktop does this), and then the server can't write it:

   ```powershell
   New-Item -ItemType Directory -Force work, "$env:USERPROFILE\.claude\projects", "$env:USERPROFILE\.local\share\opencode\runs\docket-gits"
   ```

   With the `hermes` image, also `runs\docket-gits` in your Hermes home. If one was made as root anyway, the server says which when it starts (`docker compose logs`), with the command that fixes it once: `docker compose exec -u root docket-gits chown node:node <folders>`.

4. Start it:

   ```powershell
   docker compose up -d --build
   ```

   The first build takes several minutes. `docker compose logs` prints the address and the link to create your account. To check that runs are sandboxed in the container (one short Claude run, at a small cost):

   ```powershell
   docker compose exec docket-gits npm run check:sandbox
   ```

5. Open http://127.0.0.1:4649, create your account, and in **Settings**:
   - **GitHub login**: put `GH_TOKEN` in **Token environment variable**.
   - **Working directory**: `/work`. It is the folder `work` next to `compose.yaml` (set `DOCKET_GITS_WORKDIR` in `.env` to use another folder of yours).
   - A model server on this PC (llama-server, Ollama, LM Studio, ...) for OpenCode or Hermes: add its port to `.env` as `DOCKET_RELAY=8080` (several: `8080,11434`) and start again. Inside the container the server is then at `http://127.0.0.1:8080`, the same address your OpenCode config uses on Windows. For Hermes, put that address in the settings.
     The container reaches it at `host.docker.internal`. Docker Desktop and Rancher Desktop give the container that name for your PC; other engines (Docker Engine in WSL or on Linux, for example) may not. Check with `docker run --rm alpine getent hosts host.docker.internal`: if it prints nothing, uncomment `extra_hosts` in `compose.yaml`. An engine that uses another name for your PC can set it as `DOCKET_RELAY_HOST`.
   - OpenCode: **Settings → This workspace → AI** shows the `opencode` of the image, its version, the model your config names and the hosts runs may reach. A cloud provider needs no relay: runs reach its hosts through docket-gits' allow-list proxy.

Already ran docket-gits on Windows itself? The container starts empty: its data is in a Docker volume, not in the clone's `data/`. To bring a workspace over, open it on Windows and press **Export to file** in **Settings**, then make a workspace in the container and press **Import from file** there. The repositories, boards, skills and the other shared settings come across. What belongs to the PC does not, so set it again in the container: the working directory (`/work`), the GitHub login, the AI, the run mode and the requirements flow's settings. Requirements, review results and logs stay in Windows' `data/`.

What the container sees of your PC:

| On Windows | In the container | |
| --- | --- | --- |
| `%USERPROFILE%\.claude\projects` | `~/.claude/projects` | Claude Code's records of runs, next to your other sessions |
| `%USERPROFILE%\.claude\skills`, `plugins` | `~/.claude/skills`, `plugins` | read-only. Your sign-in and `settings.json` are not mounted |
| `%USERPROFILE%\.config\opencode` | `~/.config/opencode` | read-only. Your OpenCode config, skills, agents and commands. `DOCKET_GITS_OPENCODE_CONFIG` picks another folder |
| `%USERPROFILE%\.local\share\opencode` | `~/.local/share/opencode` | read-only. Its `auth.json` (your OpenCode sign-ins) is what runs use; your sessions in it are hidden from runs. `DOCKET_GITS_OPENCODE_DATA` picks another folder |
| `%USERPROFILE%\.local\share\opencode\runs\docket-gits` | the same under `~` | OpenCode's records of runs (writable) |
| `skills` in your Hermes home (`DOCKET_GITS_HERMES_HOME`, else `~/.hermes`) | `~/.hermes/skills` | read-only. Nothing else of your Hermes home (no `.env`, no keys) |
| `runs/docket-gits` in your Hermes home | `~/.hermes/runs/docket-gits` | Hermes' records of runs |
| `work` next to `compose.yaml` | `/work` | the working directory |
| the volume `docket-gits` | `/var/lib/docket-gits` | settings, state, logs, clones and worktrees |

Folders that don't exist yet are made empty when the container starts (the writable ones as in step 3). Your skills folders are mounted read-only, so **Copy to customise** fails in Docker: make the copy on Windows, in `%USERPROFILE%\.claude\skills` (or `skills` in your Hermes home for Hermes), and the container sees it. OpenCode in the container is a Linux build of its own, so a plugin of your config that it would install from npm can't be installed there (runs have no registry); a plugin file in your config folder is used as it is. Plugins you installed on Windows are listed, but runs take docket-gits' own skills from the image. The browser for Playwright is not in the images yet.

The port is published on your PC's `127.0.0.1` only (`DOCKET_GITS_PORT` changes it). What the container is allowed beyond Docker's defaults, and why, is in [SECURITY.md](SECURITY.md#docker). To stop it: `docker compose down` (your data stays in the volume; `docker compose down -v` deletes it).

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
   - **This workspace**: its name; **Run mode** (shown only where there is no OS sandbox, see [Windows](#windows)); **Git hosting** (GitHub, or git only) and the GitHub login; **AI**: OpenCode, Claude Code or Hermes Agent. For OpenCode it shows the `opencode` found, its version (a notice if docket-gits wasn't checked with it), the model your OpenCode config names and the hosts runs may reach, and nothing to fill in: only a path if `opencode` is not on `PATH`. Also who AI runs commit as.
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
| `DOCKET_HOST` | `127.0.0.1` | Address to listen on. The Docker image sets `0.0.0.0` inside the container, and `compose.yaml` publishes the port on the host's `127.0.0.1` only. Don't change it elsewhere |
| `DOCKET_RELAY` | | Docker only: ports of model servers on the host, comma-separated, reached at the container's `127.0.0.1` |
| `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR` | | Where your OpenCode keeps its config and sign-ins, as OpenCode reads them; docket-gits looks in the same places |
| `DOCKET_RELAY_HOST` | `host.docker.internal` | Docker only: where `DOCKET_RELAY` connects to |

## Troubleshooting

If you start the server without a login shell (from launchd, for example), `gh` and `claude` may not be on `PATH` (`spawn claude ENOENT`). Add the directories that `which gh claude` prints to `PATH`.
