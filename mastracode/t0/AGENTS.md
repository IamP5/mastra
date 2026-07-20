# mastracode/t0 — agent notes

Private distribution package `t0-code` (bin `t0-code`): mastracode rebranded with a bundled harness. See `README.md` for concepts; the authoritative design decisions live in the t0-code implementation contract (SDK seam `extraSkillPaths`/`extraCommandPaths`/`extraInstructions`, config dir `.t0-code`, Mastra-native workflows, built-in observational memory — never file-based memory).

## Commands

```bash
pnpm --filter ./mastracode/t0 build   # tsup → dist/cli.js
pnpm --filter ./mastracode/t0 check   # tsc --noEmit (strict)
pnpm --filter ./mastracode/t0 test    # vitest, colocated *.test.ts
pnpm --filter ./mastracode/t0 cli     # run the TUI from source via tsx
```

If workspace imports don't resolve, build deps first: `pnpm turbo build --filter ./mastracode/t0`.

## Rules

- `harness/` is a static asset directory shipped alongside `dist/` (package.json `files`); `src/config.ts` resolves it relative to the executing module — keep that invariant if you move files.
- Harness text (skills, commands, instructions, t0-init templates) must never reference file-based memory (`observations.md`, `observe.sh`, "append observations") — observational memory is built into the SDK.
- Repo-side harness paths in skills/commands/templates use `.t0-code/…` (e.g. `.t0-code/issue-tracker.md`, `.t0-code/knowledge/okf-check.sh`), not `.t0-harness/…`.
- Token optimization mode lives in `src/token-opt/` (`types`/`estimate`/`prose`/`stats` core, `filters/` per-command output filters, `processor.ts` the agent hook, `caveman-instruction.ts` the terse-output ruleset). Invariants: filters must never mask failures (error/failure lines are always kept), and wire compression happens only in `processLLMRequest` (transient — session history/TUI/memory keep the originals).
- Keep the SDK diff minimal; distribution-specific behavior belongs in this package.
- No changesets for this package (private) and no docs-site changes.
