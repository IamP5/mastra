---
name: pdlc-init
description: The first conversation in a brand-new value stream — charter grilling-lite, product vision, and the benchmark first win. Auto-invoked by `pdlc init`'s opening message; also use if the stream still has no charter.
---

# pdlc-init

`pdlc init` already did every mechanical thing — directory skeleton, `.pdlc/` payload, the bootstrap commit. What it deliberately left alone is everything semantic: the charter, the product's vision, the first competitor. This skill writes those, and only from what the PM actually says. **Offer, don't push** — every step below is optional; declining all of them leaves the repo exactly as scaffolded (checker-green, one commit).

## Decide, don't invent

Never write a heading with nothing under it, never stub example prose, never seed a "getting started" paragraph. If the PM has nothing to say for a step, skip that step's write entirely rather than writing something thin to fill it.

## Session open

Call `kb_status` first, same as every pdlc skill (see [shared/PROTOCOL.md](../shared/PROTOCOL.md)). On a just-scaffolded repo this will be clean — nothing to recover.

## (a) Charter — grilling-lite

Ask, briefly (this is a 5-minute pass, not a full grilling session):

1. What is this value stream, in your own words?
2. Who is it for?
3. What metric tells you it's winning?

Rewrite `stream.md`'s body with two headings, in the PM's own words — never your own summary dressed up as theirs, never invented examples:

```
## Charter

<what the PM said, in their words>

## North-star metrics

<what the PM said tells them it's winning>
```

If the PM has nothing yet for one of the two, leave that heading out entirely rather than writing an empty one. Call `kb_status` then `kb_commit` to save.

## (b) Product vision

Ask the same light touch about the one product that already exists: what's the vision, who are the target customers? Only write `product.md`'s body if the PM actually answers — a shrug means skip this step, not "I'll draft something to react to."

When there is real content, write it under `## Vision` and `## Target customers` (only the headings the PM actually filled), then `kb_commit`.

Note for the PM: everything from here on for that product happens in its own session — mounts don't change mid-conversation. Offer the switch (the CLI form is `pdlc --mount .` from inside the stream's folder, or the app's product switcher) rather than trying to keep working on the product from this one.

## (c) Benchmark first win

Offer it, don't assume it: "Want me to build a living benchmark? Name your closest competitor and I'll put one together while we keep talking."

On accept, fire the registered `pm-benchmark` subagent via the `subagent` tool — this is a **ticketless** run, never a discovery or a Question doc (Questions only exist inside a discovery's `questions/`, and there is no discovery yet). Give it everything it needs, since it starts with no memory of this conversation:

```
subagent {
  agentType: "pm-benchmark",
  task: "New competitor benchmark for <competitor name> at product bundle products/<product-slug>. This is a ticketless run — no ticket path exists; commit with intent add:Benchmark:<competitor-slug>. Create benchmarks/<competitor-slug>.md with all five lenses from primary sources, add the index bullet, and land it."
}
```

On decline, skip cleanly — write nothing, mention nothing was created.

## (d) First discovery, or stop

Offer one more thing: charter a first discovery now (the `pm-discovery` skill), or stop here. A working value stream is a green repo, a charter, and one product — a discovery is the natural next session, never a bootstrap requirement.

## (e) The share nudge

Whether or not the PM took any of the optional steps, close with this line, close to verbatim:

> This lives only on this laptop. Say "back it up" anytime to sync it and invite teammates.

Never explain the mechanics here — that's the `pdlc-share` skill's job, and today it can only say what's coming.
