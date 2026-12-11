# Development

```bash
npm test
npm run check:sandbox   # one short real Claude run: checks what runs can and can't reach
```

There are no dependencies and no build step. Where to start reading:

- `server.js`: the server and its API.
- `flow.js`: the requirements flow, step by step.
- `act.js`: `docket-act`, the runs' only way to the Git hosting, and its rules.
- `workspace.js`, `jail.js`: where AI runs work and how they are sandboxed.
- `opencode.js`, `hermes.js`: OpenCode and Hermes Agent runs.
- `skills/`: docket-gits' own skills.
- `index.html`, `app.js`, `main.js`: the page.
