---
name: step-verify
description: The verify step of the requirements flow: reviews the flow's own pull request against the requirement, as a run that neither wrote nor fixed the change and can't change it, and answers with its findings. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: flow-pull-request
  docket-gits-output: findings
  docket-gits-uses: review
---

# Step: Review the flow's pull request on your own

Input (flow-pull-request): $ARGUMENTS

It holds the requirement, the repository's rules and the pull request (or branch) the run reviews. It holds nothing about what the steps before you did or found: judge the change from the requirement and the code alone.

1. Review it against the requirement: follow `${CLAUDE_SKILL_DIR}/../review/SKILL.md`. Besides what that skill looks for, check that the change does everything the requirement asks, with tests that show it, and nothing it doesn't ask for.
2. Don't change, commit, push or post anything: this step only answers. Its findings that ask for a change (must, want) send the change back to the code step.

## Output (findings)

End the answer with the `<docket-findings>` block the review skill writes.
