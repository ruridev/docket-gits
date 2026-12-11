<p align="center"><img src="docs/icon.svg" width="96" alt=""></p>

<h1 align="center">docket-gits</h1>

<p align="center">Code review with an AI agent. Only what you agree to gets posted.</p>

<p align="center"><a href="https://github.com/ruridev/docket-gits/releases/latest"><img src="https://img.shields.io/github/v/release/ruridev/docket-gits" alt="Release"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/ruridev/docket-gits" alt="License: MIT"></a></p>

docket-gits is a local web app for code review with an AI agent you already use: [Claude Code](https://claude.com/claude-code), [OpenCode](https://opencode.ai) or [Hermes Agent](https://github.com/NousResearch/hermes-agent). It collects the pull requests waiting on you into a board, lets the AI do the work, and posts or pushes only what you agreed to.

- **Review**: the AI reviews pull requests where your review is requested; you agree or disagree with each finding before anything is posted.
- **Get reviewed**: on your own pull requests, run a self-review, or let the AI plan and fix what reviewers asked for; you check the result before it is pushed.
- **Requirements**: put in a finished requirements document; the AI plans, writes the code and tests, reviews it, and docket-gits merges it once the tests pass.
- **Roadmap**: plan a feature as an issue tree in a Markdown file and create it on GitHub in one go.

## Requirements

- Node.js 22+ on macOS, Linux or Windows
- Claude Code, OpenCode or Hermes Agent, set up as you already use it
- Repositories on GitHub, with a logged-in [GitHub CLI](https://cli.github.com/), or on any git remote (git only)

## Getting started

```bash
git clone https://github.com/ruridev/docket-gits.git
cd docket-gits
npm start
```

Open http://127.0.0.1:4649, create your account, and set your working directory and repositories in **Settings**. Details: [docs/setup.md](docs/setup.md).

## Before you use it

- The AI reads pull requests and comments that other people wrote, and may follow instructions hidden in them. So only the server holds your login; AI runs reach the Git hosting only through docket-gits, and nothing goes to someone else's pull request until you approve it.
- On macOS and Linux, AI runs work in an OS sandbox, away from your credentials. **Windows has no such sandbox**: runs go as you and can read your credentials, so use docket-gits there only for your own repositories.
- The server listens on `127.0.0.1` only. Don't run it on a PC you share with other people.

How runs are contained, with diagrams, and the remaining risks: [docs/SECURITY.md](docs/SECURITY.md).

## Documentation

- [Setup](docs/setup.md): requirements, first run, environment variables
- [Usage](docs/usage.md): signing in, the boards, settings
- [Security](docs/SECURITY.md): how AI runs are contained, and how to report a vulnerability
- [Development](docs/development.md): tests and code layout

## License

[MIT](LICENSE)
