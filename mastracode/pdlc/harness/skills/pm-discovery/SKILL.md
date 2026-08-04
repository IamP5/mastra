---
name: pm-discovery
description: Chart and work product discoveries — wayfinder-shaped maps that take one Opportunity to a promote/kill/pivot verdict. Use when the user wants to start a discovery, continue one, asks "what should we work on next" in the product, or when another skill needs the discovery loop.
---

# pm-discovery

A loose product idea or a nagging opportunity has arrived — too big for one conversation, and wrapped in fog: whether it deserves building isn't visible yet. Discovery finds that **verdict**; this skill charts the way as a **discovery** — a shared map inside the product bundle — then works its **questions** one at a time until the verdict is reachable.

Every discovery targets exactly one Opportunity (`opportunity:` link, immutable after chartering) and its `## Destination` is always the trichotomy:

> A promote / kill / pivot verdict on [target opportunity], backed by tested assumptions: on promote, a Spec at `status: grilled` whose risk table covers all five assumption categories; otherwise an evidenced record of why not.

"Learn more" is never a destination — it is the normal state of an active discovery.

## Decide, don't invent

Evidence comes from humans — interviews, experiments run with real users, data the team supplies. The agent **structures, ranks, and enforces**. An Opportunity with `evidence: []` is rendered **speculative** everywhere it appears; choosing to work speculatively is itself a recorded decision.

## The map

A discovery lives at `discoveries/<slug>/`: `discovery.md` (the map — Destination, Notes, Decisions so far, Not yet specified, Out of scope) plus NN-prefixed working sets `questions/`, `solutions/`, `assumptions/`, `experiments/`. The map is an **index, not a store**: each decision lives in its resolved question; Decisions-so-far gists and links it — by title, never bare NN. Open questions are found by globbing `questions/`, never listed in the body.

State discipline:

1. **Statuses encode world-state, never session-state** — a crash leaves nothing stale.
2. **Derive, don't store** — frontier, phase, speculative-ness, the OST view are computed by grep/git at read time.
3. **One logical transition = one commit** — protocol and commit grammar in [shared/PROTOCOL.md](../shared/PROTOCOL.md).

The **frontier** — open questions whose blockers are all `resolved` or `dropped` — is a query, never a field: `node .pdlc/okf-check.mjs frontier discoveries/<slug>/`.

Resolved questions are permanent — with Decisions-so-far they ARE the decision journal. "We were wrong" is a new question noting `Supersedes: [NN-old]`, striking the old bullet. A question that stopped mattering is `dropped` with a one-line why and no Decisions line.

## Question types

**One HITL question per session — depth per decision is the entire point.** AFK questions fire in parallel as subagents at session open. This is also mechanized, not just a norm: `kb_commit` refuses a second HITL-type question resolution (`grilling`/`prototype`/`experiment`/`task` without an AFK marker) landing in the same process — "this session already resolved its deep question — start a new session to take the next one." AFK resolutions never count against the cap.

| `question_type` | Mode | Resolves via |
|---|---|---|
| `grilling` | HITL | grilling + domain-modeling with the PM (the default) |
| `research` | AFK | pm-research → immutable `research/` doc, distilled into `evidence/` |
| `benchmark` | AFK | pm-benchmark → lens rewrite of `benchmarks/<name>.md`, deltas graduate to Evidence |
| `prototype` | HITL | cheap concrete artifact linked as asset; the PM reacts |
| `experiment` | HITL | agent designs with pre-committed success criteria → the human runs it with real users → results flip Assumptions. `method: data-analysis` over agent-reachable data may run AFK once the human approves the analysis plan. |
| `task` | HITL/AFK | doing that unblocks a decision (schedule interviews, export tickets) |

**Assumption ranking is the experiment scheduler.** Rank by `importance`, then `evidence_strength` (none > weak), then NN; spawn `experiment` questions only for the top cell — high importance × none/weak evidence. Lower cells stay as docs. Recompute every session: one refuted feasibility assumption re-ranks everything.

## Phases

The discovery's phase is a pure function of its children, computed at read time. First match wins:

