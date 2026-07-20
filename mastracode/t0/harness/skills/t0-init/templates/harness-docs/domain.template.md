# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

**Layout: {{LAYOUT}}.** _(single-context: one `CONTEXT.md` + `docs/adr/` at the repo root — most repos. multi-context: `CONTEXT-MAP.md` at the root pointing at per-context `CONTEXT.md` files — typically a monorepo of separate bounded contexts.)_

## Before exploring, read these

- **`CONTEXT.md`** at the repo root (or the per-context ones via `CONTEXT-MAP.md` in a multi-context repo)
- **`docs/adr/`** — read ADRs that touch the area you're about to work in (`docs/adr/index.md` is the index)
- {{KEY_DOCS}}

`docs/` is an OKF v0.1 knowledge bundle: navigate by progressive disclosure (`docs/index.md` → section index → only the concepts you need) and use frontmatter `type`/`description`/`status` to decide what to open — `status: proposed` ADRs are not binding. Authoring rules for anything you write under `docs/`: `.t0-code/knowledge.md`.

If any of these don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/wayfinder` and `/grill-with-docs`) creates them lazily when terms or decisions actually get resolved.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md` and the ADRs. Don't drift to synonyms the docs explicitly avoid.

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-NNNN (title) — but worth reopening because…_
