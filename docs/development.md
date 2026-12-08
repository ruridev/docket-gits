# Development

```bash
npm test
npm run check:sandbox   # one short real Claude run: checks what runs can and can't reach
```

The whole app is `server.js`, `defaults.js` (default settings), `skills.js` (docket-gits' own skills in `skills/`, its Claude Code plugin with `.claude-plugin/`: roles, the plugin for a run, copies, and the shape of a judgment's answer), `board.js` (what the board fetches from GitHub and how it merges into the cards), `prompts.js` (what AI runs are told and the review posted from their answers), `logs.js` and `procs.js` (the output and processes of AI runs), `workspaces.js` and `context.js` (the list of workspaces, their folders, moving older data in, and which workspace the code at hand works for), `lanes.js` (board lanes, shared with the page), `checks.js` (the workspace's check steps), `hermes.js` and `opencode.js` (Hermes Agent and OpenCode runs), `workspace.js` (where and how AI runs work), `act.js`, `act-cli.js` and `hosting.js` (docket-act: the runs' one way to the Git hosting, its command, and the hosting behind it), `publish.js` (checking and publishing their work), `browser.js` (the browser for Playwright), `jail.js`, `jail-bridge.js` and `setup-proxy.js` (the sandbox, its ports on Linux, and the way out of the setup command and the browser) and the page: `index.html` with `style.css`, `theme.js` (applied before the page draws), `i18n.js`, `lanes.js`, `app.js`, `plan.js` (the plan screen) and `main.js` (event handlers and startup), loaded in that order, with no build step.
