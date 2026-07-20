---
name: wayfinder-research
description: Drain a wayfinder map's research tickets AFK — parallel primary-source research, split-context skeptics, OKF research doc, close with evidence, update the map
---

Run the `wayfinder-research` harness workflow via the `t0_workflow` tool.

Arguments given: `$ARGUMENTS`

Parse them into the workflow's input:

- The first issue number is the **map** (required) → `map: <n>`. If no number was given, ask the user for the `wayfinder:map` issue number — do not guess.
- `ticket <n>` or `--ticket <n>` → `ticket: <n>` — resolve exactly that `wayfinder:research` ticket instead of the map's frontier.
- `--max <n>` → `maxTickets: <n>`.
- `--dry-run` → `dryRun: true` — list the frontier without claiming anything.
- `--skip-verify` → `skipVerify: true` — skip the skeptic verification pass (cheap drain; verdicts stay as researched).

Then call the tool:

```
t0_workflow { name: "wayfinder-research", args: { map: <n>, ...parsed } }
```

Research tickets are AFK by the wayfinder contract, so the workflow fully resolves them itself: it researches each ticket's angles against primary sources, verifies load-bearing claims with split-context skeptics (dissent downgrades verdicts to UNVERIFIED, never deletes them), writes an OKF research doc under `docs/research/` (frontmatter + index entry, `okf-check.sh` gated), commits it, closes the ticket with the answer and evidence, appends the gist to the map's "Decisions so far", and graduates fog entries whose trigger fired.

When it returns, report to the user:

- `RESOLVED` — per ticket: the doc path, commit, gist, and any fog-graduation actions (new child tickets created).
- `NO RESEARCH TICKETS` — the map's frontier has no open, unblocked, unassigned research tickets.
- `NO TICKETS RESOLVED` — tickets were attempted but none completed; list any left claimed + open for manual resolution so the user can unclaim or finish them.
- `DRY RUN` — show the frontier listing.
