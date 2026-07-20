# t0-code

A custom coding-agent distribution built on the Mastra Code SDK (`@mastra/code-sdk`) and TUI (`mastracode/tui`). It is mastracode with an opinionated outer harness baked in: issue-driven working loop on GitHub Issues, an OKF knowledge-bundle convention for `docs/`, a vendored engineering skill set, and Mastra-native multi-agent workflows — adapted from the jd-monorepo t0-harness.

Private package (`"private": true`), npm name `t0-code`, bin `t0-code`.

## Boot

```bash
pnpm --filter ./mastracode/t0 build
node mastracode/t0/dist/cli.js        # or: pnpm --filter ./mastracode/t0 cli (tsx dev mode)
```

`src/main.ts` mirrors the mastracode TUI entry point: `createMastraCode({ configDir: '.t0-code', extraSkillPaths, extraCommandPaths, extraInstructions, extraTools: { t0_workflow, t0_token_mode }, extraInputProcessors: [new TokenOptProcessor()] })` then `new MastraTUI({ appName: 't0-code', ... })` — the custom appName renders the neutral `◆ t0-code v<version>` banner. The SDK seam it rides on: `extraInputProcessors` (appends processors after the built-ins) and the `tokenOptLevel` session-state key. Headless runs (`t0-code -p "..."` etc.) go through the stock mastracode headless CLI **with** the t0 extras passed as `runMCCli` config overrides — same `.t0-code` config dir, harness skills and instructions, `t0_workflow`/`t0_token_mode` tools, token-opt processor, and `T0_TOKEN_OPT`/`MASTRACODE_MODEL_ID`/`MASTRACODE_YOLO` env seeding as the TUI. Slash commands (`harness/commands/`) are TUI-only: headless prompts are sent verbatim with no command expansion, so in `-p` runs use env toggles (e.g. `T0_TOKEN_OPT`) or plain prompts that invoke the tools instead of `/token-opt` etc. The TUI-only env kill-switches (`MASTRACODE_DISABLE_MCP/HOOKS/MEMORY/UNIX_SOCKET_PUBSUB`, `MASTRA_THEME`) apply only to the interactive path, as in mastracode.

Bundled harness assets live in `harness/` (shipped next to `dist/`, resolved at runtime by `src/config.ts`):

- `harness/skills/` → seeded into the agent's skill paths
- `harness/commands/` → extra slash commands
- `harness/instructions.md` → the harness protocol, injected into every system prompt

## Config directory: `.t0-code`

t0-code uses `.t0-code/` wherever mastracode uses `.mastracode/` (project and `$HOME`): `mcp.json`, `hooks.json`, `commands/`, `skills/`, `plugins/`, `database.json`. In onboarded target repos `.t0-code/` additionally holds the harness config docs written by `/t0-init`:

