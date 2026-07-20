---
'@mastra/code-sdk': minor
---

Added an `extraInputProcessors` option to `MastraCodeConfig` so custom coding-agent distributions can plug their own input processors into the code agent — appended after the built-in ones — to transform the outgoing LLM request (e.g. token-optimization rewrites). Also added a `tokenOptLevel` session-state key ('off' | 'on' | 'ultra', default 'off') that distributions can use to toggle such processors at runtime.

```ts
import { createMastraCode } from '@mastra/code-sdk';

const { controller } = await createMastraCode({
  extraInputProcessors: [new MyTokenOptProcessor()],
});
```
