---
name: review-line-comments
description: Reviews a pull request and posts each finding as a comment on its line, and those without a line in one comment. A composite skill of docket-gits; a role can use another skill instead.
metadata:
  docket-gits-kind: composite
---

# Review, then a comment on each line

The pull request: $ARGUMENTS

1. Review: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`.
2. For each finding with a file and a line, post it on that line: follow `${CLAUDE_SKILL_DIR}/../line-comment/SKILL.md`. Write what is wrong and how to fix it.
3. Put the findings without a line, and any the hosting refused on a line, in one comment: follow `${CLAUDE_SKILL_DIR}/../comment/SKILL.md`.
4. On someone else's pull request each of these waits for the user's approval in docket-gits.

End the answer with the findings block, as the review skill writes it.
