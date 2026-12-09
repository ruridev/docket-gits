---
name: step-review
description: The review step of the review flow: reviews a pull request and answers with its findings. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: pull-request
  docket-gits-output: findings
  docket-gits-uses: review
---

# Step: Review a pull request

Input (pull-request): $ARGUMENTS

It holds the pull request, and the run's notes after it.

1. Review it: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`.

## Output (findings)

End the answer with the `<docket-findings>` block the review skill writes.
