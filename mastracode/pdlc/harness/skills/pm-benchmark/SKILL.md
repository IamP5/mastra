---
name: pm-benchmark
description: Run or refresh a competitor benchmark — rewrite the competitor's living doc lens-by-lens so the git diff shows what changed. Fired AFK by pm-discovery for `question_type: benchmark` tickets; also use when the user asks to benchmark a competitor or sweep stale benchmarks.
---

# pm-benchmark

Each competitor is **one living file**, `benchmarks/<competitor>.md`, re-run in place. **The git diff between runs IS the deliverable**: a re-run rewrites each lens section against current sources, and what changed since last run is exactly what the PM needs to see. History is the commit log — never per-run snapshot files.

## The lenses

Fixed headings, always all five, in this order — fixed structure is what makes consecutive runs diff line-against-line:

`## Positioning` · `## Pricing` · `## Capabilities` · `## Changelog watch` · `## Threat read`

Write each lens from primary sources (the competitor's site, pricing page, changelog, docs), pm-research's source standards applying verbatim: claims carry links, unverified stays labeled. *Threat read* is the one interpretive lens — the competitive judgment this run supports, argued from the other four.

## The run

1. Open the session per [shared/PROTOCOL.md](../shared/PROTOCOL.md).
2. Scope: the ticket or ask names the competitor(s); a sweep asks for staleness — `last_run` older than `cadence` allows, one grep over `benchmarks/`.
3. New competitor → create `benchmarks/<slug>.md` (`type: Benchmark` — `title`, `description`, `competitor_url`, `cadence`, `last_run`) with all five lenses + index bullet.
4. Re-run → rewrite each lens section in place against current sources; bump `last_run`.
5. **Read your own diff.** Each notable delta — a pricing change, a shipped feature that touches an active discovery, a repositioning — graduates to `evidence/<slug>.md` (`source: benchmark`, `source_ref` to the benchmark, `strength: emerging`). The refresh trigger in active discoveries counts these Evidence commits; graduating deltas is how benchmarks reach the PM's next session.
6. Ticket-fired runs resolve the ticket: `## Resolution` gists the notable deltas in plain language and links the benchmark doc (`benchmarks/<slug>.md`) and each graduated Evidence doc — no git vocabulary, the PM reads this. Done when `okf-check` is green and the `run benchmark <slug>` commit is made.
7. **Ticketless first creation** (e.g. `pdlc-init`'s benchmark first win, before any discovery exists to hold a ticket): commit with intent `add:Benchmark:<slug>` — the doc is new, so `add`, not `run`. A ticketless re-run later still commits `run benchmark <slug>`, same as any other re-run.

## Hard guardrail

A lens with no current reachable source keeps its prior content marked `(unverified as of <date>)` — a benchmark that silently invents competitor facts is worse than a stale one.
