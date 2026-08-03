/**
 * Pure assembly of the `createMastraCode` config for a resolved mount. This is
 * the whole write-confinement wiring: ticket 01 added `readOnlyPaths` to
 * `MastraCodeState` and enforcement in `getDynamicWorkspace`
 * (mastracode/sdk/src/agents/workspace.ts). `cwd: repoRoot` keys project
 * detection/resourceId/storage on the repo, not the bundle; `initialState`
 * is spread after the SDK's seeded `projectPath: project.rootPath`
 * (mastracode/sdk/src/index.ts), so this `projectPath` override wins.
 */
import { buildPdlcHarnessConfig, PDLC_CONFIG_DIR } from './config.js';
import { PdlcDirtyTreeProcessor } from './processors/dirty-tree.js';
import { assessSkew, bundledCheckerVersion, bundledSchemaVersion } from './skew.js';
import { buildPdlcSubagents } from './subagents.js';
import { buildKbTools } from './tools/kb-tools.js';
import { getCurrentVersion } from './version.js';

export interface BuildPdlcCreateOptionsArgs {
  repoRoot: string;
  /** Absolute path to the resolved mount (either repoRoot or a product bundle). */
  mount: string;
}

/**
 * The git-sync transaction layer (issue 10 / ticket 06) is wired here so
 * both surfaces that call this function — the TUI (`main.ts` `tuiMain`) and
 * headless (`runMCCli(undefined, buildPdlcCreateOptions(...))`) — get
 * `kb_status`/`kb_commit` and the dirty-tree reminder for free.
 *
 * Version skew (ticket 19, spec invariant 4): `assessSkew` reads the repo's
 * COMMITTED schema/checker (never this app's bundled copy in-process). A
 * `read-only` verdict forces `readOnlyPaths: [repoRoot]` AND
 * `readOnly: true` regardless of mount — `readOnlyPaths` alone cannot revoke
 * `basePath`'s own writability (`basePath` ∪ `allowedPaths` is always
 * writable, `packages/core` `local-filesystem.ts`), so the whole-filesystem
 * `readOnly` flag (`mastracode/sdk/src/agents/workspace.ts`,
 * `LocalFilesystem`'s own `readOnly` option) is the actual fs-layer hard
 * guarantee — adds an `extraInstructions` entry explaining why in PM
 * language, and hands `readOnly` to `buildKbTools` so kb_commit/
 * kb_add_product/kb_share refuse instead of writing (kb_status still works).
 */
export function buildPdlcCreateOptions({ repoRoot, mount }: BuildPdlcCreateOptionsArgs) {
  const harness = buildPdlcHarnessConfig();

  const skew = assessSkew({
    repoRoot,
    appVersion: getCurrentVersion(),
    bundledSchemaVersion: bundledSchemaVersion(),
    bundledCheckerVersion: bundledCheckerVersion(),
  });
  const readOnly = skew.mode === 'read-only' ? { reason: skew.reason } : undefined;

  const extraInstructions = readOnly
    ? [...harness.extraInstructions, `This value stream needs a newer pdlc-studio to open for editing — it is read-only right now. ${readOnly.reason}`]
    : harness.extraInstructions;

  return {
    configDir: PDLC_CONFIG_DIR,
    cwd: repoRoot,
    extraSkillPaths: harness.extraSkillPaths,
    extraCommandPaths: harness.extraCommandPaths,
    extraInstructions,
    extraTools: buildKbTools({ repoRoot, mount, readOnly }),
    extraInputProcessors: [new PdlcDirtyTreeProcessor(repoRoot)],
    subagents: buildPdlcSubagents(),
    initialState: {
      projectPath: mount,
      readOnlyPaths: readOnly ? [repoRoot] : mount === repoRoot ? [] : [repoRoot],
      readOnly: Boolean(readOnly),
    },
  };
}
