---
'@mastra/code-sdk': patch
'mastracode': patch
---

Fixed a bug where approving a directory access request for a path your session had marked read-only could quietly grant write access there too. Approving now always grants both read and write access, and a read-only path can no longer be widened into a writable one this way; the approval prompt also now says clearly that approving grants both read and write access.
