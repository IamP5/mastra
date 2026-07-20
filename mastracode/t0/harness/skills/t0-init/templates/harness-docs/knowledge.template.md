# Knowledge Management

`docs/` is an **Open Knowledge Format (OKF) v0.1 bundle** ([spec](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf)): a directory of markdown concept documents with YAML frontmatter, plus reserved `index.md` listings for progressive disclosure. Entry point: `docs/index.md` (declares `okf_version`).

## Bundle map (directory-per-type)

| Directory | `type` values | What lives there |
|---|---|---|
| `docs/` root | `PRD`, product-level types | the product spec and product-level concepts |
| `docs/adr/` | `ADR` (`status: accepted \| proposed`) | one architecture decision per file |
| `docs/domain/` | `Process`, `Policy` | business/process knowledge — policies, lifecycles as the business sees them. PRD sections graduate here as standalone concepts once decisions are ratified, instead of the PRD growing forever |
| `docs/playbooks/` | `Playbook` | operational runbooks — deploys, incident response, oncall |
| `docs/research/` | `Research`, `Reference` | point-in-time trails and external-source mirrors; never updated after the fact |

**Directories are created lazily** — the first document of a type creates its directory plus that directory's `index.md`, and gets a section entry in `docs/index.md`. Never scaffold empty directories; the map above is convention, not `mkdir`s.

**Deliberately outside the bundle:**

- **Specs** — `/to-spec` publishes them to the issue tracker (the State subsystem). Duplicating them as files recreates the staleness the harness exists to avoid.
- **`CONTEXT.md`** (repo root) — the glossary/ubiquitous language, owned by the `/domain-modeling` skill, which hard-codes its location. `docs/domain/` holds *documents*; `CONTEXT.md` holds *terms*. Link it from `docs/index.md` as a bundle-external concept once it exists.
- **`.t0-code/domain.md`** — harness config (how skills consume domain docs), not knowledge.

## Authoring rules (writing anything under `docs/`)

Every non-index `.md` file is a **concept document** and MUST start with YAML frontmatter:

```yaml
---
type: ADR            # REQUIRED — the concept kind
title: "…"           # display name (quote if it contains a colon)
description: "…"     # one sentence; index entries reuse it verbatim
tags: [architecture] # cross-cutting labels
timestamp: 2026-01-01T00:00:00Z   # last meaningful change (ISO 8601)
---
```

- **Types in use:** {{TYPES_IN_USE}}; `Process`, `Policy`, `Playbook` join when their bundle-map directories are first created. Reuse these before inventing a new type; new types are allowed (OKF doesn't register them centrally) but must be self-explanatory and get a bundle-map row.
- **ADRs additionally carry `status: accepted | proposed`.** Keep it in sync with the index section the ADR sits in.
- **Update `timestamp`** whenever you meaningfully change a document's content.
- **Cross-link with relative markdown links** (`./other.md`, `../adr/0005-….md`) so GitHub rendering keeps working. A link to a not-yet-written doc is fine — OKF consumers tolerate broken links.
- **Update the directory's `index.md`** when adding, renaming, or re-describing a document: one bullet `* [Title](./file.md) - description` under the right section heading, description copied from the frontmatter. Index files are listings only — no frontmatter (except `okf_version` in the bundle-root index) and no long prose.
- **No `log.md`.** OKF's optional update log is deliberately not used: t0-code's built-in observational memory and git history are this harness's lifecycle layer — don't duplicate them.
- **Reserved filenames:** `index.md` and `log.md` must never be used for concept documents.

## ADR conventions

One decision per file, shortest-possible form: next number, kebab-case slug, 1–3 sentences of context/decision/why. Add `Considered options` or `Consequences` sections only when the rejected path or a non-obvious effect is worth remembering. Add frontmatter (`type: ADR`, `status`) and a line in `docs/adr/index.md` under the matching section.

## Consumption rules (reading the bundle)

Navigate by progressive disclosure: open `docs/index.md`, then the section index you need, then only the concept documents relevant to your task — don't bulk-read the tree. Frontmatter `type`/`description`/`status` let you decide whether a document is worth opening; `status: proposed` ADRs are **not** binding (see `.t0-code/domain.md` for how to treat conflicts).

## Conformance check

```bash
.t0-code/knowledge/okf-check.sh   # every concept doc has frontmatter with a non-empty type; indexes stay frontmatter-free (root index excepted)
```
