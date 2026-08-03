---
name: pm-research
description: Investigate a product question against high-trust primary sources and land the findings as an immutable Research doc in the bundle. Fired AFK by pm-discovery for `question_type: research` tickets; also use when the user asks for a topic researched directly.
---

# pm-research

An AFK skill: it runs as a subagent, reads the world, and lands a **trail** — an immutable point-in-time record of what was found, when, from where. It informs decisions; it never makes them.

## Source standards

Primary sources outrank commentary: official docs, vendor changelogs and pricing pages, published research, first-party data the team supplied. Every claim in the doc carries its source as a body link. A claim with no reachable source is reported as unverified — the reader decides its weight. User behavior is human-supplied evidence; this skill reads documents and data, and where a question actually needs users, it says so in the findings and leaves the gap visible.

## The run

1. Open the session per [shared/PROTOCOL.md](../shared/PROTOCOL.md).
2. Take the brief from the `question_type: research` ticket (or the user's direct ask). The ticket's `## Question` bounds the investigation — answer it, not the neighborhood around it.
3. Investigate. Chase primary sources until the question is answered or the remaining unknowns are named.
4. Write `research/YYYY-MM-DD-<slug>.md` (`type: Research` — `title`, `description`, `date`; sources as body links) + its index bullet. The doc is **immutable** after landing: corrections are new docs linking the old.
5. **Distill.** Each durable, atomic learning that decisions will cite becomes `evidence/<slug>.md` (`source: research`, `source_ref` to the trail, `strength` honestly assessed — a single vendor claim is `anecdotal`). The trail holds everything; Evidence holds only what should outlive it.
6. Resolve the ticket: `## Resolution` with the answer's gist and links to the trail and each Evidence doc, per the protocol's write order. Done when `okf-check` is green and the resolve commit is made.

## Hard guardrail

The trail records what sources said, quoted or paraphrased with attribution — invented or unsourced user behavior never enters the bundle.
