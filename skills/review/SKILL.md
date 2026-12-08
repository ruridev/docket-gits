---
name: review
description: Reviews a pull request and lists its findings, each with file, line, severity, what is wrong and how to fix it. A judgment skill of docket-gits; a role can use another skill instead, but docket-gits checks that the answer keeps the shape below.
metadata:
  docket-gits-kind: judgment
  docket-gits-output: findings
---

# Review

Review the pull request $ARGUMENTS.

1. Read it: follow `${CLAUDE_SKILL_DIR}/../read-pr/SKILL.md` (`docket-act view` for the overview, `docket-act diff` for the changes). Read the surrounding code where the change needs it.
2. List what should be fixed for correctness (bugs, edge cases, error handling), security, performance and readability. Leave out matters of taste.
3. Give each finding a severity: must (breaks if not fixed), want (better fixed), imo (an opinion) or nit (minor).
4. Give each finding its file (from the repository root) and its line on the new side of the diff, say concretely why it is a problem, and how to fix it.
5. State only what you confirmed. What you could not confirm goes in unverified, not in the findings.
6. Post nothing: this skill only answers.

## Answer

End the answer with this block (an empty findings array when there are none):

<docket-findings>
{"summary":"Overall impression (1-3 sentences)","findings":[{"no":1,"severity":"must","title":"One-line summary","path":"File path or null","line":12,"body":"What is wrong and why (Markdown)","fix":"How to fix it"}],"unverified":[{"check":"What you could not confirm","reason":"Why"}]}
</docket-findings>
