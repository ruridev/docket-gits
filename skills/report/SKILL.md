---
name: report
description: Writes a short report of a review or a run for the user to read: what was found or done, what is left, what could not be checked. A function skill of docket-gits (one action; fixed input and output, declared below).
metadata:
  docket-gits-layer: function
  docket-gits-input: flow-record
  docket-gits-output: report
---

# Write a report

Write a report on: $ARGUMENTS

1. Lead with the result: what was found or done, in a sentence or two.
2. Then what is left for the user to decide or do, most important first.
3. Then what could not be checked, and why.
4. Report only what the run confirmed. Keep it short: a reader should take it in at a glance.
5. Post nothing: this skill only answers.

## Answer

End the answer with this block:

<docket-report>
{"title":"One-line title","body":"The report (Markdown)"}
</docket-report>
