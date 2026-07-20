---
name: wayfinder-grilling
description: Drain a wayfinder map's grilling tickets into a ratification packet (lensed grill panel + advocate + split-context refuters), then present it to the human for ratification
---

Run the `wayfinder-grilling` harness workflow via the `t0_workflow` tool.

Arguments given: `$ARGUMENTS`

Parse them into the workflow's input:

- The first issue number is the **map** (required) → `map: <n>`. If no number was given, ask the user for the `wayfinder:map` issue number — do not guess.
- `ticket <n>` or `--ticket <n>` → `ticket: <n>` — grill exactly that `wayfinder:grilling` ticket instead of the map's frontier.
- `--max <n>` → `maxTickets: <n>`.
- `--dry-run` → `dryRun: true` — list the frontier without claiming anything.

Then call the tool:

```
t0_workflow { name: "wayfinder-grilling", args: { map: <n>, ...parsed } }
```

The workflow writes nothing to docs, the tracker, or the map except claiming each ticket (assignee). It returns a **ratification packet** — that checkpoint is YOUR job, in this session:

1. On `RATIFICATION PACKET READY`, present each recommendation to the human: the ticket, the recommended decision, its rationale, recorded dissent, remaining yellows, and the `unresolvedForHuman` questions. One ticket at a time; get an explicit ratify/reject per ticket.
2. **Ratified** → perform the resolution per `.t0-code/issue-tracker.md` → Wayfinding operations: post the decision as a resolution comment, close the ticket, append a context pointer to the map's "Decisions so far", and graduate any fog entries the answer sharpened.
3. **Rejected** → remove the assignee (unclaim), post the panel's findings as a comment, and leave the ticket open.
4. On `NO GRILLING TICKETS`, tell the user the map's frontier has no open, unblocked, unassigned grilling tickets. On `NO RECOMMENDATIONS PRODUCED`, report that tickets were attempted but no panel produced a recommendation — remove the assignee from any ticket the run claimed (treat it like a rejection, minus findings) so the frontier stays grabbable. On `DRY RUN`, show the frontier listing.

Never ratify on the human's behalf — recommendations without an explicit human decision stay open.
