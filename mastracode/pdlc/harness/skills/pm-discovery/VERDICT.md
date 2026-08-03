# The verdict

When *deciding* opens, spawn `NN-resolve-<slug>.md` (`question_type: grilling` — the promote/kill/pivot call is the PM's). Work it as the session's one HITL question. Four branches:

**Promote** — same session, because recording the decision IS the destination:
1. Write `specs/<slug>.md` (`status: draft`), wired to discovery/opportunity/solution, with the **risk table**: each of the five assumption categories cites the Assumption/Experiment that retired it, or an explicit accepted-residual line. A row citing an `untested` high-importance Assumption fails — bounce to *testing*.
2. Winning Solution → `promoted`; losing candidates → `killed`.
3. Discovery → `resolved`, `outcome: promoted`, `resolved_into: [spec]`. Opportunity → `addressed`, or stays `targeted` on partial coverage — the PM's call, recorded in the spec body.
4. Two `kb_commit` calls, spec-first: call `kb_commit` for the new Spec (disambiguate with `intent: "add:Spec:<slug>"` if two flips are staged at once), then call `kb_commit` again for the Discovery resolution (`intent: "resolve:Discovery:discovery"` if needed — a Discovery's `id` in `kb_commit`'s grammar is always the literal word "discovery", its entry-file's basename, never the discovery's own slug). Spec-first because a promoted Solution requires a Spec that already links it, and a resolved Discovery requires a non-empty `outcome`/`resolved_into` — landing the flips in the other order fails the `kb_commit` gate.

**Kill a solution** (candidates remain or are regenerable): Solution → `killed`; phase snaps back to *testing* on the next-ranked candidate, or a new solution-divergence question spawns. The discovery stays `active` — killing ideas is progress; refuted Assumptions remain as the record.

**Kill the opportunity** (solution space exhausted or evidence says no): Discovery → `resolved`, `outcome: killed`; Opportunity → `dismissed`, or back to `identified` if worth revisiting — the verdict resolution says which. No spec; the Decisions-so-far trail and Evidence are the deliverable. A clean kill that saves a quarter is a fully successful discovery.

**Pivot** (the opportunity as framed dissolved): write the reframed `opportunities/<new-slug>.md`; charter the successor discovery (fresh dir, fresh map, fresh NN sequence); old discovery → `resolved`, `outcome: pivoted`, `superseded_by:` the successor. Old questions and evidence stay put; the new charter links what carries over — zoomable history, never copied.

Every branch's file edits still land through `kb_commit`, one logical transition per call — `node .pdlc/okf-check.mjs frontier discoveries/<slug>/` stays the read-only way to check what unblocked next; it never writes anything.

## Downstream seam

This skill ends at the verdict and the draft Spec. Spec `draft → grilled` belongs to the spec-grilling pass; `grilled → ready` is the one human-only edge in the system; `ready →` slices belongs to pm-backlog. No stage notifies the next — each finds its inbox by status grep.
