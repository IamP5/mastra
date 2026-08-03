---
'@mastra/code-sdk': patch
---

Fixed a gap where a session's `readOnlyPaths` couldn't actually make a project read-only: `readOnlyPaths` only carves out specific paths within an otherwise-writable workspace root, so a session mounted directly on that root stayed fully writable no matter what `readOnlyPaths` said.

Added a `readOnly` flag to controller state. When set, every write into the mount is blocked, including the workspace root itself — not just the paths named in `readOnlyPaths`.