- `issue-tracker.md` — GitHub Issues conventions, agent-ready issue shape, wayfinding operations
- `triage-labels.md` — the triage + `wayfinder:*` label vocabulary
- `domain.md` — how skills consume `CONTEXT.md` and `docs/adr/`
- `knowledge.md` — `docs/` as an OKF v0.1 bundle (authoring + consumption rules)
- `knowledge/okf-check.sh` — OKF conformance gate (run by the repo's `./init.sh`)

Global app data (settings.json, auth.json, mastra.db) is shared with mastracode under the `mastracode` app-data dir (`$MASTRA_APP_DATA_DIR` to override).

## Onboarding a repo: `/t0-init`

Run `/t0-init` once per target repo. One pass: explore the repo → confirm decisions → create triage + wayfinder labels via `gh` → write the `.t0-code/` config docs from templates → make `docs/` an OKF v0.1 bundle (frontmatter stamping, index files, okf-check.sh) → write `AGENTS.md` + `init.sh` → validate. Re-run to repair or upgrade. There is deliberately **no memory setup step** — see Memory below.

## Skills

Shipped in `harness/skills/` (adapted from mattpocock/skills + the jd-monorepo t0-harness):

- **Lifecycle**: `wayfinder`, `grilling`, `grill-me`, `grill-with-docs`, `to-spec`, `to-tickets`, `implement`, `tdd`, `code-review`, `triage`
- **Loop adapters**: `spec-loop` (adversarial panel grilling, one end checkpoint, `NO GRILLING TICKETS`), `work-tickets` (one issue per firing, `QUEUE EMPTY`)
- **Reference layers**: `domain-modeling`, `codebase-design`, `writing-great-skills`
- **Utilities**: `research`, `prototype`, `handoff`, `diagnosing-bugs`, `ask-matt` (the router — start there when unsure)
- **Setup**: `t0-init` (replaces jd's `setup-agent-harness`)

## Workflows

Three Mastra-native workflows (`src/workflows/`, built with `createWorkflow`/`createStep`) port the jd `.claude/workflows` orchestrations. They run through the `t0_workflow` tool and are fronted by thin slash commands in `harness/commands/`:

| Command | Workflow | What it does |
|---|---|---|
| `/implement-tickets` | `implement-tickets` | Drain the `ready-for-agent` queue AFK: planner → (parallel) implementers → integrator → live test → adversarial review/fix loop → verify gate → close with evidence. Never creates issues. Signals: `QUEUE DRAINED`, `QUEUE EMPTY`, `BASELINE RED`, `ESCALATED`, `CLOSE FAILED`, `DRY RUN`. |
| `/wayfinder-grilling <map>` | `wayfinder-grilling` | Grill a map's `wayfinder:grilling` tickets with a lensed panel + advocate + split-context refuters; returns a **ratification packet** the invoking session presents to the human (only tracker write: the claim). Signals: `RATIFICATION PACKET READY`, `NO GRILLING TICKETS`. |
| `/wayfinder-research <map>` | `wayfinder-research` | Fully resolve a map's `wayfinder:research` tickets AFK: parallel primary-source research, split-context skeptics, OKF research doc + commit, close with evidence, map update + fog graduation. Signals: `RESOLVED`, `NO RESEARCH TICKETS`. |

Model tiers (opus/sonnet/haiku) are overridable via `T0_MODEL_<TIER>` env vars.

## Deviations from the jd originals

- The `implement-tickets` workflow has no token-budget guard, so the `BUDGET EXHAUSTED` signal never fires — the drain is capped by `maxTickets` and escalations only.
- The workflow runner accepts `effort` for call-site parity with the jd orchestrations but does not yet map it to a provider reasoning parameter, so 'low' effort stages run at default effort.

## Token optimization mode

A runtime-toggleable mode that reduces LLM input AND output tokens — our own TypeScript reimplementation of the ideas in Caveman (terse output ruleset + deterministic prose compressor) and RTK (per-command output filters, never-worse guard, truncation caps, chars/4 estimation). Lives in `src/token-opt/`.

- **Input side** (`TokenOptProcessor.processLLMRequest`, wired via the SDK's `extraInputProcessors` seam): transiently rewrites the outgoing wire prompt — per-command filters compress `execute_command` results (git status/diff/log, vitest/jest, tsc/eslint, log dedupe), stale tool results get aged out with hard token caps (staleness advances in coarse batches so provider prompt caches are invalidated at most once per batch, and fresh results are never touched), and a never-worse guard ensures filtering can only shrink text. The rewrite touches only what is sent to the model on that call: **session history, TUI, and memory keep the originals**, so nothing is ever lost.
- **Output side** (`processInputStep`): injects a terse-output ("caveman-speak") system instruction per step so replies are compressed at the source. The deterministic prose compressor (`src/token-opt/prose.ts`) is implemented and tested but **not yet wired** into any message path — the active output-side reduction is the terse instruction only.
- **Levels**: `off` (default), `on`, `ultra` (harder compression, sooner aging, maximally terse) — stored in the `tokenOptLevel` session-state key, flipped at runtime by the `t0_token_mode` tool (slash command `/token-opt on|ultra|off|status`), seeded at boot from `T0_TOKEN_OPT=on|ultra`.
- **Scope**: TUI and headless. Headless runs (`t0-code -p "..."`) load the same processor and `t0_token_mode` tool via `runMCCli` config overrides, so `T0_TOKEN_OPT=on t0-code -p "..."` compresses exactly like the TUI. Headless runs start a fresh session and have no slash-command expansion (`/token-opt` is TUI-only), so the env var — or a prompt asking to enable token optimization, which the model fulfills via `t0_token_mode` — is the toggle there.
- **Savings**: `/token-opt status` reports accumulated savings, always labelled **inferred (chars/4 estimate)** — only provider usage fields are verified counts.

## Memory

Observational memory is **built into t0-code** — the SDK's default memory wiring observes sessions and recalls across them automatically; the `/om` command inspects and manages it. Unlike the file-based jd t0-harness, there is no `observations.md`/`reflections.md`, no `observe.sh`, and no memory hooks — and `/t0-init` never scaffolds them. Harness text treats memory as automatic: durable conventions go to AGENTS.md/ADRs, work state to GitHub issues.

## Package layout

```
mastracode/t0/
├── src/
│   ├── main.ts             TUI entry point (bin: t0-code)
│   ├── config.ts           resolves bundled harness assets → extra* config
│   ├── token-opt/          token optimization mode (processor, filters, prose, stats)
│   ├── tools/              t0_workflow + t0_token_mode tools
│   └── workflows/          implement-tickets / wayfinder-grilling / wayfinder-research
└── harness/
    ├── instructions.md     always-on harness protocol (every system prompt)
    ├── commands/           /implement-tickets /wayfinder-grilling /wayfinder-research /token-opt
    └── skills/             the skill set, incl. t0-init + its templates
```
