---
name: step-review-summary-comment
description: The review step of the review flow, posting the result as one comment: reviews a pull request, posts a summary comment and answers with the findings. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: pull-request
  docket-gits-output: findings
  docket-gits-uses: review-summary-comment
---

# Step: Review a pull request and post one comment

Input (pull-request): $ARGUMENTS

It holds the pull request, and the run's notes after it.

1. Follow `${CLAUDE_SKILL_DIR}/../review-summary-comment/SKILL.md`. On someone else's pull request the comment waits for the user's approval in docket-gits.

## Output (findings)

End the answer with the `<docket-findings>` block, as the review skill writes it.
