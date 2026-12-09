---
name: step-plan
description: The plan step of the requirements flow: plans the work for a pinned requirement in tickets. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: requirement
  docket-gits-output: plan
  docket-gits-uses: plan
---

# Step: Plan a requirement

Input (requirement): $ARGUMENTS

It holds the pinned requirement, its repository and base, the repository's rules, and the plans of the repositories before it.

1. Follow `${CLAUDE_SKILL_DIR}/../plan/SKILL.md`.

## Output (plan)

End the answer with the `<docket-plan>` block the plan skill writes.
