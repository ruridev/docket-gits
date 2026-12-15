# Using docket-gits

How to sign in, review pull requests, handle the reviews you get, run requirements, plan a roadmap, and set docket-gits up for your work. For installation, see [Setup](setup.md).

## Signing in

The first time you open docket-gits, you create an account: a name and a password of 8 characters or more. There is one account and no email. It only guards this app on this PC.

- Creating the account needs a setup code. While there is no account, the server prints a link with the code when it starts.
- A session lasts 30 days. **Sign out** ends every session, in every browser.
- Forgot the password? Run `node server.js --reset-password` in this folder. It removes only the account and prints a new setup code. Your data stays.

## Review

```mermaid
flowchart LR
  R[Requested] -->|Review| V[Reviewing]
  V -->|AI runs your skill| D[Needs decision]
  D -->|agree / disagree per finding, then Comment| C[Done]
  R -->|Skip| C
  D -->|Skip| C
  C -->|review requested again| R
```

1. **Review** runs the review skill on the pull request.
2. You decide on each finding:
   - **Agree**: it is posted. A reason you add is reflected in the text.
   - **Disagree with a reason**: your reason is posted as your own opinion.
   - **Disagree without a reason**: nothing is posted.
3. **Comment** has the AI write one review from the findings and your decisions, and posts it with your login.

The board lists open pull requests that request your review. A pull request comes back to **Requested** when a review is requested again, or when the author has answered all your comments. Drag a card to **Done** to skip it.

## Get reviewed

```mermaid
flowchart LR
  M[My PR / Has comments] -->|Self-review| R[Running]
  M -->|Address comments| T[Triage each comment]
  T -->|Have the AI plan| R
  R --> P[Needs decision]
  P -->|agree / disagree, then Comment| A[Running: fix and commit]
  A --> K[Check the result]
  K -->|Publish: push, open, post, reply| M
```

- **Self-review** runs your self-review skill and fixes the findings you agree with.
- **Address comments** lists the unanswered comments first, without the AI, so you form your own view. Then **Have the AI plan** proposes what to do with each: fix, reply, defer, split off, or open an issue.
- **Comment** carries out the plans you accepted: fixes, tests, commits and draft replies. It publishes nothing itself.
- **Check and publish** shows everything before it goes out. **Publish** pushes and posts it.

## Auto mode

**Auto mode** in the board's sidebar lets an AI make your decisions for a repository: it reviews and posts, plans and publishes fixes on your pull requests, and a comment that is exactly `Self-review` starts a self-review loop. It is off by default, works only while the board is open, and everything it posts says an AI decided it.

It hands a card back to you (**Over to you**) when:

- someone outside the repository wrote the pull request or a comment, bots included,
- the fixes touch a flagged path or make a file executable,
- findings remain after the last allowed self-review,
- a step fails, or the branch moved.

