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
import { buildPdlcSubagents } from './subagents.js';
import { buildKbTools } from './tools/kb-tools.js';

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
 */
export function buildPdlcCreateOptions({ repoRoot, mount }: BuildPdlcCreateOptionsArgs) {
  const harness = buildPdlcHarnessConfig();

  return {
    configDir: PDLC_CONFIG_DIR,
    cwd: repoRoot,
    extraSkillPaths: harness.extraSkillPaths,
    extraCommandPaths: harness.extraCommandPaths,
    extraInstructions: harness.extraInstructions,
    extraTools: buildKbTools({ repoRoot, mount }),
    extraInputProcessors: [new PdlcDirtyTreeProcessor(repoRoot)],
    subagents: buildPdlcSubagents(),
    initialState: {
      projectPath: mount,
      readOnlyPaths: mount === repoRoot ? [] : [repoRoot],
    },
  };
}
