---
name: step-loop
description: The review loop step of the requirements flow: reviews the flow's own pull request against the requirement and fixes until clean. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: flow-pull-request
  docket-gits-output: findings
  docket-gits-uses: self-review-loop
---

# Step: Review and fix the flow's pull request

Input (flow-pull-request): $ARGUMENTS

It holds the most rounds, then the requirement, the repository's rules, its commit rules (a pattern every commit subject must match, when it has one) and the pull request (or branch) the run works on.

1. Follow `${CLAUDE_SKILL_DIR}/../self-review-loop/SKILL.md` with that many rounds, reviewing against the requirement. Its fix commits keep the commit rules: docket-act refuses a push with a subject that doesn't match.

## Output (findings)

End the answer with the last round's `<docket-findings>` block.
