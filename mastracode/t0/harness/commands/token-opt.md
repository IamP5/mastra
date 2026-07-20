---
name: token-opt
description: Toggle or inspect the token optimization mode (wire-compressed tool output + terse replies) via the t0_token_mode tool
---

Call the `t0_token_mode` tool with action `$ARGUMENTS` (default `status` if empty; valid: on, ultra, off, status).

Confirm the result in one short line. When reporting status, include the savings numbers and label them as inferred (chars/4 estimates) — they are not verified provider counts.
