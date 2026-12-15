# Setup

## Requirements

- Node.js 22 or later.
- macOS, Linux or Windows. On Linux, install `bubblewrap` and `socat` for the sandbox (for example `sudo apt install bubblewrap socat`). Without them, or where user namespaces are turned off, runs go without a sandbox, as on [Windows](#windows).
- `git`.
- For repositories on GitHub, the [GitHub CLI](https://cli.github.com/), logged in with `gh auth login`. Not needed for a workspace on git only. When `gh` does its git over SSH (`gh config get git_protocol` is `ssh`), docket-gits pushes over SSH too, with your SSH key and agent, like your own pushes; it reads over HTTPS with the `gh` login. A key that asks for a passphrase needs to be in the agent.
- One AI agent, set up as you already use it:
  - **Claude Code** (`claude`), logged in.
  - **OpenCode** (`opencode`), with your own config, model and keys. Also install `ripgrep` (`rg`): inside the sandbox OpenCode can't download it.
  - **Hermes Agent** (`hermes`), with your own config, model and keys.

docket-gits finds `opencode` and `hermes` on `PATH`, or at a path you give in the settings. It uses your model and provider as they are. If it can't tell which hosts your provider needs, the settings ask you to list them. What each agent can read and reach in a run: [SECURITY.md](SECURITY.md#the-rules).

Tests that need a database or another service use the one you already run on `localhost`. Turn on **Let AI runs use local ports** for that. Tests that start containers themselves can't run in the sandbox: start the services first.

## Windows

Windows has no OS sandbox that docket-gits or Claude Code can use, so every step runs without one, as you. Use docket-gits there only for your own repositories and requirements. The header shows **No sandbox**. What that opens: [SECURITY.md](SECURITY.md#without-an-os-sandbox).

## First run

1. Clone the repository and start the server. There are no dependencies to install.

   ```bash
   git clone https://github.com/ruridev/docket-gits.git
   cd docket-gits
   npm start
   ```

2. Open http://127.0.0.1:4649 and create your account (see [Signing in](usage.md#signing-in)).
3. Read the notice about the risks and agree to it. AI runs don't start until you do.
4. Open **Settings** from the account menu at the top right and fill in:
   - **This workspace**: the Git hosting (GitHub or git only) and the AI (Claude Code, OpenCode or Hermes Agent).
   - **Agent settings → Work targets**: the working directory and the repositories to watch (`owner/name`, one per line).
   - **Agent settings → Claude settings**: each repository's setup and test commands, and for git only its remote. The requirements flow merges nothing without a test command. These settings apply to every AI, not only Claude.
5. Press **Refresh** in the left sidebar. Review requests show up under **Requested**.

The other settings are described in [Usage](usage.md#configuration).

## Environment variables

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `4649` | Port to listen on |
| `DOCKET_DATA` | `./data` | Settings, state and logs |
| `DOCKET_HOME` | `~/.docket-gits` | docket-gits' clones of your repositories, worktrees and the package cache of AI runs |
| `DOCKET_HOST` | `127.0.0.1` | Address to listen on. Don't change it: another address opens docket-gits to other machines |

## Troubleshooting

If you start the server without a login shell (from launchd, for example), `gh` and `claude` may not be on `PATH` (`spawn claude ENOENT`). Add the folders that `which gh claude` prints to `PATH`.
