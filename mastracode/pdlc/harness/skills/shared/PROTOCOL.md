# The pdlc protocol

Every pdlc skill opens and writes the bundle the same way. The commit is the transaction; `okf-check` is the gate; git is the only history.

## Session open

The harness's own machinery — `.pdlc/hooks.json`'s `SessionStart` hook running `pdlc-sync.mjs session-init` — already does the pull-rebase, dirty-tree classification, and dirty+green auto-recover commit before the skill ever runs. There is nothing left for a skill to do with raw git: never `reset`, `stash`, or hand-run `git pull`/`git commit` — <!-- main-session-only -->those are denied outright by the pre-tool-use hook.<!-- /main-session-only -->

The skill's own step is:

1. Call `kb_status` first.
2. If it reports `needs-you` with findings, that means the prior session crashed mid-transition or a hand-edit broke conformance. The write order below (see "Write protocol") makes the missing piece computable — e.g. a resolved question with no Decisions line means the append is missing. Propose the repair to the human and get it confirmed; recovery is always additive, never destructive.
3. Once `kb_status` reports clean, proceed with the skill's own work.

## Write protocol

One logical transition = one atomic commit, written in this order so crash recovery stays computable:

1. The transitioning doc itself: append the resolution/result, flip `status:` — same file, one write.
2. The map or index line that gists it (Decisions-so-far bullet, index bullet).
3. Consequent files: graduated questions (create-then-wire — files first, `blocked_by` in a second pass), new Evidence docs, dropped questions.
4. Call `kb_commit`.

## Commit grammar

The agent never authors commit messages — `kb_commit` derives the full message from the staged diff, grammar `pdlc(<scope>): <verb> <type> <id>` (scope and verb are never agent-chosen). <!-- main-session-only -->This makes `git log --grep` the history query for every lifecycle transition; read-only git (`git log`, `git show`) is fine to run directly, only mutating git is denied.<!-- /main-session-only -->

When two status flips are staged at once — e.g. a promote verdict that both adds a Spec and resolves a Discovery — `kb_commit` refuses and asks which one to land first. Pass `intent: "verb:type:id"` (exact format `kb_commit`'s `intent` parameter expects, e.g. `"add:Spec:pricing-page"`) to disambiguate; `intent` selects among the staged docs, it never overrides what the diff actually says. `type` must match the doc's own `type:` frontmatter value exactly, case included (`Spec`, `Discovery`, `Question`, …). Note `id` is always the file's own basename minus `.md` — for a Discovery that means the literal word "discovery" (its entry-file name), never the discovery's slug.

## Merge safety

Status flips are one-line diffs on unique lines. Decisions-so-far and index bullets are end-of-section appends: a both-append conflict keeps both lines — resolve it alone, no human needed. New files never conflict. The only cross-discovery contention is `discoveries/index.md`, append-only.
