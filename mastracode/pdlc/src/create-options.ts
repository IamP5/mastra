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

export interface BuildPdlcCreateOptionsArgs {
  repoRoot: string;
  /** Absolute path to the resolved mount (either repoRoot or a product bundle). */
  mount: string;
}

export function buildPdlcCreateOptions({ repoRoot, mount }: BuildPdlcCreateOptionsArgs) {
  const harness = buildPdlcHarnessConfig();

  return {
    configDir: PDLC_CONFIG_DIR,
    cwd: repoRoot,
    extraSkillPaths: harness.extraSkillPaths,
    extraCommandPaths: harness.extraCommandPaths,
    extraInstructions: harness.extraInstructions,
    initialState: {
      projectPath: mount,
      readOnlyPaths: mount === repoRoot ? [] : [repoRoot],
    },
  };
}
