---
name: pm-backlog
description: Slice ready Specs into KB-native BacklogItems the engineering tracker can receive. Use when the user marks a spec ready, asks to create backlog items, or asks what's ready to slice.
---

# pm-backlog

The pipeline is pull-based: no stage notifies the next; this skill finds its inbox by grep. Its input is a Spec a human flipped to `ready` — the go that commits engineering capacity, the one edge no agent flips. Its output is **tracer-bullet slices**: each BacklogItem a thin end-to-end vertical through the solution that proves the riskiest connection it touches, ordered so the first slice is walkable alone.

## The run

1. Open the session per [shared/PROTOCOL.md](../shared/PROTOCOL.md).
2. Inbox: `grep -l '^status: ready' specs/*.md`, minus specs whose slices already exist (a `spec:` backlink grep over `backlog/`). Empty inbox → report which specs sit at `draft`/`grilled` and stop; slicing an unready spec would jump the human gate.

## Landing the ready flip

A `grilled` spec sitting in the inbox check is not yours to advance — `grilled -> ready` is the one edge no agent flips, the go that commits engineering capacity. When you find one, tell the PM in chat, plainly: "`<spec-id>` is grilled and ready to go — run `pdlc approve <spec-id>` in your own terminal to land it; that's the one step I can't do for you." Then stop and wait; don't slice, don't guess at what they'll say. Never quote the underlying script's path or raw command syntax, and never paste raw JSON at the PM — `pdlc approve` already speaks their language.
3. Slice: expand the spec's `## Backlog slices` into `backlog/<slug>.md` drafts (`type: BacklogItem` — `title`, `description`, `status: draft`, `spec:` link) + index bullets. Bodies use the engineering-harness issue shape verbatim — `## What to build`, `## Acceptance criteria`, `## Blocked by`, `## Provenance` (repo-relative KB paths of the spec and this item) — so handoff pushes without transformation. Where the spec's slice list is thinner than tracer-bullet slicing demands, slice properly and note the divergence in the item body.
4. Review with the PM, item by item: scope, acceptance criteria, order. Each item the PM accepts flips `draft → ready` in its own commit.
5. Done when every slice of the spec is `ready` or `dropped`, `okf-check` is green, and the commits are made. Pushing to the tracker is pm-handoff's job — this skill never touches the tracker.
