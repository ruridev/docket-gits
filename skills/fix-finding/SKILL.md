---
name: fix-finding
description: Fixes one finding (a review finding or a review comment) in the code of the checked-out branch, in its own commit. A judgment skill of docket-gits; a role can use another skill instead, but docket-gits checks that the answer keeps the shape below.
metadata:
  docket-gits-kind: judgment
  docket-gits-output: fix
---

# Fix one finding

The finding to fix: $ARGUMENTS

1. If the working tree has changes you did not make, change nothing and say why (they may be the user's work).
2. Change only what this finding needs. Follow the repository's own rules (AGENTS.md, CONTRIBUTING and the like).
3. When the run may run tests, run the ones that cover the change.
4. Commit once, with a message in the style of the repository's recent commits. Don't push: the skill or step that called this one decides.
5. If the finding is wrong or can't be fixed here, change nothing and say why.

## Answer

End the answer with this block:

<docket-fix>
{"no":1,"commit":"The SHA of the commit, or null when nothing was changed","summary":"What changed, or why nothing did (1-2 sentences)"}
</docket-fix>
