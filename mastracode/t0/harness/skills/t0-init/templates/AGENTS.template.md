# AGENTS.md

{{PROJECT_DESCRIPTION}}

This file is the canonical agent instruction file; `CLAUDE.md` points here.

## Startup workflow

Before writing code:

1. **Run `./init.sh`** — verifies the environment (OKF conformance + build/lint/test gate)
2. **Pick work from the issue tracker** (see Working loop below)
3. **Read the domain docs** for the area you're about to work in ({{KEY_DOCS}}; consumer rules: `.t0-code/domain.md`). `docs/` is an OKF knowledge bundle — start at `docs/index.md` and navigate by progressive disclosure (`.t0-code/knowledge.md`).

If baseline verification fails, repair that first — before adding new scope.

Session continuity is automatic: t0-code carries observational memory across sessions on its own. Do not create or maintain memory files.

## Working loop (GitHub issues are the state tracker)

Work state lives in GitHub issues, not local files. Conventions: `.t0-code/issue-tracker.md`; label vocabulary: `.t0-code/triage-labels.md`.

1. **Pick ONE issue**: `gh issue list --label ready-for-agent --state open` — take the oldest unblocked, unassigned one, unless the user named a specific issue or task.
2. **Claim it**: `gh issue edit <n> --add-assignee @me --add-label in-progress`.
3. **Stay in scope**: the issue's "What to build" and "Acceptance criteria" define the boundary. Don't touch unrelated code. If you discover adjacent work, file a new issue (`needs-triage`) instead of doing it.
4. **Verify before claiming done** (see Definition of done).
5. **Close with evidence**: `gh issue close <n> --comment "<what shipped + verification evidence>"` and remove `in-progress`.

If the user's request doesn't correspond to an issue yet and is more than a trivial fix, create the issue first — it's the audit trail the next session reads.

## Planning lifecycle (idea → spec → tickets → code)

The engineering skills form a lifecycle; pick the entry point by the size and fog of the work:

1. **Big or foggy work** — a large feature, product idealization, anything too big to plan in one agent session: chart it with **`/wayfinder`**. The map lives as an issue labelled `wayfinder:map` with child tickets typed `wayfinder:research|prototype|grilling|task` (operations: `.t0-code/issue-tracker.md` → Wayfinding operations). Resolve one ticket per session until the way is clear, then hand the completed map to `/to-spec`. Default to `/wayfinder` over `/grill-with-docs` whenever the planning itself won't fit one session, and for anything front-end (prototype tickets raise the fidelity of "how should it look/behave").
2. **Work that fits one session** — `/grill-with-docs` (or `/grill-me`) to reach shared understanding before specifying.
3. **`/to-spec`** — synthesize the conversation or completed map into a spec on the tracker.
4. **`/to-tickets`** — break the spec into tracer-bullet tickets with blocking edges; this is what fills the `ready-for-agent` queue.
5. **`/implement`** — one ticket per fresh session: TDD at pre-agreed seams, `/code-review` before committing.

## Autonomy loops

The loop adapters and AFK workflows ship with t0-code — they add only scope parsing, claiming, exit signals, and a hardened close on top of the lifecycle skills above:

- **Spec loop** — `/spec-loop <idea | map | grilling-ticket>`: an adversarial panel of lensed subagents fills the human's grilling seat and converges on a recommended option per decision, with exactly one end-of-run human checkpoint. Scope A compresses lifecycle steps 2–4 (idea → grilled spec → draft decision docs → tickets via `/to-spec` + `/to-tickets`); Scope B resolves a `/wayfinder` map's `wayfinder:grilling` tickets AFK, one per firing (stops on `NO GRILLING TICKETS`).
- **Coding loop** — `/work-tickets [#n | list | spec]`: one issue per firing via `/implement`, hardened close (per-criterion evidence + fresh-context bug and pattern-conformance review) — the AFK counterpart of `/implement`. Stops on `QUEUE EMPTY`.
- **Workflow drains** — `/implement-tickets` (drain the whole `ready-for-agent` queue), `/wayfinder-grilling <map>` (ratification packet for a map's grilling tickets), `/wayfinder-research <map>` (fully resolve a map's research tickets): orchestrated multi-agent workflows built into t0-code.

## Definition of done

An issue is done only when ALL of the following are true:

- [ ] The issue's **Acceptance criteria** checkboxes are all met
- [ ] The verification commands below pass (run `./init.sh` for the full gate)
- [ ] Verification evidence is recorded in the closing comment
- [ ] Repo is restartable: next session can run `./init.sh` clean

## End of session

Before ending any working session — finished or not:

1. Comment current state on the in-progress issue if it stays open (what's done, what's next, blockers)
2. Commit with a descriptive message once work is in a safe state

## Verification commands

```bash
{{VERIFICATION_COMMANDS}}
```

{{PACKAGE_MANAGER_NOTE}}

## Working rules

- **One issue at a time** — one active `in-progress` issue per agent.
- **No state or memory files** — this harness deliberately has **no** `feature_list.json`, `progress.md`, `session-handoff.md`, or memory files: GitHub issues are the State subsystem and t0-code's built-in observational memory is the Lifecycle subsystem. If a generic harness tool audits the repo later, map its subsystems onto these — do not scaffold those files.
- **Evidence over assertion** — paste actual command output in closing comments, not "tests pass".
- **Durable knowledge goes to docs, not memory** — conventions and decisions belong in `AGENTS.md`, ADRs, or `CONTEXT.md`; verification evidence in issue comments.

## Escalation

- **Architecture decisions**: check the domain docs first; if genuinely new, propose an ADR and ask the user
- **Unclear requirements**: check the issue thread and any PRD; ask on the issue (`needs-info`) rather than guessing
- **Repeated verification failures**: comment the details on the issue and hand back to the user

## Skill routing

| Situation | Skill |
| --- | --- |
| Idea too big/foggy for one session | `/wayfinder` |
| Reach shared understanding on a plan | `/grill-with-docs` (no codebase: `/grill-me`) |
| Publish the conversation as a spec | `/to-spec` |
| Break a spec into issues | `/to-tickets` |
| Deliver one issue | `/implement` (drives `/tdd` internally) |
| Writing code with tests | `/tdd` |
| Review a diff before committing | `/code-review` |
| Hard bug, unclear cause | `/diagnosing-bugs` |
| Sharpen domain terms / record decisions | `/domain-modeling` |
| Module/interface design questions | `/codebase-design` |
| Investigate against primary sources | `/research` |
| Cheap artifact to answer a question | `/prototype` |
| Continue in a fresh session | `/handoff` |
| Triage external issues/PRs | `/triage` |
| Not sure which skill | `/ask-matt` |

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `{{OWNER_REPO}}` (via the `gh` CLI); external PRs are **not** a triage surface. See `.t0-code/issue-tracker.md`.

### Triage labels

The five canonical roles map 1:1 to labels of the same name (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), plus harness label `in-progress`. See `.t0-code/triage-labels.md`.

### Domain docs

{{LAYOUT}} — see `.t0-code/domain.md`.

### Knowledge

`docs/` is an Open Knowledge Format (OKF v0.1) bundle: every concept doc carries YAML frontmatter with a required `type`; `index.md` files give progressive disclosure. Writing under `docs/` means frontmatter + an index entry; `.t0-code/knowledge/okf-check.sh` verifies conformance. See `.t0-code/knowledge.md`.

### Memory

Built into t0-code: observational memory is recorded and recalled automatically across sessions (`/om` shows it). Never scaffold a file-based memory system.
