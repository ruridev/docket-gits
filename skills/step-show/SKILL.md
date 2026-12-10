---
name: step-show
description: The show-the-result step of the requirements flow: shows that the tested change does what the requirement asks. Empty by default (the step is off): copy it and compose it from your own function and module skills (a screen recording, an API log, test output, ...). A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: flow-head
  docket-gits-output: evidence
---

# Step: Show the result

Input (flow-head): $ARGUMENTS

It holds the requirement, the plan, the tickets, the done conditions no test shows (when there are any) and the tested head (the current directory is that head).

1. This default composition uses no skill: it shows nothing. Copy this skill to compose your own way of showing the result, and pick the copy for the show step in docket-gits' settings.
2. Don't commit, push or post: this step only shows.

## Output (evidence)

End the answer with this block (an empty items array when nothing was shown; `n`: the number of the done condition an item shows, when it shows one):

<docket-evidence>
{"items":[{"title":"What it shows","how":"How it was made (for example: test output, an API call log, a screen recording)","result":"What came out (Markdown)","files":["Files it made, from the repository root"],"n":1}]}
</docket-evidence>
