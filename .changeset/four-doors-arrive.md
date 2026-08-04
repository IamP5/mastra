---
'@mastra/core': patch
---

Fixed shell command execution and process control leaking through in read-only workspaces. Agents can no longer run shell commands or kill background processes when a workspace is marked read-only.
