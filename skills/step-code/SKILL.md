---
name: step-code
description: The code step of the requirements flow: fixes what the last round found first, then carries out the plan's tickets, one commit each. A step skill of docket-gits: one step of a flow, with that step's fixed input and output (declared below). A step can use another step skill that declares the same input and output.
metadata:
  docket-gits-layer: step
  docket-gits-input: tickets
  docket-gits-output: code
  docket-gits-uses: fix-finding implement
---

# Step: Write the code for the tickets

Input (tickets): $ARGUMENTS

It holds the tickets in order, the requirement, the plan, the repository's rules, its commit rules (a pattern every commit subject must match, when it has one), and what to fix first.

1. When the input says the same failure came back, do what it asks before anything else: write down the premise every earlier fix assumed, and check it with an observation you run before you change the code. Then fix from what the check showed, and don't make the same fix again.
2. When the input has something to fix first (failed tests, findings, a conflict with the base), fix each item first: follow `${CLAUDE_SKILL_DIR}/../fix-finding/SKILL.md`, one commit per item.
3. Then carry out the tickets that are not done yet: follow `${CLAUDE_SKILL_DIR}/../implement/SKILL.md`.
4. When the input lists done conditions with their tests, write those tests (or keep them passing) under those names.
5. Every commit subject keeps the commit rules in the input: pass them to the skills above. When the input says commits were sent back to be reworded, reword exactly those (they are not pushed yet) and change nothing else.
6. Don't push, merge or post: docket-gits pushes the commits and checks them.

## Output (code)

End the answer with the `<docket-code>` block the implement skill writes, covering both parts. When you checked a premise (step 1), add `"premise": { "assumed": "...", "check": "...", "result": "...", "held": true or false }` to its JSON. When a done condition's test ended up with another name, or you wrote a test for a condition without one, add `"done": [{ "n": 1, "tests": ["its name"] }]`. When the change is the pull request's first, also add `"branch"`: a few English words, in kebab case, for what it does (for example `export-orders-csv`); the branch on the hosting is named with them. When you fixed findings listed under "Fix this first", add `"fixed": [{ "n": 1, "commit": "<its SHA>" }]`, n being the number of the finding there.
