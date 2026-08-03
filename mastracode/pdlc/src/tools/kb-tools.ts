/**
 * `buildKbTools({ repoRoot, mount })` — the factory wired into
 * `buildPdlcCreateOptions`'s `extraTools`. A factory, not a module-level
 * singleton: the mount is resolved once, pre-boot, in `src/main.ts`, and
 * never mutates afterward — these tools close over the already-resolved
 * paths rather than fishing `projectPath` out of controller state.
 */
import { buildKbAddProductTool } from './kb-add-product-tool.js';
import { buildKbCommitTool } from './kb-commit-tool.js';
import { buildKbShareTool } from './kb-share-tool.js';
import { buildKbStatusTool } from './kb-status-tool.js';
import type { KbToolPaths } from './kb-shared.js';

export function buildKbTools({ repoRoot, mount }: KbToolPaths) {
  const kb_status = buildKbStatusTool({ repoRoot, mount });
  const kb_commit = buildKbCommitTool({ repoRoot, mount });
  const kb_add_product = buildKbAddProductTool({ repoRoot, mount });
  const kb_share = buildKbShareTool({ repoRoot, mount });
  return { kb_status, kb_commit, kb_add_product, kb_share };
}
