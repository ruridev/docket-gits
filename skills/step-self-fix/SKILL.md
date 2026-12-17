---
name: step-self-fix
description: The apply step for a self-review: fixes each finding the user agreed with, one commit each, and hands the commits, the review and the replies back. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: agreed-findings
  docket-gits-output: handback
  docket-gits-uses: fix-finding
---

# Step: Fix the agreed self-review findings

Input (agreed-findings): $ARGUMENTS

It holds the pull request, then the self-review's findings with the user's decisions, and how this run hands its work back.

1. For each agreed finding, one at a time: follow `${CLAUDE_SKILL_DIR}/../fix-finding/SKILL.md` with that finding.
2. Write the review and the replies the run asks for, and hand the work back as the run says; docket-gits publishes it after the user checks it.

## Output (handback)

The answer the run asks for (branches, issues, review, replies, summary).
