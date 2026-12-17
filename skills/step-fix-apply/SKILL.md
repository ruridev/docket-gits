---
name: step-fix-apply
description: The apply step for review comments on the user's own pull request: carries out the plan the user approved and hands the commits and replies back. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: approved-plan
  docket-gits-output: handback
  docket-gits-uses: address-comments
---

# Step: Carry out the approved plan

Input (approved-plan): $ARGUMENTS

It holds the pull request, then the approved plan with the user's decisions (or the user's own comment), and how this run hands its work back.

1. Follow `${CLAUDE_SKILL_DIR}/../address-comments/SKILL.md` with the approved items, as decided.
2. Hand the work back as the run says (its answer has a fixed shape); docket-gits publishes it after the user checks it.

## Output (handback)

The answer the run asks for (branches, issues, review, replies, summary).
