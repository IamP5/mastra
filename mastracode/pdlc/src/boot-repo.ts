/**
 * No-repo boot dispatch (ticket 18 §B) — the decision `main.ts`'s
 * `resolveMountOrExit` delegates to when `findRepoRoot` comes up empty.
 * Pulled out as a pure, injectable function (mirrors `serve.ts`'s own
 * injection style) so the dispatch matrix is unit-testable without a real
 * filesystem/TTY/git.
 *
 * On a bare laptop `pdlc` must provision the demo stream FIRST and only boot
 * once it exists on disk — `resolvePdlcFold()` (mastracode/web/src/web/
 * pdlc-fold.ts) throws when no repo is found, so spawning the server ahead of
 * provisioning would crash the boot. There is no repoless server mode and no
 * mid-process remount.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { ProvisionDemoOptions, ProvisionDemoResult } from './demo.js';
import type { StudioConfig } from './studio-config.js';

export interface BootRepoDeps {
  /** Absolute cwd the CLI was invoked from. */
  cwd: string;
  /** Absolute pdlc package root (harness/, and — when shipped — server/, live here). */
  pkgRoot: string;
  /** Whether stdin is a real interactive terminal. */
  isTTY: boolean;
  /**
   * Whether this invocation is a headless run (`pdlc -p ...` / any
   * `hasHeadlessFlag(process.argv)` match). Headless has no browser or
   * terminal to run the wizard's demo-stream consent prompt in, so it must
   * never provision the demo stream itself — even when stdin happens to be
   * a TTY (e.g. `pdlc -p "..."` run directly in a terminal).
   */
  isHeadless: boolean;
  findRepoRoot: (cwd: string) => string | null;
  resolveServerDir: (pkgRoot: string) => string | undefined;
  readStudioConfig: () => StudioConfig;
  recordRepoUsed: (repoRoot: string) => void;
  provisionDemoStream: (opts?: ProvisionDemoOptions) => ProvisionDemoResult;
}

export type BootRepoResult =
  /** A repo was found at cwd (or an ancestor) — the ordinary path, unchanged. */
  | { kind: 'found'; repoRoot: string }
  /** No repo, and either not a TTY or no prebuilt server shipped — keep the existing stderr-exit hint (TUI/headless paths). */
  | { kind: 'no-repo-exit' }
  /** No repo at cwd, but a previously-used repo from `studio.json.lastRepo` is still on disk. */
  | { kind: 'last-repo'; repoRoot: string }
  /** No repo, no usable lastRepo — the demo stream was provisioned (or reused) and is the boot target. */
  | { kind: 'demo'; repoRoot: string; created: boolean };

function isUsableRepo(dir: string): boolean {
  return existsSync(join(dir, '.pdlc'));
}

/**
 * Resolve what to boot when there is no repo at `deps.cwd`. Never invoked
 * when `findRepoRoot(cwd)` already succeeded — that stays the ordinary path
 * in `main.ts`, unchanged (see the file-level doc comment on ordering).
 */
export function resolveNoRepoBoot(deps: BootRepoDeps): BootRepoResult {
  const repoRoot = deps.findRepoRoot(deps.cwd);
  if (repoRoot) return { kind: 'found', repoRoot };

  const serverDir = deps.resolveServerDir(deps.pkgRoot);
  if (!serverDir || !deps.isTTY || deps.isHeadless) {
    // TUI/headless/piped paths: keep the current stderr-exit hint — no
    // repoless server mode, and no browser to run the wizard/demo offer in.
    // `isHeadless` is checked even when isTTY is true — `pdlc -p "..."` run
    // directly in a terminal is still headless and must not provision.
    return { kind: 'no-repo-exit' };
  }

  const config = deps.readStudioConfig();
  if (config.lastRepo && isUsableRepo(config.lastRepo)) {
    return { kind: 'last-repo', repoRoot: config.lastRepo };
  }

  // Provision first, boot second (never spawn the server before the repo
  // exists on disk — resolvePdlcFold() throws on a missing repo).
  const result = deps.provisionDemoStream();
  deps.recordRepoUsed(result.repoRoot);
  return { kind: 'demo', repoRoot: result.repoRoot, created: result.created };
}
