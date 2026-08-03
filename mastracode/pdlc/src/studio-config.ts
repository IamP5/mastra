/**
 * `~/.pdlc/studio.json` — persisted onboarding + repo state for pdlc-studio
 * (ticket 18 §B). Distinct from `~/.pdlc/database.json` (mastracode/sdk
 * project.ts's `configDirName` scope, shared across distributions) — this
 * file is pdlc-studio-only and owns exactly the fields the wizard and the
 * no-repo boot path need:
 *
 *   - `onboarded`: flips true once `POST /web/pdlc/onboarding/complete`
 *     runs (see onboarding-routes.ts). Read into `PDLC_ONBOARDED` by
 *     `serve.ts`'s `buildServerEnv` at boot time — `pdlc-fold.ts` folds it
 *     into `runtimeConfig.pdlc.onboarded`, which gates the wizard client-side.
 *   - `repos`: every value-stream repo root this install has ever booted or
 *     provisioned, most-recent-last.
 *   - `lastRepo`: the repo root `resolveMountOrExit`'s no-repo fallback boots
 *     into on a bare-TTY relaunch outside any repo (ticket 18 §B main.ts).
 *
 * Reads/writes are additive-only: unknown top-level keys already on disk
 * (written by a newer version of this file, or hand-edited) are preserved
 * verbatim through `read()` → mutate → `write()` round trips, mirroring the
 * lenient-parsing convention `runtime-config.ts` documents for the SPA side.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface StudioConfig {
  onboarded: boolean;
  repos: string[];
  lastRepo: string | null;
  /** Preserves any keys this version of the type doesn't know about. */
  [key: string]: unknown;
}

const DEFAULTS: StudioConfig = { onboarded: false, repos: [], lastRepo: null };

/** `~/.pdlc/studio.json` — overridable via `PDLC_STUDIO_CONFIG` for tests. */
export function studioConfigPath(): string {
  return process.env.PDLC_STUDIO_CONFIG ?? join(homedir(), '.pdlc', 'studio.json');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read `studio.json`, defaulting missing/corrupt files to `DEFAULTS`.
 * Malformed JSON is never thrown from here — a wizard mid-write crash must
 * not brick every subsequent `pdlc` invocation.
 */
export function readStudioConfig(path: string = studioConfigPath()): StudioConfig {
  if (!existsSync(path)) return { ...DEFAULTS, repos: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ...DEFAULTS, repos: [] };
  }
  if (!isPlainObject(parsed)) return { ...DEFAULTS, repos: [] };

  const onboarded = typeof parsed.onboarded === 'boolean' ? parsed.onboarded : DEFAULTS.onboarded;
  const repos = Array.isArray(parsed.repos) ? parsed.repos.filter((r): r is string => typeof r === 'string') : [];
  const lastRepo = typeof parsed.lastRepo === 'string' ? parsed.lastRepo : null;

  return { ...parsed, onboarded, repos, lastRepo };
}

/** Atomic write (tmp + rename) — a crash mid-write leaves the prior file intact. */
export function writeStudioConfig(config: StudioConfig, path: string = studioConfigPath()): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${path}.tmp-${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  renameSync(tmpPath, path);
}

/** Read-modify-write helper: preserves unknown keys automatically since `read()` already merges them in. */
export function updateStudioConfig(mutate: (config: StudioConfig) => StudioConfig, path: string = studioConfigPath()): StudioConfig {
  const next = mutate(readStudioConfig(path));
  writeStudioConfig(next, path);
  return next;
}

/** Records `repoRoot` as `lastRepo` and appends it to `repos` (deduped, most-recent-last) — called after any successful boot/provision. */
export function recordRepoUsed(repoRoot: string, path: string = studioConfigPath()): StudioConfig {
  return updateStudioConfig(config => ({
    ...config,
    lastRepo: repoRoot,
    repos: [...config.repos.filter(r => r !== repoRoot), repoRoot],
  }), path);
}

/** Marks onboarding complete — called by `POST /web/pdlc/onboarding/complete`. */
export function markOnboarded(path: string = studioConfigPath()): StudioConfig {
  return updateStudioConfig(config => ({ ...config, onboarded: true }), path);
}
