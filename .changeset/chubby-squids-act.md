---
'@mastra/core': patch
---

Added `LocalFilesystem.setReadOnly()` so a filesystem's whole-mount read-only flag can be changed after construction — needed when the same Workspace instance is reused across requests and the write-confinement verdict changes between them.
