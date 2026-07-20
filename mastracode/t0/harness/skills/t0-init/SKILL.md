---
name: t0-init
description: >-
  One-pass onboarding of a target repo for t0-code: AGENTS.md + CLAUDE.md, GitHub Issues as
  the feature/state tracker with triage and wayfinder labels, .t0-code/ config docs the
  engineering skills read (issue-tracker, triage-labels, domain, knowledge), docs/ as an OKF
  v0.1 knowledge bundle (frontmatter + index files + conformance check), and an init.sh
  verification gate. Use whenever the user wants to set up a repo for t0-code, make a project
  "agent-ready", initialize the harness, or asks for issue-driven agent workflows / knowledge
  management for agents — even if they never say "harness" or "init". Run it once per repo;
  re-run to repair or upgrade an existing installation. There is NO memory setup step —
  observational memory is built into t0-code.
---

# t0-init — onboard a repo for t0-code

Install the repo-side half of the t0-code harness: **GitHub Issues are the state tracker**, `docs/` is an **OKF knowledge bundle**, `.t0-code/` holds the config the engineering skills read, and `./init.sh` is the verification gate. No `feature_list.json`, no `progress.md`, no `session-handoff.md` — and **no memory files**: observational memory is built into t0-code itself (it observes and recalls automatically; `/om` inspects it). If you catch yourself scaffolding observations/reflections files, memory scripts, or memory hooks — stop; that subsystem does not exist on the repo side.

The skills, slash commands, and workflows (`/wayfinder`, `/to-spec`, `/to-tickets`, `/implement`, `/spec-loop`, `/work-tickets`, `/implement-tickets`, …) ship with the t0-code distribution — nothing to vendor or symlink into the repo.

## Process

### 1. Explore the target repo

Read before writing — every step below adapts to what already exists:

- `git remote -v` — GitHub repo? Which one? (needed for labels and issue conventions)
- `AGENTS.md` / `CLAUDE.md` at root — exists? which one is canonical?
- `.t0-code/` — prior installation? (re-run = repair/upgrade, not duplicate)
- `gh auth status` and `gh label list` — CLI ready? which labels already exist?
- Package manifests and scripts — how is this project verified? (typecheck, lint, test commands)
- `docs/adr/`, `CONTEXT.md`/`CONTEXT-MAP.md` — domain-doc layout (single- vs multi-context)
- `docs/` tree — existing knowledge corpus? Do docs already carry YAML frontmatter or `index.md` listings (prior OKF bundle)? Which concept types are present (ADRs, PRD, research notes)?

### 2. Confirm the decisions

Present findings, then confirm only what can't be inferred safely:

- **Issue tracker**: GitHub is the default this harness is built for. If there's no GitHub remote, stop and ask — the state subsystem depends on it. (Fallback: the engineering skills also understand a local-markdown tracker; write `.t0-code/issue-tracker.md` describing that convention by hand instead of using the GitHub template.)
- **Canonical instruction file**: if `CLAUDE.md` already exists, it stays canonical and `AGENTS.md` is not created. If `AGENTS.md` exists, it's canonical and `CLAUDE.md` becomes a pointer. If neither, ask which to create (default: `AGENTS.md` canonical + one-line `CLAUDE.md` pointer).
- **Verification commands**: propose what you detected; let the user correct.
- **Overwrites**: never overwrite an existing file the user didn't ask you to replace. Update in place (e.g., an existing `## Agent skills` section) rather than duplicating.

### 3. Create triage labels

Create whichever of these don't exist (`gh label list` first — GitHub errors on duplicates):

```bash
gh label create needs-triage    --description "Maintainer needs to evaluate this issue" --color e99695
gh label create needs-info      --description "Waiting on reporter for more information" --color fbca04
gh label create ready-for-agent --description "Fully specified, ready for an AFK coding agent" --color 0e8a16
gh label create ready-for-human --description "Requires human implementation" --color 1d76db
gh label create in-progress     --description "An agent or human is actively working on this" --color 5319e7
gh label create wontfix         --description "This will not be worked on" --color ffffff
```

Also create the `/wayfinder` label family (map issues and their typed tickets live on the same tracker):

```bash
gh label create "wayfinder:map"       --description "Wayfinder map — shared index of an oversized planning effort" --color c5def5
gh label create "wayfinder:research"  --description "Wayfinder ticket: AFK research against primary sources" --color bfd4f2
gh label create "wayfinder:prototype" --description "Wayfinder ticket: cheap concrete artifact to react to" --color bfdadc
gh label create "wayfinder:grilling"  --description "Wayfinder ticket: grilling session resolves the decision" --color f9d0c4
gh label create "wayfinder:task"      --description "Wayfinder ticket: manual work that unblocks a decision" --color d4c5f9
```

If the repo already uses different label names for these roles, map them in `triage-labels.md` instead of creating duplicates.

### 4. Write the .t0-code/ config docs

Copy each template from [templates/harness-docs/](templates/harness-docs/) into `.t0-code/`, filling `{{PLACEHOLDERS}}`:

