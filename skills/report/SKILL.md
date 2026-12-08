---
name: report
description: Writes a short report of a review or a run for the user to read: what was found or done, what is left, what could not be checked. A judgment skill of docket-gits; a role can use another skill instead, but docket-gits checks that the answer keeps the shape below.
metadata:
  docket-gits-kind: judgment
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
