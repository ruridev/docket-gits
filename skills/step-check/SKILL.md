---
name: step-check
description: The check step of the requirements flow: checks a requirement's draft before the start gate and asks its author what it leaves open. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: requirement-draft
  docket-gits-output: requirement-check
  docket-gits-uses: check-requirement
---

# Step: Check a requirement

Input (requirement-draft): $ARGUMENTS

It holds the checks and the draft of the requirements document.

1. Follow `${CLAUDE_SKILL_DIR}/../check-requirement/SKILL.md`.

## Output (requirement-check)

End the answer with the `<docket-requirement-check>` block the check-requirement skill writes.
