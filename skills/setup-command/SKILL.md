---
name: setup-command
description: Runs the repository's setup command in the worktree, as it was set in docket-gits' settings, and says whether it worked. A function skill of docket-gits that docket-gits runs itself, without a model; an AI never runs it. A setup step skill of the user's own can give another command instead (docket-gits-command, or an AI run that answers with one).
disable-model-invocation: true
metadata:
  docket-gits-layer: function
  docket-gits-input: worktree
  docket-gits-output: setup-result
---

# Run the setup command

Input (worktree): the pull request's worktree and its repository.

docket-gits runs the setup command set for the repository (**Settings → Claude settings → Setup command**) in the worktree, as it is: nothing decides what to run. It runs in a sandbox of its own (sandbox-exec on macOS, bubblewrap on Linux) that can't read credentials and reaches only package registries, through docket-gits' setup proxy. The proxy adds the workspace's registry credentials to requests for those registries; the command never sees them.

No setup command: nothing runs, and the step is done.

## Output (setup-result)

`{ "ok": true | false, "output": "the last lines the command wrote" }`. When it fails, the run it was for stops and says why.
