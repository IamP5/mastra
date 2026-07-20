---
name: spec-loop
description: >-
  Autonomous grilling: an adversarial subagent panel fills the human's seat, attacking a draft
  over rounds and converging on a recommended option for every decision — one human checkpoint
  at the end, nothing published before it. Two scopes: an idea (grilled spec → draft ADRs →
  tickets via /to-spec + /to-tickets) or a wayfinder grilling ticket / map (recommended
  resolution, ratified then closed). Use for "spec this idea", "run the spec loop", "grill
  this AFK", "resolve this decision for me", "work the map's grilling tickets".
disable-model-invocation: true
---

# Spec loop — grilling without the human in the seat

`/grilling` and `/wayfinder` keep the human in the loop by contract. This skill is the AFK
counterpart: an adversarial panel stands in for the human and produces **recommendations to
ratify**, not decisions taken on the human's behalf. Contract: **exactly one human checkpoint,
at the end; nothing is written to `docs/`, the tracker, or a map before it.** Questions the
panel can't ground get batched to the checkpoint — never dripped mid-run.

## The panel

- Parallel grillers, one lens each — domain consistency vs ADRs, scope/MVP cut, technical
  feasibility in this stack, edge cases & failure modes, security & compliance (use the
  repo-specific lens `/t0-init` configured in `.t0-code/`, e.g. a regulatory regime that
  binds this domain). Scale to the task: a small question warrants 2 lenses and 1 round, not
  the full panel.
- **Every objection must cite its grounding** (an ADR, spec/PRD section, code, or doc).
  Taste-only objections are invalid; kill a lens that returns none rather than letting it
  invent some.
- A reviser resolves red objections into the next revision; a round with no reds ends the
  grill (cap ~3 rounds).
- For each open decision the panel must converge on a **recommended option with cited
  rationale and recorded dissent**. "Needs the human" is allowed only when grounding genuinely
  runs out — that's what the checkpoint's unresolved list is for.
- Orchestrate with the `t0_workflow` tool where it fits: `wayfinder-grilling` runs this
  panel shape natively for Scope B ([references/spec-workflow.example.js](references/spec-workflow.example.js)
  documents the orchestration shape and the red/yellow objection schema). Where no built-in
  workflow fits, run the same shape via parallel Agent-tool subagents instead.

## Scope A — an idea (→ spec → tickets)

1. Condense repo context into notes the panel sees (~1 page): spec/PRD conventions, ADR index
   with one-liners, the issue shape from `.t0-code/issue-tracker.md`, domain vocabulary.
2. Draft, then grill. Decisions the spec implies that no existing ADR covers become draft
   ADRs, each adversarially verified against the existing set (conflict, duplication, or
   not-actually-a-decision kills it).
3. At the checkpoint present: spec delta, each draft ADR's decision in one line, the proposed
   ticket breakdown, the unresolved questions. **Publish / revise / abandon.**
4. On approval, publish through the lifecycle skills: the spec via `/to-spec`, the tickets via
   `/to-tickets` (blindspot gate per `.t0-code/issue-tracker.md`), ADRs to `docs/adr/`
   (+ index). Commit as one unit.

## Scope B — a wayfinder grilling ticket or map

Given a **map**, take its first frontier `wayfinder:grilling` ticket; given a **ticket**, take
that. One ticket per firing — a `/goal` run (e.g. `/goal drain map <n>'s grilling tickets
with the spec-loop skill; stop on NO GRILLING TICKETS`) drains a map's grilling tickets;
report **`NO GRILLING TICKETS`** when the map's frontier has none, so the loop stops.

1. **Claim** the ticket (assignee) before any work, per Wayfinding operations.
2. Load the map body (Destination, Notes, Decisions so far) as the panel's context; zoom
   related closed tickets on demand.
3. Run the panel on the ticket's `## Question`.
4. At the checkpoint present the recommended decision, its grounding, and dissent. On
   approval, resolve per Wayfinding operations: resolution comment, close, append the
   context pointer to the map's Decisions-so-far, graduate any fog the answer sharpened.
   If rejected, unclaim and leave the ticket open with the panel's findings as a comment.