| Phase | Predicate |
|---|---|
| **framing** | target Opportunity speculative with no accept-speculative decision, or framing question open |
| **mapping** | refresh trigger fired and refresh question open |
| **solutioning** | fewer than 3 Solutions at `candidate\|testing\|promoted` |
| **decomposing** | a candidate Solution lacks an Assumption in one of the five categories (`desirability, usability, feasibility, viability, ethical`) with no `## Coverage` waiver |
| **testing** | a high-importance Assumption with none/weak evidence is `untested\|testing` |
| **deciding** | none of the above — the verdict question is spawnable |

When a gate closes, spawn that phase's canonical question(s); later phases are never pre-created — that's pre-slicing the fog. Evidence knocking a discovery from *deciding* back to *mapping* is correct PM behavior and costs nothing.

**Refresh trigger** (Torres' cadence, zero stored state): at session open, count `interviews/`+`evidence/` commits since `discovery.md` last changed (`git log --since`). ≥3 ⇒ insert `NN-refresh-opportunity-space.md` (`grilling`) at the head of the frontier: re-derive the opportunity subtree from accumulated evidence and re-check the target still deserves targeting. This is the door pivots usually enter through.

## Charter a discovery

One session; hand-resolves nothing.

1. **Confirm the target.** No Opportunity doc → grill briefly and write one (JTBD lint: verb + metric + object + context, solution-free). Soft focus rule: at most one `active` discovery per root Outcome — warn and confirm on violation.
2. **Flip the Opportunity → `targeted`**, recording which sibling it was chosen over and why as the first Decisions-so-far line.
3. **Create `discovery.md`**: Destination in trichotomy form, fog from the charter grilling seeded into `## Not yet specified`.
4. **Seed the canonical openers** (create-then-wire): `01-frame-opportunity.md` (`grilling` — Cagan's assessment questions; confirm evidence exists or record accept-speculative); `02-solution-divergence.md` (`grilling`, `blocked_by: [01]` — ≥3 candidate Solutions); any AFK questions the charter surfaced.
5. **Fire the AFK questions** as parallel subagents.
6. Flip `charting → active` (precondition: Destination non-empty, ≥1 question), index bullet, call `kb_commit`. Done when `okf-check` is green and the charter commit is made.

**Skip-the-map:** charter grilling surfacing no fog means the verdict is one session away — offer to grill it through and write the Spec directly, recording the verdict as a single resolved question. A trivial opportunity shouldn't pay the map tax.

## Work a discovery

1. Open the session per [shared/PROTOCOL.md](../shared/PROTOCOL.md).
2. Pick the discovery: user-named, else `grep 'status: active'` (multiple → ask).
3. Refresh check — may prepend a refresh question.
4. Fire all unblocked AFK questions as parallel subagents.
5. Compute phase; spawn newly-gated canonical questions. At *deciding*, spawn the verdict question and follow [VERDICT.md](VERDICT.md).
6. Load `discovery.md` only; zoom question bodies on demand.
7. Take ONE HITL frontier question — user-named, else lowest NN — and resolve it via its type's mode.
8. Record the resolution per the protocol's write order; graduate fog the answer sharpened; drop invalidated questions; rule out-of-scope items. Done when `okf-check` is green and the resolve commit is made.
9. Stop.

An AFK session that exhausts its frontier **parks the discovery with a Decisions line** — the verdict waits for the PM.

## Fog and out of scope

**Not yet specified** holds in-scope fog — bullets only, no files. Ticket when the question can be stated precisely now; fog when it can't. Graduation deletes the bullet and creates the question in the same commit.

Out of scope splits two ways (the product is a forest of maps — the OST):

- *Out of scope for the product* → one `## Out of scope` line; never graduates.
- *Out of scope for this discovery, real for the product* → create `opportunities/<slug>.md` (`status: identified`, `parent:` wired, `evidence:` linking what surfaced it) + an `## Out of scope` line linking it. It re-enters only as its own future discovery. This is how discoveries feed the opportunity backlog.

## Hard guardrails

- The verdict and every `grilling` question are the PM's — an agent facing one without the PM parks.
- A dirty tree is the human's work: recover additively per the protocol, never reset or stash.
- The `opportunity:` link is the discovery's identity: a target that no longer fits means pivot, never re-point.
