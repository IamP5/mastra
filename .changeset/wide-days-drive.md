---
'@mastra/code-sdk': minor
---

Added config overrides to the headless CLI. `runMCCli` now accepts a distribution's `createMastraCode` options as a second argument, so custom distributions get the same config dir, extra tools, instructions, and input processors in headless (`-p`) runs as in their interactive TUI.

```ts
import { runMCCli } from '@mastra/code-sdk/headless/index';

await runMCCli(undefined, {
  configDir: '.my-code',
  extraTools: { my_tool: myTool },
  extraInputProcessors: [new MyProcessor()],
});
```

The `--settings` CLI flag still wins over any `settingsPath` in the overrides.
