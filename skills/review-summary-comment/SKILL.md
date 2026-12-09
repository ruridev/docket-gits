---
name: review-summary-comment
description: Reviews a pull request and posts the result as one comment on the whole pull request. A module skill of docket-gits (function skills bundled; fixed input and output, declared below).
metadata:
  docket-gits-layer: module
  docket-gits-input: pull-request
  docket-gits-output: findings
  docket-gits-uses: review comment
---

# Review, then one summary comment

The pull request: $ARGUMENTS

1. Review: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`.
2. Write one comment: the summary first, then the findings that ask for a change (must, then want), each with its file and line and how to fix it. Leave out imo and nit unless there are no others.
3. Post it: follow `${CLAUDE_SKILL_DIR}/../comment/SKILL.md`. On someone else's pull request it waits for the user's approval in docket-gits.

End the answer with the findings block, as the review skill writes it.
