---
name: address-comments
description: Addresses the open review comments on the user's own pull request: decides for each whether to fix it or reply, fixes each in its own commit, pushes, and replies with the commit. A composite skill of docket-gits; a role can use another skill instead.
metadata:
  docket-gits-kind: composite
---

# Address the review comments

The pull request: $ARGUMENTS

1. If the current directory is not a clone of the pull request's repository, or has uncommitted changes, do nothing and say why (so the user's work is not lost). The pull request's branch is already checked out.
2. Read the unresolved review threads and pull request comments: follow `${CLAUDE_SKILL_DIR}/../read-pr/SKILL.md` (`docket-act comments`).
3. Decide for each comment whether to fix the code or only reply.
4. For each one to fix, follow `${CLAUDE_SKILL_DIR}/../fix-finding/SKILL.md`: one commit per comment.
5. Push the commits: follow `${CLAUDE_SKILL_DIR}/../push/SKILL.md`.
6. Reply to each comment with the SHA of its fixing commit, or why no change is needed: in its thread, follow `${CLAUDE_SKILL_DIR}/../reply/SKILL.md`; to a comment on the whole pull request, follow `${CLAUDE_SKILL_DIR}/../comment/SKILL.md` and quote or link the original.
7. Don't resolve threads.

When the run says to stop earlier (for example: plan only, change nothing yet), do the steps up to there and answer as the run asks.
