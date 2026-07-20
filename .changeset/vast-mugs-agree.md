---
'@mastra/code-sdk': minor
---

Added `extraSkillPaths`, `extraCommandPaths`, and `extraInstructions` options to `MastraCodeConfig` so custom coding-agent distributions can bundle their own skills, slash commands, and always-on system-prompt instructions without going through the plugin registry. The boot result now also returns `distributionExtras` so embedding UIs can re-apply them when plugins reload.

```ts
import { createMastraCode } from '@mastra/code-sdk';

const { controller, session, distributionExtras } = await createMastraCode({
  configDir: '.my-agent',
  extraSkillPaths: ['/path/to/bundled/skills'],
  extraCommandPaths: ['/path/to/bundled/commands'],
  extraInstructions: ['Always follow the bundled harness protocol.'],
});
```
