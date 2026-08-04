/**
 * Version-skew assessment (ticket 19). `assessSkew` decides whether the app
 * currently opening a value-stream repo can safely write into it — the full
 * matrix described in spec invariant 4 ("read-only on unknown-newer schema").
 *
 * The repo's COMMITTED files are the authority, never this app's bundled
 * copies: `.pdlc/schema/types.yaml` is read and parsed with the same
 * dependency-free `parseYamlSubset` the checker itself uses, and
 * `.pdlc/okf-check.mjs`'s `CHECKER_VERSION` is read by regex on the file
 * text — never `import()`ed in-process (mirrors `join.ts`'s
 * `runCheckerGate`/`verifyJoinedRepo` rationale: the repo's own copy is what
 * a human actually runs).
 *
 * `bundledSchemaVersion()` is lifted from `join.ts` (same implementation,
 * same rationale) so both call sites share one reader instead of drifting.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));

const CHECKER_VERSION_RE = /export const CHECKER_VERSION\s*=\s*['"]([^'"]+)['"]/;

export type SkewMode = 'ok' | 'read-only' | 'checker-update-available' | 'migration-available';

export interface SkewResult {
  mode: SkewMode;
  /** PM-language explanation — never git/YAML/schema-internals vocabulary beyond a bare version number. */
  reason: string;
}

export interface AssessSkewArgs {
  repoRoot: string;
  /**
   * The running app's semver. `undefined` means the version genuinely could
   * not be determined (bundled contexts with no package.json anchor, see
   * `tryGetCurrentVersion`) — the `min_app` comparison is skipped rather than
   * inventing a version that would either false-lock the repo (too low) or
   * silently defeat the gate (too high). Schema/checker comparisons still
   * apply, so invariant 4's schema-based protection is unaffected.
   */
  appVersion: string | undefined;
  bundledSchemaVersion: number;
  bundledCheckerVersion: string;
}

/**
 * A ~10-line dependency-free semver comparator: returns -1/0/1. Only the
 * three numeric segments are compared (pre-release/build metadata is
 * ignored) — sufficient for the app-version/min_app/checker-version
 * comparisons this module needs; an unparseable string sorts as 0.0.0.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i]! < pb[i]! ? -1 : 1;
  }
  return 0;
}

/**
 * Reads this package's bundled `.pdlc/schema/types.yaml` `schema_version`.
 *
 * `packageRoot` overrides the `import.meta.url`-derived template location for
 * callers whose bundler relocated this module away from the package layout
 * (the web fold under `mastra build` lands in `.mastra/output/`, where the
 * pdlc package is not an ancestor at all) — same escape hatch pattern as
 * `buildPdlcHarnessConfig(harnessDir)`.
 */
export function bundledSchemaVersion(packageRoot?: string): number {
  const templateDir = packageRoot ? path.join(packageRoot, 'repo-template') : repoTemplateDir;
  const raw = fs.readFileSync(path.join(templateDir, 'pdlc', 'schema', 'types.yaml'), 'utf8');
  const parsed = parseYamlSubset(raw) as { schema_version?: string | number };
  return Number(parsed.schema_version);
}

/** Reads this package's bundled `.pdlc/okf-check.mjs` `CHECKER_VERSION` by regex (never imported in-process). `packageRoot`: see `bundledSchemaVersion`. */
export function bundledCheckerVersion(packageRoot?: string): string {
  const templateDir = packageRoot ? path.join(packageRoot, 'repo-template') : repoTemplateDir;
  const raw = fs.readFileSync(path.join(templateDir, 'pdlc', 'okf-check.mjs'), 'utf8');
  const m = CHECKER_VERSION_RE.exec(raw);
  return m ? m[1]! : '0.0.0';
}

interface RepoSchema {
  schemaVersion: number;
  minApp: string;
}

/** Reads the repo's COMMITTED `.pdlc/schema/types.yaml` — `null` when unreadable/unparseable (treated as newer, i.e. read-only). */
function readRepoSchema(repoRoot: string): RepoSchema | null {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
    const parsed = parseYamlSubset(raw) as { schema_version?: string | number; min_app?: string };
    const schemaVersion = Number(parsed.schema_version);
    const minApp = String(parsed.min_app ?? '').trim();
    if (!Number.isFinite(schemaVersion) || minApp === '') return null;
    return { schemaVersion, minApp };
  } catch {
    return null;
  }
}

/** Reads the repo's COMMITTED `.pdlc/okf-check.mjs` `CHECKER_VERSION` by regex — `null` when unreadable. */
function readRepoCheckerVersion(repoRoot: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(repoRoot, '.pdlc', 'okf-check.mjs'), 'utf8');
    const m = CHECKER_VERSION_RE.exec(raw);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/**
 * Assesses whether the app can safely write into `repoRoot`. Precedence
 * (first match wins):
 *  1. types.yaml unreadable/unparseable, repo schema newer than bundled, or
 *     repo `min_app` newer than this app → `read-only` (write confinement).
 *  2. repo's committed checker older than the bundled one → `checker-update-available`.
 *  3. repo schema older than bundled → `migration-available`.
 *  4. otherwise → `ok`.
 */
export function assessSkew({ repoRoot, appVersion, bundledSchemaVersion: bundledSchema, bundledCheckerVersion: bundledChecker }: AssessSkewArgs): SkewResult {
  const repo = readRepoSchema(repoRoot);
  if (!repo) {
    return {
      mode: 'read-only',
      reason:
        "This value stream's schema couldn't be read — treating it as newer than this pdlc-studio understands, to be safe. Update pdlc-studio and try again.",
    };
  }

  if (repo.schemaVersion > bundledSchema) {
    return {
      mode: 'read-only',
      reason: `This value stream uses a newer schema (v${repo.schemaVersion}) than this pdlc-studio understands (v${bundledSchema}) — opening read-only. Update pdlc-studio to make changes.`,
    };
  }

  if (appVersion !== undefined && compareSemver(repo.minApp, appVersion) > 0) {
    return {
      mode: 'read-only',
      reason: `This value stream needs pdlc-studio v${repo.minApp} or newer (this is v${appVersion}) — opening read-only. Update pdlc-studio to make changes.`,
    };
  }

  const repoChecker = readRepoCheckerVersion(repoRoot);
  if (repoChecker !== null && compareSemver(repoChecker, bundledChecker) < 0) {
    return {
      mode: 'checker-update-available',
      reason: `A newer checker is available for this value stream (v${bundledChecker}, currently v${repoChecker}) — run "pdlc doctor" to update it.`,
    };
  }

  if (repo.schemaVersion < bundledSchema) {
    return {
      mode: 'migration-available',
      reason: `This value stream can be migrated from schema v${repo.schemaVersion} to v${bundledSchema} — run "pdlc migrate" when you're ready.`,
    };
  }

  return { mode: 'ok', reason: 'Everything is up to date.' };
}
