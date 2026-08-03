# pdlc-studio schema migrations

Ships empty today — schema is frozen at `1` (see
`repo-template/pdlc/schema/types.yaml`). When a schema bump is needed, add a
directory here named `NNN-to-<k>/` (e.g. `001-to-2/`) containing:

- `migrate.md` — printed to the PM before the typed confirmation, and copied
  verbatim into the repo's own `.pdlc/migrations/<NNN-to-k>/migrate.md` once
  applied.
- `rewrite.mjs` — run via `process.execPath` (a subprocess, never
  `import()`ed) to perform the actual repo rewrite for this step.
- an optional `okf-check.mjs` — copied to `.pdlc/okf-check.mjs` when this
  step also ships a new checker.

See `src/migrate.ts` for the full one-commit-per-step, red-abort-restores
mechanics.