Read [the rules](SECURITY.md#the-rules) before you turn it on.

## Requirements

The **Requirements** tab takes a finished requirements document and turns it into a draft pull request and a report, with no human step unless something needs you (the flow merges it only when the settings let it).

1. **+ Requirement** adds one: the repository, the branch to merge into, and the text.
2. The workspace's checks read the text and may ask questions. Answer them and press **Start**. The text is pinned from then on.
3. The flow runs on its own:
   - **Plan** splits the work into tickets and names the tests that show each done condition.
   - **Code** writes the tickets with tests and opens the pull request, as a draft.
   - **Review and fix**, then an **independent review** by a run that can't change the code. With **Post the flow's reviews** on in the settings (off by default), their findings are posted on the pull request's lines with your login, and each fixed one gets a reply naming the commit.
   - **Tests** run the repository's test command. Failures and open findings start another round.
   - **Update** merges in the latest target branch and tests again.
   - **Show** (off until you pick a skill for it in the settings) shows what the change does; the images and videos it makes (inside the worktree, within GitHub's size limits) are uploaded to the pull request.
   - When the repository has a pull request template, an AI then rewrites the pull request's description in it from the plan, tickets, rounds, tests and what was shown, with the uploaded videos in place (once per tested head).
   - **Gate**: changes to CI, dependencies, migrations, sign-in or permission files wait for you.
   - **Merge**, only when the settings turn it on (off by default: the pull request stays a draft for a person to review and merge): exactly the tested head, the draft marked ready for review just before. Then a **report** of each done condition and what confirmed it.
4. When a job needs you, the card says **Waiting for you** and names the button to press. When a step fails, **Retry from** runs that step again and keeps what the steps before it made; **Start over** plans again on a new branch.

To track a requirement in an issue you already have, give its URL in **+ Requirement** (an issue of the same owner, in any of its repositories). Then the flow makes no issues for its tickets. Instead:

- The plan drafts the issues it splits the work into under that issue on the **Roadmap**, each with its goal, its development plan and its tickets in the body. It leaves out the work of the issues next to it there. With several repositories, every repository plans first, and the flow waits once for all of them. Review and edit them there, **Apply to GitHub**, then press **Go on** on the card. A start over doesn't draft them again.
- Once you go on, each repository that drafted issues goes on as one pull request per applied issue, each closing its issue and with its own code, reviews and tests. A repository's pull requests are stacked: each is based on the branch of the one before it until that one merges. A repository that drafted none has one pull request, linked to the tracked issue's **Development**, whatever branch it merges into.
- Each repository's report goes on the issue, and the last one closes it.

Each repository needs a **test command** (**Settings → Claude settings**). Without one, nothing is merged. The command gets `DOCKET_BASE`, the branch the change goes into (for a stacked pull request, the one below it), so it can test only what the change touched, for example the specs in `git diff --name-only origin/$DOCKET_BASE...HEAD`.

You can add or reorder steps, wait for yourself after any step, pick the AI per step, and set the merge method and the form of the pull request titles (such as a prefix your repository's checks ask for: `[Roadmap]{title}`) under **Settings → Requirements flow**. A requirement can also span several repositories; every repository plans first, then each gets its own branch, pull request and checks.

**Git only.** If your repositories aren't on GitHub, set **Git hosting** to **Git only** in **Settings → This workspace** and give each repository a **Remote**. The flow then pushes and merges branches without pull requests or issues.

## Roadmap

A plan is one Markdown file. Heading depth is the issue tree, the text under a heading is the issue description, and attributes go in `{...}` at the end of the heading:

```markdown
# Notification settings screen {issue=#314 start=2026-11-05 end=2026-11-13 @alice labels=backend,ui sprint="Sprint 12"}

Description

## API {start=2026-11-05 end=2026-11-07}

## Docs {issue=#41 repo=acme/docs}
```

Edit the plan on a timeline, then **Apply to GitHub** creates the issues and can add them to a Project. Changes made on GitHub come back in; a field changed on both sides is a conflict for you to resolve.

## Configuration

All settings are in **Settings**, from the account menu, and belong to the current workspace unless marked **All workspaces**. They can be exported to and imported from `docket-settings.json`. Most explain themselves on the screen; the ones below need a word.

### Claude Code, OpenCode or Hermes Agent

**Settings → This workspace → AI** picks the AI for every run of the workspace: **Claude Code** (the default), **OpenCode** or **Hermes Agent**. OpenCode and Hermes run as you already set them up; to change the model, change their own config. If docket-gits can't tell which hosts your provider needs, list them under **Hosts OpenCode runs may reach** or **Hosts Hermes runs may reach**. Costs are shown only for Claude Code runs.

### Skills

Runs are made of skills from docket-gits' own Claude Code plugin ([skills/](../skills)), in three layers:

- **Function skills** do one action, such as `review` or `plan`.
- **Module skills** combine function skills, such as `self-review-loop`.
- **Step skills** are the steps of the flows, such as `step-review` or `step-code`.

**Settings → Skills** picks the step skill for each step, for the workspace or per repository. Your own skill qualifies if it declares the step's layer, input and output; saving says why if not. **Copy to customise** copies a default skill under a new name into your skills folder, to edit.

To use docket-gits' skills in Claude Code yourself:

```
/plugin marketplace add ruridev/docket-gits
/plugin install docket-gits@docket-gits
```

For your own OpenCode or Hermes, press **Install in OpenCode** or **Install in Hermes**.

### Check steps

A check step is your own check, for example a security check, that runs before a review is posted or a fix is published. Add them under **Settings → Checks before publishing**, each with a skill or instructions and the repositories it applies to. A failed check doesn't block: you confirm you read the reason to go on. Skill arguments can use `{pr-number}`, `{pr-url}`, `{repo-name}`, `{owner-name}` and `{full-repo-name}`.

### Approvals

What an AI run asks to send to someone else's pull request (a comment, a reply, a push) waits under **Approvals** in the header. On your own pull requests it waits too, unless **Writes to your own pull requests** is on. Each item shows exactly what will be sent; **Approve and send** sends it and **Reject** drops it.

## Workspaces

A workspace is a separate world on one PC, for example work and personal: its own repositories, Git hosting login, settings, skills and data. The switcher in the header shows the current one and creates new ones. The sign-in, theme and run limits are shared.

### GitHub login per workspace

Under **Settings → This workspace**, set the GitHub login each workspace uses: a server environment variable holding a token (only its name is saved), or an account signed in with `gh auth login`. With both empty, it uses the account active in `gh`. docket-gits never uses another workspace's login.
