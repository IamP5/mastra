---
name: implement-tickets
description: Drain the ready-for-agent queue AFK via the implement-tickets workflow (plan → implement → live-test → adversarial review → verify gate → close with evidence)
---

Run the `implement-tickets` harness workflow via the `t0_workflow` tool.

Arguments given: `$ARGUMENTS`

Parse them into the workflow's input (all optional):

- Issue numbers (`#12 #13` or `12 13`) → `tickets: [12, 13]` — work exactly that queue, in order.
- `spec <n>` or `--spec <n>` → `spec: <n>` — work the spec issue's sub-issues in dependency order.
- `--max <n>` or `max <n>` → `maxTickets: <n>`.
- `--dry-run` → `dryRun: true` — list the queue without touching anything.
- Nothing → no args: oldest-first drain of open, unblocked, unassigned `ready-for-agent` issues.

Then call the tool:

```
t0_workflow { name: "implement-tickets", args: { ...parsed } }
```

Do not implement tickets yourself in this session — the workflow orchestrates its own planner, implementers, live tester, reviewer, and fixer subagents, claims and closes issues on the tracker, and commits to the current branch. Wait for its terminal result and report the `signal` plus the per-ticket `results` to the user:

- `QUEUE DRAINED` / `QUEUE EMPTY` — summarize what closed (commits, evidence) or that nothing qualified.
- `BASELINE RED` — `./init.sh` failed before any ticket; show the tail and stop. Repairing the baseline is its own piece of work.
- `ESCALATED` — a ticket was handed back (`needs-info` comment posted); show which ticket and why, and do not resume the drain without the user.
- `CLOSE FAILED` — report exactly what completed, and note that work is committed but the issue's closed state must be verified by hand.
- `DRY RUN` — show the queue listing.

This workflow never creates GitHub issues; out-of-scope discoveries appear in closing comments under "Notes for human triage" — surface those to the user.
