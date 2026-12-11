# Security

docket-gits runs an AI agent on pull requests and comments that anyone can write. Text in them can carry instructions the agent may follow (prompt injection), and running tests runs the pull request's own code. Telling the agent not to is not enough, so docket-gits limits what a run can reach instead.

## At a glance

```mermaid
flowchart LR
  PR["Pull requests and comments<br/>anyone can write"] --> RUN
  subgraph F["Sandbox (macOS, Linux)"]
    RUN["AI run<br/>without your Git hosting login"]
  end
  subgraph S["docket-gits server"]
    ACT["docket-act<br/>only the run's own change"]
    OK["Your approval<br/>for others' pull requests"]
  end
  RUN --> ACT --> OK -->|"with your login, held only here"| H["Git hosting"]
```

Where there is no such sandbox (Windows, or Linux where `bubblewrap` can't start), a run can read your login and go around `docket-act`: see [Without an OS sandbox](#without-an-os-sandbox).

## The rules

| Part | Rule |
| --- | --- |
| Your Git hosting login | Only the server holds it (`gh`, or git's own credentials with git only). Runs reach the hosting only with `docket-act`, pinned to the pull request or branch the run started on. |
| Writes to others' pull requests | Comments, replies and pushes wait in **Approvals** and go out exactly as stored once you approve them. Others' pull requests are never merged. |
| Writes to your own pull requests | Wait in **Approvals** by default. **Checks before publishing** can let them go out at once, up to a limit per run. |
| Claude runs | Claude Code's sandbox: no credentials, no docket-gits data, and no internet but what you allow. They write only their worktree and the package cache. |
| OpenCode and Hermes runs | docket-gits' sandbox, with the same limits, except that they read your OpenCode or Hermes credentials and reach your model provider's hosts. |
| The pull request's own agent setup | Not loaded: its `.claude/`, OpenCode config, hooks, skills and plugins can't widen the sandbox. |
| Comments | Read only by runs that publish nothing. A fix run gets only the plan you approved. |
| Setup command | Its own sandbox. It can only read from package registries, through a proxy that adds your registry tokens itself. |
| Requirements flow | Only the server merges, only the flow's own pull request, and only the exact head whose tests passed, after you approve any risky changes in it. The requirement text is pinned when you start. |
| Auto mode | Off by default. Where on, it skips pull requests and comments from people who aren't owners, members or collaborators, and changes to executable files. |

`npm run check:sandbox` checks the sandbox rows with one short real run.

## What a run can still do

- Read its own pull request: body, diff, files, comments and checks.
- Read files your user can read outside the denied folders: other repositories in your working directory, shell history, other tools' settings.
- Reach the local ports you allow, and any local service on them that has no sign-in.
- Read **Env vars for AI runs**.
- Leave untracked files in the worktree for the next run.
- Publish to a package registry you turned on for the repository, with a token of its own, and so send out what it read.
- With OpenCode or Hermes: read your provider credentials, those of **every** provider you signed in to, and send what it read to your provider's API.
- Put what it read into the text it hands back.
- Through the setup command: fetch packages chosen by the pull request. What it fetches shows in public download counts, a slow way to leak data.

A collaborator's account that is taken over can still steer auto mode.

## What you should set

- Add only repositories you trust, and protect their default branches.
- Put folders with secrets under **Folders AI runs can't read**.
- Turn on local ports and package registries only for repositories where everyone who can open a pull request or comment is trusted.
- Use a setup command that runs none of the pull request's code, such as `npm ci --ignore-scripts` or `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`. Count any other command as running the pull request's code. Read a command an AI suggests before you apply it.
- Keep the gate for risky changes on. Turned off, whoever can edit a requirements document can get changes to CI, dependencies or credential files merged once the tests pass.
- Put only local development values in **Env vars for AI runs**.
- Turn on auto mode, issues from the requirements flow and **Let fix runs edit .claude/skills** only where you accept what they do without your check.
- Read findings, replies, plans and diffs before you publish them.

## Without an OS sandbox

On Windows, and on Linux where `bubblewrap` can't start, every step runs on this PC as you. The header shows **No sandbox**. A run can then read your credentials, your Git hosting login among them, reach any host, and go around `docket-act` and your approval. Pull requests others opened can run commands on this PC. Use docket-gits there only for your own repositories and requirements.

| Part | With the OS sandbox | Without it |
|---|---|---|
| Claude runs | Claude Code's sandbox | Run as you |
| OpenCode and Hermes runs | docket-gits' sandbox; the provider's hosts only | Run as you, any host. OpenCode also loads the repository's own OpenCode setup |
| Setup command | Its own sandbox; registries only | Runs as you; it goes through the setup proxy, but nothing holds it there |
| The repository's tests | The sandbox; allowed local ports only | Run as you |
| Browser for Playwright | Its own sandbox; loopback only | Runs as you; page traffic still goes to loopback only |
| `docket-act`, approvals, merging | Enforced | The same rules, but a run can go around them |

## The server and your data

- The server listens on `127.0.0.1` only, rejects requests from other web pages, and needs your signed-in session.
- `data/` is readable only by your user. A program running as you can still read it. Don't run docket-gits on a PC you share.
- AI runs cost money. Costs are shown per pull request and in total.

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/ruridev/docket-gits/security/advisories/new), not in a public issue.
