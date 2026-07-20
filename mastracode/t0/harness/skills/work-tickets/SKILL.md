---
name: work-tickets
description: >-
  Loop adapter for the coding loop: one firing delivers ONE issue via /implement under this
  repo's harness, then stops. Scope from the invocation — nothing (oldest ready-for-agent),
  an issue #n, a list of issues, or a spec (work its issues in dependency order). Reports
  QUEUE EMPTY when the scope is exhausted, so /goal knows to stop. Use when asked to
  "work an issue", "pick up the next issue", "drain the queue", "implement the spec's issues",
  or run the coding loop.
disable-model-invocation: true
---

# Work tickets — loop adapter over the harness

One firing = **one issue**, then stop. The harness owns the rules (`AGENTS.md`: Working loop,
Definition of done, Escalation); the lifecycle skills own the technique
(`/implement`, `/tdd`, `/code-review`). This skill adds only what a loop needs: scope,
claiming, the exit signal, and a hardened close.

## Scope (parse the invocation)

- **Nothing** → oldest unblocked, unassigned `ready-for-agent` issue.
- **`#n`** → that issue.
- **A list (`#a #b #c`)** → that queue, in order — still one issue per firing.
- **A spec** (spec issue number/URL or doc path) → its child/linked issues, dependency order
  (blockers first), skipping closed ones.
- **Scope exhausted → report `QUEUE EMPTY` and stop.** Under a `/goal` loop, end the loop
  instead of scheduling another wakeup.

## Iteration

1. **Preflight** — `./init.sh` must pass before claiming; if the baseline is broken, repairing
   it *is* this iteration (file/claim an issue for the breakage).
2. **Claim** per AGENTS.md (`--add-assignee @me --add-label in-progress`); if the claim races
   another agent (assignee appeared), take the next issue in scope.
3. **Deliver with `/implement`** — the issue's `## What to build` / `## Acceptance criteria`
   are the scope boundary; adjacent discoveries become new `needs-triage` issues. The
   repo's ADR index (`docs/adr/index.md`) is binding; a genuine ADR conflict escalates
   (`needs-info`), never silently overrides.
4. **Harden the close** beyond `/implement`'s own review:
   - **Per-criterion evidence** — a command + actual output for every acceptance-criterion
     checkbox; nothing is checked by assertion.
   - **Fresh-context review** — reviewers that never saw your reasoning: `/code-review`
     against the issue as spec, plus an ADR-conformance subagent given only the diff + the
     relevant ADRs, instructed to refute "this follows the patterns".
5. **Close and record** — close with the evidence table, remove `in-progress`, then commit.

## Stop conditions besides QUEUE EMPTY

An escalation (`needs-info` / `ready-for-human` per AGENTS.md) or repeated verification
failure — record what failed and why in a comment on the issue, hand back. Don't continue
to the next issue past an unresolved escalation on the current one.
