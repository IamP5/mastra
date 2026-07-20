# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's GitHub issues. All five exist on `{{OWNER_REPO}}`.

| Canonical role    | Label in our tracker | Meaning                                  |
| ----------------- | -------------------- | ---------------------------------------- |
| `needs-triage`    | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`      | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent` | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human` | `ready-for-human`    | Requires human implementation            |
| `wontfix`         | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

## Harness extension

One extra label supports the working loop in `AGENTS.md`:

| Label         | Meaning                                                                |
| ------------- | ---------------------------------------------------------------------- |
| `in-progress` | An agent or human has claimed this issue and is actively working on it |

An agent claims an issue by adding `in-progress` **and** assigning itself (`gh issue edit <n> --add-assignee @me`); it removes the label when the issue is closed or handed back.

## Wayfinder labels

`/wayfinder` maps (see `issue-tracker.md` → Wayfinding operations) use their own label family, distinct from the triage roles above — map tickets are planning artifacts, not `ready-for-agent` work:

| Label                 | Meaning                                                        |
| --------------------- | -------------------------------------------------------------- |
| `wayfinder:map`       | The map issue itself — the shared index of an oversized effort |
| `wayfinder:research`  | AFK ticket: investigate against primary sources                |
| `wayfinder:prototype` | HITL ticket: build a cheap artifact to react to (`/prototype`) |
| `wayfinder:grilling`  | HITL ticket: a grilling session resolves the decision          |
| `wayfinder:task`      | Manual work that unblocks a decision                           |
