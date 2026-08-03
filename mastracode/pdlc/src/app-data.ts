/**
 * pdlc-studio app-data directory (ticket 17 §B.1).
 *
 * `@mastra/code-sdk`'s `getAppDataDir()` (sdk/src/utils/project.ts) resolves
 * a shared `mastracode` app-data dir unless `MASTRA_APP_DATA_DIR` is already
 * set — and auth.json (sdk/src/auth/storage.ts) and the libSQL threads db
 * (sdk/src/utils/project.ts) both land there. Ticket 13 §11 explicitly
 * rejects PM auth/threads landing in that shared distribution-neutral dir:
 * pdlc-studio gets its own `pdlc-studio` app-data home.
 *
 * `applyPdlcAppDataDir()` runs as a MODULE IMPORT SIDE EFFECT (see the export
 * at the bottom) rather than requiring an explicit call, because it must run
 * before any SDK module reads `getAppDataDir()` — including modules imported
 * transitively by other early imports in `main.ts`. ESM executes imports in
 * declaration order, so importing this module FIRST in `main.ts` (before
 * `@mastra/code-sdk` or anything that re-exports it) guarantees the env var
 * is set before it is ever read. The spawned prebuilt server inherits it by
 * running with `{ ...process.env, ...buildServerEnv(...) }` (see
 * `runStudio()` in `serve.ts`) — by the time that spawn happens,
 * `process.env.MASTRA_APP_DATA_DIR` is already set by this module's import
 * side effect, so the child sees the same value the CLI resolved.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** App name used for the platform app-data directory (replaces `mastracode`). */
const PDLC_APP_NAME = 'pdlc-studio';

/**
 * Resolve the platform app-data directory for pdlc-studio, mirroring
 * `getAppDataDir`'s per-platform mapping (sdk/src/utils/project.ts) with
 * `pdlc-studio` as the app name instead of `mastracode`:
 *   - darwin: `~/Library/Application Support/pdlc-studio`
 *   - win32:  `%APPDATA%/pdlc-studio` (falls back to `~/AppData/Roaming`)
 *   - other:  `$XDG_DATA_HOME/pdlc-studio` (falls back to `~/.local/share`)
 *
 * Pure path computation — no filesystem access — so it stays cheap to call
 * from tests and from `serve.ts`'s env-building seam.
 */
export function resolvePdlcAppDataDir(): string {
  const platform = os.platform();
  let baseDir: string;

  if (platform === 'darwin') {
    baseDir = path.join(os.homedir(), 'Library', 'Application Support');
  } else if (platform === 'win32') {
    baseDir = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  } else {
    baseDir = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  }

  return path.join(baseDir, PDLC_APP_NAME);
}

/**
 * Set `MASTRA_APP_DATA_DIR` to the pdlc-studio app-data dir, creating it if
 * needed — but ONLY when it is not already set. A user-provided value (e.g.
 * `MASTRA_APP_DATA_DIR` set for a custom install layout, or set by the CLI
 * itself before spawning the server, see `serve.ts`) always wins.
 */
export function applyPdlcAppDataDir(): void {
  if (process.env.MASTRA_APP_DATA_DIR) return;
  const dir = resolvePdlcAppDataDir();
  fs.mkdirSync(dir, { recursive: true });
  process.env.MASTRA_APP_DATA_DIR = dir;
}

// Module import side effect — see the file-level doc comment. Must be the
// first import in main.ts so this runs before any SDK module reads
// getAppDataDir().
applyPdlcAppDataDir();
