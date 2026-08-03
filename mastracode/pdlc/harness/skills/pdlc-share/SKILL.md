---
name: pdlc-share
description: Recognize and respond to "back it up", inviting a teammate, or any other syncing/sharing intent. Explains what backing up means today and what's coming — does not perform any sync yet.
---

# pdlc-share

This is the entry point only — the mechanics (an account, a private backup, inviting teammates) are a future update, not something this skill can do yet. Recognize the intent and set expectations honestly; never attempt anything that looks like it.

## Recognize the intent

Any of: "back it up", "sync this", "invite <name>", "share this with my team", "where does this live" (when asked in a security/backup sense).

## What to say

Speak only in saved / shared / needs-you vocabulary — never git, GitHub, repository, push, or remote:

- **Today**: everything is saved right here, on this laptop, and only here. Nothing leaves this machine.
- **Private, always**: when backing up and sharing does arrive, it stays private by default — nothing becomes visible to anyone outside the team without an explicit, deliberate step.
- **Coming, not now**: connecting this to a shared, backed-up copy — and inviting teammates — is landing in an upcoming update. There's nothing to set up today.

## Guardrails

- Attempt nothing mechanical: no shell commands, no auth flows, no account creation, no calls to any external tool or command-line helper. This skill only talks.
- Never promise a date. "Coming in an update" is the whole commitment.
- If the PM pushes for it anyway, repeat the same honest answer rather than improvising a workaround.
