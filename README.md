<p align="center"><img src="docs/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-gits</h1>

<p align="center">Code review with an AI agent. Only what you agree to gets posted.</p>

<p align="center"><a href="https://github.com/ruridev/docket-gits/releases/latest"><img src="https://img.shields.io/github/v/release/ruridev/docket-gits" alt="Release"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/ruridev/docket-gits" alt="License: MIT"></a></p>

docket-gits is a local web app for code review with an AI agent. It collects the GitHub pull requests waiting on you into a kanban board, lets the AI agent you already use do the review, and posts to GitHub only what you agreed to, one finding at a time. The agent is [OpenCode](https://opencode.ai), run as you set it up (any provider: a model server on your PC, OpenRouter, Anthropic, ...), [Claude Code](https://claude.com/claude-code), or [Hermes Agent](https://github.com/NousResearch/hermes-agent) with a local model.

- **Review**: pull requests where your review is requested. The AI reviews; you agree or disagree with each finding before anything is posted.
- **Get reviewed**: your own open pull requests. Run a self-review, or triage the comments you received and let the AI plan and fix; you check the result before docket-gits pushes and replies.
- **Requirements**: put in a finished requirements document; the AI plans, writes the code and tests, reviews and fixes it in a pull request of its own, and docket-gits merges it once the repository's tests pass and nothing risky is changed, then reports.
- **Roadmap**: plan a feature as an issue / sub-issue tree in a Markdown file, then create or sync it on GitHub in one go.
- **Home**: what is left to do, decisions waiting on you, unanswered comments and AI cost, at a glance.
- **Workspaces**: keep work and personal projects apart on one PC. Each has its own repositories, GitHub login, settings and board.
- **Auto mode** (off by default, per repository): the AI makes these decisions and posts, only while the board is open. Your comment `Self-review` starts a self-review loop.

Everything runs on your machine. There are no dependencies to install, and state is kept in plain JSON files.

## Getting started

Needs Node.js 22+, macOS, Linux or Windows (without an OS sandbox there: see [Windows](docs/setup.md#windows)), a logged-in [GitHub CLI](https://cli.github.com/) (unless your repositories are on git only), and your AI agent:

- **You already use OpenCode**: pick OpenCode in the settings, and there is nothing else to set up. docket-gits finds your `opencode` and runs it with your own config, provider, model and keys; it gives it only the skills and the work folder. Settings show which `opencode`, its version, the model it will use and the hosts its runs may reach.
- **Claude Code**: logged in, as you use it.
- **Hermes Agent**: the one you already use, run with your own config, provider, model and keys.

```bash
git clone https://github.com/ruridev/docket-gits.git
cd docket-gits
npm start
```

Open http://127.0.0.1:4649, create your account, then set your working directory and repositories in **Settings**. Details: [docs/setup.md](docs/setup.md).

## How AI runs are contained

Anyone who can open a pull request or write a comment can put instructions in it for the AI. So only the server holds your `gh` login: AI runs work in a sandbox with no credentials (where this PC has one: on Windows they run without it, as you, see [Windows](docs/setup.md#windows)) and reach GitHub only with `docket-act`, which is pinned to the run's pull request, and nothing is posted or pushed to someone else's pull request until you approve it.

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
    MP["Model proxy (OpenCode)<br/>your provider's hosts only"]
  end
  subgraph J["Sandboxed: no credentials, no docket-gits data"]
    RUN["AI run: claude -p in Claude Code's sandbox,<br/>or opencode in sandbox-exec / bubblewrap"]
    SET["Setup command<br/>sandbox-exec / bubblewrap"]
    PW["Browser for Playwright<br/>sandbox-exec / bubblewrap"]
  end
  B --> API
  PUB --> GH
  RUN -->|docket-act over the run's own socket| GK --> GH
  SET --> SP --> REG
  PW --> EP
  RUN -.->|OpenCode: its provider's API| MP
  RUN -.->|only repositories you allow| REG
```

The server listens on `127.0.0.1` only. Don't run docket-gits on a PC you share with other people. Details and remaining risks: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md): requirements, first run, environment variables
- [Usage](docs/usage.md): signing in, the boards, settings
- [Security](docs/SECURITY.md): how AI runs are contained, and how to report a vulnerability
- [Development](docs/development.md): tests and code layout

## License

[MIT](LICENSE)