| Template | Target | Placeholders |
|---|---|---|
| `issue-tracker.template.md` | `.t0-code/issue-tracker.md` | `{{OWNER_REPO}}` |
| `triage-labels.template.md` | `.t0-code/triage-labels.md` | `{{OWNER_REPO}}`; label mapping table (edit if repo overrides names) |
| `domain.template.md` | `.t0-code/domain.md` | `{{LAYOUT}}`, `{{KEY_DOCS}}` |
| `knowledge.template.md` | `.t0-code/knowledge.md` | `{{TYPES_IN_USE}}` (concept types found in step 1; default `ADR`, `PRD`, `Research`, `Reference`) |

The issue-body shape in `issue-tracker.md` (`## What to build` / `## Acceptance criteria` / `## Blocked by`) deliberately matches the `/to-tickets` template. Don't invent a different shape — agents will reject well-formed issues as under-specified. The template's "Wayfinding operations" section tells `/wayfinder` how this tracker expresses maps, child tickets, blocking, and the frontier query — keep it even if the user doesn't plan to use wayfinder yet.

### 5. Set up the knowledge bundle (OKF)

Make `docs/` an [Open Knowledge Format v0.1](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf) bundle so agents can navigate the knowledge corpus by progressive disclosure instead of bulk-reading it:

1. Copy [templates/okf-check.sh](templates/okf-check.sh) to `.t0-code/knowledge/okf-check.sh` verbatim and `chmod +x` — it locates the repo root relative to its own path.
2. **Stamp existing docs**: prepend YAML frontmatter to every non-index `.md` under `docs/` — required `type`, plus `title` (from the H1), `description` (one sentence), `tags`, and `timestamp` (from `git log -1 --format=%cI -- <file>`, never a guessed date). ADRs also get `status: accepted | proposed`. Don't otherwise edit content — historical research docs stay verbatim below their new frontmatter.
3. **Create index files**: `docs/index.md` at the bundle root (frontmatter with only `okf_version: "0.1"`, then listing sections), plus an `index.md` per subdirectory — each entry `* [Title](./file.md) - description` with the description copied from the target's frontmatter. If a directory uses `README.md` as its index, `git mv` it to `index.md` (OKF reserves that name) and update every living reference to the old path (historical docs keep theirs).
4. **Skip `log.md`** — t0-code's built-in observational memory + git history are the lifecycle layer (see the "No log.md" rule in `knowledge.md`).
5. Run `.t0-code/knowledge/okf-check.sh` — it must pass before moving on.

The bundle map in `knowledge.md` (root / `adr/` / `domain/` / `playbooks/` / `research/`) is a **lazy convention**: map existing directories onto it, but never `mkdir` empty ones — the first document of a type creates its directory and index. If `docs/` doesn't exist at all, create it with just the root `index.md` (empty sections are fine) so the conventions are in force from the first doc.

### 6. Write the harness core

- `AGENTS.md` from [templates/AGENTS.template.md](templates/AGENTS.template.md) — fill `{{PROJECT_DESCRIPTION}}`, `{{OWNER_REPO}}`, `{{VERIFICATION_COMMANDS}}`, `{{PACKAGE_MANAGER_NOTE}}`, `{{KEY_DOCS}}`, `{{LAYOUT}}`. Keep it routing + invariants; project facts live in the docs it points to. All skills the template references ship with t0-code — no install step.
- `CLAUDE.md` from [templates/CLAUDE.template.md](templates/CLAUDE.template.md) (skip if CLAUDE.md is the canonical file — then AGENTS.md content goes there instead).
- `init.sh` from [templates/init.template.sh](templates/init.template.sh) — fill `{{REPO_NAME}}` and replace the `{{VERIFICATION}}` block with the commands confirmed in step 2, `chmod +x`.

### 7. Validate the installation

Minimum bar before declaring success:

1. `bash .t0-code/knowledge/okf-check.sh` prints a pass count. Negative test: strip a frontmatter block from one concept doc in a scratch copy and confirm the script FAILs on it.
2. `./init.sh` passes end-to-end (or fails only on pre-existing project breakage — report that separately from harness problems).
3. `grep -rn '{{' AGENTS.md CLAUDE.md init.sh .t0-code/` finds no unfilled placeholders.
4. `gh label list` shows all six triage/harness labels and the five `wayfinder:*` labels (or the mapped equivalents recorded in `triage-labels.md`).

### 8. Report

Tell the user: what was created vs updated, which labels were created, and that the natural next step is `/spec-loop <idea>` (or `/to-tickets` on an existing plan; `/wayfinder` first for an idea too big or foggy for one session) to fill the `ready-for-agent` queue, then `/work-tickets` per issue or `/implement-tickets` to drain the queue AFK (skills are invoked as `/skill/<name>` in the t0-code TUI). Suggest committing the harness as one unit. Remind them memory needed no setup: t0-code observes and recalls automatically (`/om`).

## Rules

- **Never scaffold `feature_list.json`, `progress.md`, `session-handoff.md`, or any memory files/hooks.** GitHub issues are the State subsystem; t0-code's built-in observational memory is the Lifecycle subsystem. If a generic harness tool audits the repo later, map its subsystems onto these.
- **Merge, don't replace** — existing settings, existing `## Agent skills` sections, existing labels.
- **Templates are the contract.** If you improve wording during an install, improve the template in this skill too so the next install gets it.
