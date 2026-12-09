# Setup

## Requirements

- Node.js 22 or later
- macOS or Linux; on Windows, Docker (see [Windows](#windows)). On Linux the repository setup command and the browser for Playwright need `bubblewrap` (for example `sudo apt install bubblewrap`); without it they are off. Where unprivileged user namespaces are turned off (some systems do this with AppArmor, as Ubuntu 24.04 can), bubblewrap can't start and they stay off; Claude Code's sandbox needs them too
- [GitHub CLI](https://cli.github.com/), logged in with `gh auth login`
- `claude` (Claude Code), logged in. AI runs use its [sandbox](https://docs.anthropic.com/en/docs/claude-code/sandboxing), which is built in on macOS and needs `bubblewrap` and `socat` on Linux; runs refuse to start without it
- Optional: [Hermes Agent](https://github.com/NousResearch/hermes-agent) (`hermes` on `PATH`) and a model server on this PC, for workspaces that use a local model. It needs the OS sandbox (macOS, or `bubblewrap` on Linux)
- Optional, for the same: [OpenCode](https://opencode.ai) 1.19.6 (`npm install -g opencode-ai@1.19.6`, `opencode` on `PATH`) and `ripgrep` (`rg` on `PATH`; without it OpenCode tries to download it, which the sandbox blocks). It needs the OS sandbox too. Use that version: how docket-gits keeps a repository's own OpenCode plugins out was checked with it ([SECURITY.md](SECURITY.md#opencode))
- `git`. AI runs work in a git worktree of the pull request; tests that need a database or other service use the one you already run on `localhost` (turn on **Let AI runs use local ports** in Claude settings for that). Tests that start containers themselves (for example `docker compose run`) can't run inside the sandbox: start the services first

## Windows

AI runs, setup commands, the browser for Playwright, OpenCode and Hermes run only inside an OS sandbox, and Windows has none that docket-gits or Claude Code can use, so on Windows itself they don't run. On Windows, run docket-gits in Docker, in a Linux container, where the sandbox (bubblewrap) works. macOS and Linux don't need Docker: run docket-gits directly there (on a Linux where bubblewrap can't start, the image works too).

Without Docker, a workspace on Windows can still be switched to **easy mode** (**Settings → This workspace → Run mode**): every step then runs on Windows without the sandbox, as you, at your own risk. Use it only for your own requirements and repositories; what it opens is in [Run mode](usage.md#run-mode) and [SECURITY.md](SECURITY.md#run-modes-safe-and-easy). In the default safe mode those steps don't run, and their cards link here.

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) or [Rancher Desktop](https://rancherdesktop.io/) (with the `moby` engine), Claude Code on Windows (only to make a sign-in token), and a clone of this repository. In PowerShell, in the clone:

1. Pick the image. There is one per AI agent, built from the same `Dockerfile`, so you download and build only what you use:

   | `DOCKET_GITS_AGENT` | What it has |
   | --- | --- |
   | `base` (default) | Node.js, git, gh, bubblewrap, ripgrep, Claude Code |
   | `opencode` | `base` and OpenCode (a fixed version) |
   | `hermes` | `base` and Hermes Agent (a fixed release, with its own Python) |

   To use another agent later, change `DOCKET_GITS_AGENT` and start again with `--build`.

2. Make a `.env` file next to `compose.yaml` (git ignores it). It holds your sign-ins, so keep it to yourself:

   ```
   DOCKET_GITS_AGENT=base
   CLAUDE_CODE_OAUTH_TOKEN=<what `claude setup-token` prints>
   GH_TOKEN=<what `gh auth token` prints>
   ```

   The container can't read Claude Code's or gh's sign-in on Windows, so it gets them as these two variables; they are never written into the image. `claude setup-token` makes a token for this use (valid for a year).

3. Start it:

   ```powershell
   docker compose up -d --build
   ```

   The first build takes several minutes. `docker compose logs` prints the address and the link to create your account. To check that runs are sandboxed in the container (one short Claude run, at a small cost):

   ```powershell
   docker compose exec docket-gits npm run check:sandbox
   ```

4. Open http://127.0.0.1:4649, create your account, and in **Settings**:
   - **GitHub login**: put `GH_TOKEN` in **Token environment variable**.
   - **Working directory**: `/work`. It is the folder `work` next to `compose.yaml` (set `DOCKET_GITS_WORKDIR` in `.env` to use another folder of yours).
   - A local model (OpenCode or Hermes, with a model server on this PC: llama-server, Ollama, LM Studio, ...): add its port to `.env` as `DOCKET_RELAY=8080` (several: `8080,11434`) and start again. Inside the container the server is then at `http://127.0.0.1:8080`, which is the address to put in the settings.

What the container sees of your PC:

| On Windows | In the container | |
| --- | --- | --- |
| `%USERPROFILE%\.claude\projects` | `~/.claude/projects` | Claude Code's records of runs, next to your other sessions |
| `%USERPROFILE%\.claude\skills`, `plugins` | `~/.claude/skills`, `plugins` | read-only. Your sign-in and `settings.json` are not mounted |
| `%USERPROFILE%\.local\share\opencode\runs\docket-gits` | the same under `~` | OpenCode's records of runs |
| `%LOCALAPPDATA%\hermes\skills` | `~/.hermes/skills` | read-only. Nothing else of your Hermes home (no `.env`, no keys). `DOCKET_GITS_HERMES_HOME` picks another Hermes home |
| `%LOCALAPPDATA%\hermes\runs\docket-gits` | `~/.hermes/runs/docket-gits` | Hermes' records of runs |
| `work` next to `compose.yaml` | `/work` | the working directory |
| the volume `docket-gits` | `/var/lib/docket-gits` | settings, state, logs, clones and worktrees |

Folders that don't exist yet are made empty when the container starts. Your skills folders are mounted read-only, so **Copy to customise** fails in Docker: make the copy on Windows, in `%USERPROFILE%\.claude\skills` (or `%LOCALAPPDATA%\hermes\skills` for Hermes), and the container sees it. Plugins you installed on Windows are listed, but runs take docket-gits' own skills from the image. The browser for Playwright is not in the images yet.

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
4. Open **Settings** from the account menu at the top right, then under **Agent settings**:
   - **Work targets**: set the working directory where your skills live, and the repositories to watch (`owner/name`, one per line). Runs refuse to start until a working directory is set, and never run in your home directory or `/`.
   - **Claude settings**: pick a review skill per repository, or use the built-in review prompt. You can also choose whether AI runs may use local ports (for test databases) and which repositories' runs may reach package registries to install dependencies (none by default); see [Security](SECURITY.md#local-ports-and-package-registries).
5. Press **Refresh** in the left sidebar. Review requests show up under **Requested**.

## Environment variables

| Environment variable | Default | |
| --- | --- | --- |
| `PORT` | `4649` | Port to listen on |
| `DOCKET_DATA` | `./data` | Where settings, state and logs are stored (created with mode 0700), one folder per workspace under `workspaces/` |
| `DOCKET_HOME` | `~/.docket-gits` | docket-gits' clones of your repositories, the worktree of each pull request, and the package cache of AI runs (other workspaces than the first under `workspaces/`) |
| `DOCKET_HOST` | `127.0.0.1` | Address to listen on. The Docker image sets `0.0.0.0` inside the container, and `compose.yaml` publishes the port on the host's `127.0.0.1` only. Don't change it elsewhere |
| `DOCKET_RELAY` | | Docker only: ports of model servers on the host, comma-separated, reached at the container's `127.0.0.1` |
| `DOCKET_RELAY_HOST` | `host.docker.internal` | Docker only: where `DOCKET_RELAY` connects to |
| `DOCKET_FRAME_ANCESTORS` | `'self' http://localhost:4600 http://127.0.0.1:4600` | Pages allowed to embed docket-gits in a frame (`Content-Security-Policy: frame-ancestors`). Set `"'self'"` to allow no other page |

## Troubleshooting

If you start the server without a login shell (from launchd, for example), `gh` and `claude` may not be on `PATH` (`spawn claude ENOENT`). Add the directories that `which gh claude` prints to `PATH`.
