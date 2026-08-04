/**
 * pdlc-studio distribution folding for the web surface (ticket 11, mirrors
 * the T0_CODE fold in `src/mastra/index.ts`).
 *
 * `resolvePdlcFold()` is the single owner of the fold: it decides whether
 * pdlc-studio is enabled, resolves the repo root + mounts + harness dir, and
 * assembles both the `createMastraCode`-shaped mount extras (mirroring
 * `buildPdlcCreateOptions`, mastracode/pdlc/src/create-options.ts) and the
 * runtime-config payload injected into the served SPA. Used by both the
 * Mastra entry (prod/dev server) and the Vite dev plugin (dev-only HTML
 * injection), so dev and prod see identical fold behavior.
 *
 * Harness resolution deliberately does NOT use `buildPdlcHarnessConfig()`'s
 * own `import.meta.url`-derived directory — that resolution breaks once
 * `mastra build` bundles this entry into a single file elsewhere on disk.
 * Instead the harness dir is resolved the same way the t0 fold resolves
 * `t0HarnessDir` (env var override + cwd candidates covering both `mastra
 * dev`/`vite` cwds) and passed in explicitly.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PdlcDirtyTreeProcessor } from '../../../pdlc/src/processors/dirty-tree.js';
import { buildPdlcHarnessConfig, PDLC_CONFIG_DIR } from '../../../pdlc/src/config.js';
import { findRepoRoot, resolveMounts, selectMount } from '../../../pdlc/src/mount.js';
import type { Mount } from '../../../pdlc/src/mount.js';
import { assessSkew, bundledCheckerVersion, bundledSchemaVersion } from '../../../pdlc/src/skew.js';
import { buildPdlcSubagents } from '../../../pdlc/src/subagents.js';
import { buildKbTools } from '../../../pdlc/src/tools/kb-tools.js';
import { tryGetCurrentVersion } from '../../../pdlc/src/version.js';
import { isWebAuthEnabled } from './auth.js';

/** `['1','true','yes','on']` idiom shared with T0_CODE (src/mastra/index.ts). */
function isTruthyEnv(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

export interface PdlcRuntimeConfig {
  authEnabled: boolean;
  storagePrefix: 'pdlc';
  pdlc: {
    repoRoot: string;
    mounts: Mount[];
    activeMount: string;
    onboarded: boolean;
    appName: 'pdlc-studio';
    /**
     * Set when `assessSkew` (ticket 19) put this repo in read-only mode.
     * Injected into `window.__MASTRACODE_CONFIG__` for the SPA to read, but
     * as of this ticket nothing in the SPA consumes it yet (no banner, no
     * input disabling) — the fs-layer `readOnly` on `initialState` above is
     * what actually blocks writes; this field is only the wiring for a
     * future UI affordance.
     */
    readOnly?: { reason: string };
  };
}

export interface PdlcFold {
  /** Spread beside `buildT0MountExtras()` into `prepareAgentControllerMount`. */
  mountExtras: {
    configDir: string;
    cwd: string;
    extraSkillPaths: string[];
    extraCommandPaths: string[];
    extraInstructions: string[];
    extraInputProcessors: [PdlcDirtyTreeProcessor];
    subagents: ReturnType<typeof buildPdlcSubagents>;
    initialState: { projectPath: string; readOnlyPaths: string[]; readOnly: boolean };
  };
  /** kb_status / kb_commit / kb_add_product — merged into the entry's single `extraTools` function. */
  kbTools: ReturnType<typeof buildKbTools>;
  /** Injected into the served SPA as `window.__MASTRACODE_CONFIG__`. */
  runtimeConfig: PdlcRuntimeConfig;
}

/**
 * Env override first (prod `serve.ts` always sets it), then a walk up from
 * cwd checking each ancestor for a `pdlc/harness` child — cwd-independent,
 * unlike fixed `../`-candidate lists: `mastra dev` runs the bundled entry
 * with a cwd nested under `src/mastra/`, which the t0-style two-candidate
 * resolution never covered. Any cwd at or below the `mastracode/` dir finds
 * `mastracode/pdlc/harness`.
 */
function resolveHarnessDir(): string {
  const fromEnv = (process.env.PDLC_HARNESS_DIR ?? '').trim();
  if (fromEnv) return fromEnv;
  let dir = process.cwd();
  for (;;) {
    const candidate = resolve(dir, 'pdlc/harness');
    if (existsSync(candidate)) return candidate;
    const sibling = resolve(dir, '../pdlc/harness');
    if (existsSync(sibling)) return sibling;
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(process.cwd(), '../pdlc/harness');
}

/** `<pkg>/harness` → `<pkg>/package.json` version, if it is the pdlc package. */
function readPdlcPackageVersion(harnessDir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(resolve(harnessDir, '../package.json'), 'utf8')) as {
      name?: string;
      version?: string;
    };
    return pkg.name === 'pdlc-studio' && typeof pkg.version === 'string' ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the pdlc-studio fold, or `undefined` when `PDLC_STUDIO` is not
 * truthy. Throws when the fold is enabled but no repo root can be found — a
 * pdlc server without a repo is meaningless (matches the CLI's `main.ts`
 * behavior of exiting with a hint to run inside a value-stream repo).
 */
export async function resolvePdlcFold(): Promise<PdlcFold | undefined> {
  if (!isTruthyEnv(process.env.PDLC_STUDIO)) return undefined;

  const repoRoot = process.env.PDLC_REPO_ROOT ?? findRepoRoot(process.cwd());
  if (!repoRoot) {
    throw new Error(
      'PDLC_STUDIO is set but no value-stream repo was found — set PDLC_REPO_ROOT, or run the web server from inside a pdlc repo (or a repo scaffolded via `pdlc init`).',
    );
  }

  const mounts = await resolveMounts(repoRoot);
  const activeMount = selectMount({ repoRoot, bundles: mounts, cwd: process.cwd(), mountArg: process.env.PDLC_MOUNT });

  const harnessDir = resolveHarnessDir();
  const harnessExists = existsSync(harnessDir);
  if (!harnessExists) {
    console.warn(`[pdlc-studio] harness dir not found at ${harnessDir} — set PDLC_HARNESS_DIR. Running without harness.`);
  }
  const harness = buildPdlcHarnessConfig(harnessDir);

  // Version skew (ticket 19, spec invariant 4) — mirrors buildPdlcCreateOptions
  // exactly. This function does NOT call buildPdlcCreateOptions (see the
  // file-level doc comment), so the same wiring must be applied here too, or
  // the studio surface (the default UX) is left unprotected.
  // The pdlc package's version, anchored to the resolved harness dir
  // (`<pkg>/harness` → `<pkg>/package.json`) — `getCurrentVersion()`'s own
  // `import.meta.url` anchor points into `.mastra/output/` once `mastra
  // build`/`mastra dev` bundles this file, where no package.json exists (it
  // crashed the dev server boot). Falls back to the non-throwing variant;
  // `undefined` makes assessSkew skip only the min_app comparison.
  const appVersion = readPdlcPackageVersion(harnessDir) ?? tryGetCurrentVersion();
  if (appVersion === undefined) {
    console.warn('[pdlc-studio] app version could not be determined — the min_app skew check is skipped for this boot.');
  }
  // Bundled schema/checker versions must also be anchored to the resolved
  // package root, not `import.meta.url` (see appVersion above — the mastra
  // bundle relocates skew.ts into `.mastra/output/`). If even that fails
  // (harness dir missing → no package root), fail SAFE per invariant 4: an
  // app that can't read its own bundled schema must not write into any repo.
  let skew;
  try {
    const pdlcPackageRoot = resolve(harnessDir, '..');
    skew = assessSkew({
      repoRoot,
      appVersion,
      bundledSchemaVersion: bundledSchemaVersion(pdlcPackageRoot),
      bundledCheckerVersion: bundledCheckerVersion(pdlcPackageRoot),
    });
  } catch {
    skew = {
      mode: 'read-only' as const,
      reason:
        'pdlc-studio could not load its own schema for this boot — opening read-only to protect your value stream. Restart pdlc-studio (or set PDLC_HARNESS_DIR) to make changes.',
    };
  }
  const readOnly = skew.mode === 'read-only' ? { reason: skew.reason } : undefined;
  const extraInstructions = readOnly
    ? [...harness.extraInstructions, `This value stream needs a newer pdlc-studio to open for editing — it is read-only right now. ${readOnly.reason}`]
    : harness.extraInstructions;

  // stderr, not stdout: pdlc-fold-print.ts (the out-of-process dev-plugin
  // helper, see vite.config.ts) writes the resolved runtimeConfig as JSON to
  // stdout right after this call resolves. A stdout console.log here would
  // land on the same stream ahead of that JSON and break `JSON.parse` in
  // `resolvePdlcRuntimeConfigSync` — silently, since that parse failure is
  // swallowed and just caches `undefined`.
  console.error(
    `[pdlc-studio] PDLC_STUDIO set — mounting pdlc-studio from ${repoRoot} (mount: ${activeMount === repoRoot ? '.' : activeMount}, config dir ${PDLC_CONFIG_DIR}).`,
  );

  return {
    mountExtras: {
      configDir: PDLC_CONFIG_DIR,
      cwd: repoRoot,
      extraSkillPaths: harness.extraSkillPaths,
      extraCommandPaths: harness.extraCommandPaths,
      extraInstructions,
      extraInputProcessors: [new PdlcDirtyTreeProcessor(repoRoot)],
      // Guarded: buildPdlcSubagents → buildInstructions reads skill/protocol
      // files off disk with no existence check of its own (subagents.ts
      // readSkillBody/readProtocol) — running it against a missing harness
      // dir throws ENOENT and would kill boot. Degrade to no subagents
      // instead, matching buildPdlcHarnessConfig's own existsSync-guarded
      // degradation for the harness dir.
      subagents: harnessExists ? buildPdlcSubagents(harnessDir) : [],
      initialState: {
        projectPath: activeMount,
        readOnlyPaths: readOnly ? [repoRoot] : activeMount === repoRoot ? [] : [repoRoot],
        // Whole-filesystem read-only (ticket 19) — readOnlyPaths alone cannot
        // revoke basePath's own writability (basePath ∪ allowedPaths is
        // always writable, packages/core local-filesystem.ts), so this flag
        // is the actual fs-layer hard guarantee (mastracode/sdk/src/agents/
        // workspace.ts threads it into LocalFilesystem's own readOnly option).
        readOnly: Boolean(readOnly),
      },
    },
    kbTools: buildKbTools({ repoRoot, mount: activeMount, readOnly }),
    runtimeConfig: {
      authEnabled: isWebAuthEnabled(),
      storagePrefix: 'pdlc',
      pdlc: {
        repoRoot,
        mounts,
        activeMount,
        // Semantics (what flips this, first-run flow, etc.) belong to ticket
        // 18's launcher — this is only the env pass-through seam.
        onboarded: isTruthyEnv(process.env.PDLC_ONBOARDED),
        appName: 'pdlc-studio',
        ...(readOnly ? { readOnly } : {}),
      },
    },
  };
}
