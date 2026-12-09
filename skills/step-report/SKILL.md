---
name: step-report
description: The report step of the requirements flow: writes what the flow did for the user who started it. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: flow-record
  docket-gits-output: report
  docket-gits-uses: report
---

# Step: Report on the flow

Input (flow-record): $ARGUMENTS

It holds what the flow kept: the requirement, the plan, the tickets, the rounds, the gate, the merge and what was shown.

1. Follow `${CLAUDE_SKILL_DIR}/../report/SKILL.md`.

## Output (report)

End the answer with the `<docket-report>` block the report skill writes.
