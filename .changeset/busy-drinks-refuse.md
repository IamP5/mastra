---
'@mastra/code-sdk': patch
---

Sessions can now be confined to write inside their own directory while still reading the rest of the project.

Set `readOnlyPaths` on session state to make paths outside the project mount readable but not writable. Combined with a per-session mount (`projectPath`), this lets a session mounted on one part of a repository see the whole repository without being able to change anything outside its own directory.
