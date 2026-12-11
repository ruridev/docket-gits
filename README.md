<p align="center"><img src="docs/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-gits</h1>

<p align="center">Code review with an AI agent. Only what you agree to gets posted.</p>

<p align="center"><a href="https://github.com/ruridev/docket-gits/releases/latest"><img src="https://img.shields.io/github/v/release/ruridev/docket-gits" alt="Release"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/ruridev/docket-gits" alt="License: MIT"></a></p>

docket-gits is a local web app for code review with an AI agent. It collects the GitHub pull requests waiting on you into a kanban board, lets the AI agent you already use do the review, and posts to GitHub only what you agreed to, one finding at a time. The agent is [Claude Code](https://claude.com/claude-code), [OpenCode](https://opencode.ai) or [Hermes Agent](https://github.com/NousResearch/hermes-agent), run as you set it up (OpenCode and Hermes with any provider: a model server on your PC, OpenRouter, Anthropic, ...).

- **Review**: pull requests where your review is requested. The AI reviews; you agree or disagree with each finding before anything is posted.
- **Get reviewed**: your own open pull requests. Run a self-review, or triage the comments you received and let the AI plan and fix; you check the result before docket-gits pushes and replies.
- **Requirements**: put in a finished requirements document; the AI plans, writes the code and tests, reviews and fixes it in a pull request of its own, and docket-gits merges it once the repository's tests pass and nothing risky is changed, then reports.
- **Roadmap**: plan a feature as an issue / sub-issue tree in a Markdown file, then create or sync it on GitHub in one go.
- **Home**: what is left to do, decisions waiting on you, unanswered comments and AI cost, at a glance.
- **Workspaces**: keep work and personal projects apart on one PC. Each has its own repositories, GitHub login, settings and board.
- **Auto mode** (off by default, per repository): the AI makes these decisions and posts, only while the board is open. Your comment `Self-review` starts a self-review loop.

Everything runs on your machine. There are no dependencies to install, and state is kept in plain JSON files.

## Getting started

Needs Node.js 22+, macOS, Linux or Windows (runs have no OS sandbox there: see [On Windows](#on-windows)), a logged-in [GitHub CLI](https://cli.github.com/) (unless your repositories are on git only), and your AI agent:

- **Claude Code** (the default): logged in, as you use it.
- **OpenCode**: pick OpenCode in the settings, and there is nothing else to set up. docket-gits finds your `opencode` and runs it with your own config, provider, model and keys; it gives it only the skills and the work folder. Settings show which `opencode`, its version, the model it will use and the hosts its runs may reach.
- **Hermes Agent**: the one you already use, run with your own config, provider, model and keys.

```bash
git clone https://github.com/ruridev/docket-gits.git
cd docket-gits
npm start
```

Open http://127.0.0.1:4649, create your account, then set your working directory and repositories in **Settings**. Details: [docs/setup.md](docs/setup.md).

## How AI runs are contained

Anyone who can open a pull request or write a comment can put instructions in it for the AI. So only the server holds your `gh` login and docket-gits' data. AI runs reach GitHub only with `docket-act`, which is pinned to the run's pull request, and nothing is posted or pushed to someone else's pull request until you approve it. How firmly a run is held to that depends on the OS.

### On macOS and Linux

Runs work in an OS sandbox: Claude Code's own for Claude, and `sandbox-exec` or `bubblewrap` for OpenCode, Hermes, setup commands and the browser for Playwright. They can't read your `gh` login, other credentials or docket-gits' data. OpenCode and Hermes runs get your model provider's key, and reach only that provider's hosts.

```mermaid
flowchart TB
  B["Your browser<br/>session cookie + API token"]
  GH["GitHub API"]
  REG["Package registries"]
  subgraph S["docket-gits server: 127.0.0.1 only, holds your gh login"]
    API["API and sign-in<br/>Host check, API token, CSP"]
    PUB["Publish<br/>push and post after you approve"]
    GK["docket-act<br/>the run's pull request only, adds your token,<br/>holds writes for your approval"]
    SP["Setup proxy<br/>own CA, GET and HEAD only"]
    EP["Browser egress proxy<br/>loopback hosts only"]
    MP["Model proxy (OpenCode, Hermes)<br/>your provider's hosts only"]
  end
  subgraph J["Sandboxed: no gh login, no docket-gits data"]
    RUN["AI run: claude -p in Claude Code's sandbox,<br/>opencode or hermes in sandbox-exec / bubblewrap"]
    SET["Setup command<br/>sandbox-exec / bubblewrap"]
    PW["Browser for Playwright<br/>sandbox-exec / bubblewrap"]
  end
  B --> API
  PUB --> GH
  RUN -->|docket-act over the run's own socket| GK --> GH
  SET --> SP --> REG
  PW --> EP
  RUN -.->|OpenCode, Hermes: their provider's API| MP
  RUN -.->|only repositories you allow| REG
```

### On Windows

Windows has no OS sandbox that docket-gits or Claude Code can use, so every run goes without one, as you (the same on Linux where `bubblewrap` can't start). The header then shows **No sandbox**. docket-gits' own rules stay: writes wait for your approval, and others' pull requests are never merged. But a run can read your files and credentials, your `gh` login among them, reach any host, and so go around those rules. Use docket-gits there only for your own repositories and requirements.

```mermaid
flowchart TB
  B["Your browser"]
  GH["GitHub API"]
  subgraph S["docket-gits server: 127.0.0.1 only"]
    PUB["Publish<br/>push and post after you approve"]
    GK["docket-act<br/>the run's pull request only,<br/>holds writes for your approval"]
  end
  subgraph U["Runs as you, no sandbox"]
    RUN["AI run: claude, opencode or hermes"]
    SET["Setup command, tests,<br/>browser for Playwright"]
  end
  F["Your files and credentials,<br/>gh login included"]
  B --> S
  PUB --> GH
  RUN -->|docket-act| GK --> GH
  RUN -.->|can read| F
  SET -.->|can read| F
  RUN -.->|can go around docket-act| GH
```

The server listens on `127.0.0.1` only. Don't run docket-gits on a PC you share with other people. What changes without a sandbox, part by part, and the remaining risks: [docs/SECURITY.md](docs/SECURITY.md#without-an-os-sandbox).

## Documentation

- [Setup](docs/setup.md): requirements, first run, environment variables
- [Usage](docs/usage.md): signing in, the boards, settings
- [Security](docs/SECURITY.md): how AI runs are contained, and how to report a vulnerability
- [Development](docs/development.md): tests and code layout

## License

[MIT](LICENSE)
