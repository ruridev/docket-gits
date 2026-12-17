---
name: step-setup
description: The setup step before a run on a pull request's code: prepares the worktree with the repository's setup command. A step skill of docket-gits that docket-gits runs itself, without a model, with the step's fixed input and output (declared below).
disable-model-invocation: true
metadata:
  docket-gits-layer: step
  docket-gits-input: worktree
  docket-gits-output: setup-result
  docket-gits-uses: setup-command
---

# Step: Set up the worktree

Input (worktree): $ARGUMENTS

1. Follow `${CLAUDE_SKILL_DIR}/../setup-command/SKILL.md`: docket-gits runs the repository's setup command in the worktree.

## Output (setup-result)

`{ "ok": true | false, "output": "..." }`, as the setup command gave it.
