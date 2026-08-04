---
'@mastra/playground-ui': patch
---

`Panel` is now re-exported from `@mastra/playground-ui/resize/panel-group`, alongside `PanelGroup`. Apps that render `Panel` inside a playground-ui `PanelGroup` no longer need a separate `react-resizable-panels` import of their own — one that can resolve to a different physical module instance than the one bundled into `PanelGroup`, breaking `Panel`/`Separator` at runtime with "Group Context not found; did you render a Panel or Separator outside of a Group?".

```ts
// Before: importing Panel from react-resizable-panels directly could pull in
// a second, incompatible module instance.
import { Panel } from 'react-resizable-panels';
import { PanelGroup } from '@mastra/playground-ui/resize/panel-group';

// After: import both from the same playground-ui module.
import { Panel, PanelGroup } from '@mastra/playground-ui/resize/panel-group';
```
