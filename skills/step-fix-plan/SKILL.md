---
name: step-fix-plan
description: The plan step for review comments on the user's own pull request: reads the comments and plans how to address each. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: comment-triage
  docket-gits-output: fix-plan
  docket-gits-uses: read-pr triage-comments
---

# Step: Plan how to address the review comments

Input (comment-triage): $ARGUMENTS

It holds the pull request, then the comments in scope with the user's judgment of each.

1. Read the change and the comments: follow `${CLAUDE_SKILL_DIR}/../read-pr/SKILL.md` (`docket-act diff`, `docket-act comments`).
2. Plan each comment in scope: follow `${CLAUDE_SKILL_DIR}/../triage-comments/SKILL.md`. Change, commit and post nothing in this step.

## Output (fix-plan)

End the answer with the `<docket-fix-plan>` block the triage-comments skill writes.
