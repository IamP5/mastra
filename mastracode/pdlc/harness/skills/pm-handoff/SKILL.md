---
name: pm-handoff
description: Push ready BacklogItems to the team's tracker (GitHub Issues) and record the handoff in the bundle. Use when the user asks to push, hand off, or send backlog items to the tracker.
---

# pm-handoff

The bundle is the source of truth; the tracker is the delivery surface. This skill crosses that boundary in one direction — KB → tracker — and its whole design is making that crossing honest: the KB may only claim `pushed` when the issue verifiably exists.

## External-effect-first

For each item, the external effect precedes the record of it:

1. **Idempotency grep**: search the tracker for the item's exact title (`gh issue list --search`). A hit means a prior run crashed inside the window — adopt that issue's URL instead of creating a duplicate.
2. `gh issue create` — title from the item, body verbatim (`## What to build`, `## Acceptance criteria`, `## Blocked by` — no transformation).
3. Flip `status: pushed` + set `tracker_url` in one write, commit `push backlogitem <slug>`.

A crash between 2 and 3 leaves a visible duplicate a human can fix; the reverse order could leave `pushed` with no issue — a silent lie. One item per commit keeps each crash window one item wide.

## Landing the ready flip

This skill's inbox is `ready` BacklogItems, but their parent Specs are sometimes still `grilled` — a sibling slice, or a later pass over the same spec, can surface one waiting on the human gate. That flip (`grilled -> ready`) is the one edge no agent flips, the go that commits engineering capacity, and it is not this skill's job either. When you notice one, tell the PM in chat, plainly: "`<spec-id>` is grilled and ready to go — run `pdlc approve <spec-id>` in your own terminal to land it; that's the one step I can't do for you." Then keep pushing whatever else is actually `ready` — don't block the rest of the run on it. Never quote the underlying script's path or raw command syntax, and never paste raw JSON at the PM — `pdlc approve` already speaks their language.

## The run

1. Open the session per [shared/PROTOCOL.md](../shared/PROTOCOL.md).
2. Inbox: `grep -l '^status: ready' backlog/*.md`. Confirm the target repo with the user on first push — read it with `node .pdlc/pdlc-sync.mjs tracker --json`; if unset, ask and record it with `node .pdlc/pdlc-sync.mjs tracker --set owner/repo` (self-committing — never edit `.pdlc/sync.yaml` directly). After that, push without asking.
3. Push each item per the sequence above.
4. Specs whose linked items are now all `pushed` or `dropped` flip to `handed-off`, one commit each.
5. Done when the inbox is empty, every pushed item's `tracker_url` resolves, and `okf-check` is green. Report the created issue URLs.

`pushed` is terminal in the KB — delivery-state sync-back from the tracker is a separate future design, and this skill leaves the seam alone.
