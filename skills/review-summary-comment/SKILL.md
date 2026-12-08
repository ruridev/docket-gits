---
name: review-summary-comment
description: Reviews a pull request and posts the result as one comment on the whole pull request. A composite skill of docket-gits; a role can use another skill instead.
metadata:
  docket-gits-kind: composite
---

# Review, then one summary comment

The pull request: $ARGUMENTS

1. Review: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`.
2. Write one comment: the summary first, then the findings that ask for a change (must, then want), each with its file and line and how to fix it. Leave out imo and nit unless there are no others.
3. Post it: follow `${CLAUDE_SKILL_DIR}/../comment/SKILL.md`. On someone else's pull request it waits for the user's approval in docket-gits.

End the answer with the findings block, as the review skill writes it.
