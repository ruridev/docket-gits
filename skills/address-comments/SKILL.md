---
name: address-comments
description: Carries out an approved plan for the review comments on the user's own pull request: fixes each planned comment in its own commit and drafts its reply, then hands the work back for docket-gits to publish. A module skill of docket-gits (function skills bundled; fixed input and output, declared below).
metadata:
  docket-gits-layer: module
  docket-gits-input: approved-plan
  docket-gits-output: handback
  docket-gits-uses: fix-finding
---

# Address the review comments

The approved plan and the user's decisions: $ARGUMENTS

1. If the current directory is not a clone of the pull request's repository, or has uncommitted changes, do nothing and say why (so the user's work is not lost). The pull request's branch is already checked out.
2. For each item the user agreed to fix, follow `${CLAUDE_SKILL_DIR}/../fix-finding/SKILL.md` with that item: one commit per comment.
3. Draft the reply to each comment: with the SHA of its fixing commit, or why no change is needed.
4. Don't push, reply, resolve threads or post: hand the commits and the replies back as the run says, and docket-gits publishes them after the user checks them.
