# Issue tracker: GitHub

Issues and PRDs for this repo live as GitHub issues on `{{OWNER_REPO}}`. Use the `gh` CLI for all operations.

Issues are also the harness's **feature/state tracker**: instead of a local `feature_list.json`, the backlog, scope boundaries, and done-criteria for agent work live in issues (see `AGENTS.md` → Working loop).

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --comments`, filtering comments by `jq` and also fetching labels.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`

Infer the repo from `git remote -v` — `gh` does this automatically when run inside a clone.

## Issue shape for agent work

Issues published by `/to-tickets` follow its template; hand-written issues should match it. An issue is only `ready-for-agent` when its body contains:

- **`## What to build`** — the end-to-end behavior to deliver, in the domain vocabulary of `docs/adr/` (and `CONTEXT.md` once it exists)
- **`## Acceptance criteria`** — a checklist of concrete, verifiable criteria (tests to pass, endpoints to respond, types to compile)
- **`## Blocked by`** — blocking issue references, or "None - can start immediately"

The acceptance criteria define the scope boundary: work that isn't needed to check those boxes belongs in a separate issue.

**Blindspot gate:** label an issue `ready-for-agent` only after a blindspot pass on its body — every acceptance criterion mechanically verifiable, and no architecture-changing unknown left. If a question survives that would change the architecture or the criteria, label `needs-info` and post the questions as a comment instead. (`/spec-loop` applies this gate automatically to the issues it drafts.)

## Dependencies between issues

Use GitHub's **native issue dependencies** — the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>` line at the top of the issue body. An issue is unblocked when every blocker is closed.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo starts treating external PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --comments`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (`gh api` on the sub-issues endpoint). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me` — the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer to the map's Decisions-so-far.
