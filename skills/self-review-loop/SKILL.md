---
name: self-review-loop
description: Reviews the user's own branch, fixes the findings one commit at a time, and reviews again until no finding asks for a change or the round limit is reached; then pushes. A module skill of docket-gits (function skills bundled; fixed input and output, declared below).
metadata:
  docket-gits-layer: module
  docket-gits-input: pull-request-rounds
  docket-gits-output: findings
  docket-gits-uses: review fix-finding push
---

# Self-review until clean

The pull request, and the most rounds (default 3): $ARGUMENTS

Repeat, at most that many rounds:

1. Review: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`. From the second round on, review the branch as it is now (`git diff <base>...HEAD` in the worktree), since the pull request on the hosting does not have the new commits yet.
2. If no finding has severity must or want, stop repeating.
3. Fix each must and want finding: follow `${CLAUDE_SKILL_DIR}/../fix-finding/SKILL.md`, one commit per finding.

Then, if any commit was made, push: follow `${CLAUDE_SKILL_DIR}/../push/SKILL.md`.

End the answer with a findings block, as the review skill writes it, of every finding of every round: one you fixed with `"fixed": "<the commit's SHA>"`, so what was found and fixed can be shown on the pull request, and what is left can be seen.
