/**
 * Bundle discovery and mount selection for pdlc-studio.
 *
 * The mount is decided once, before boot, and is never mutable afterward —
 * see harness/instructions.md and issue 06 §4. `resolveMounts` always prefers
 * the repo's COMMITTED `.pdlc/okf-check.mjs` (dynamic-imported via a file
 * URL) over the copy bundled with this package: the committed checker is the
 * one a joiner actually runs, and is the spec's authoritative source for
 * bundle discovery (spec invariant 4). The bundled copy is only a fallback
 * for repos whose committed checker is missing or fails to load.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { discoverBundles as bundledDiscoverBundles, parseFrontmatter } from '../repo-template/pdlc/okf-check.mjs';

export interface Mount {
  /** Absolute path to the bundle root. */
  path: string;
  kind: 'stream' | 'product';
}

function hasOkfVersion(indexPath: string): boolean {
  if (!existsSync(indexPath)) return false;
  const raw = readFileSync(indexPath, 'utf8');
  const { frontmatter } = parseFrontmatter(raw) as { frontmatter: Record<string, unknown> | null };
  return Boolean(frontmatter && frontmatter.okf_version !== undefined && frontmatter.okf_version !== null && frontmatter.okf_version !== '');
}

/**
 * Walk up from `cwd` looking for a directory that has both a `.pdlc/`
 * subdirectory and a root `index.md` declaring `okf_version` — the value-
 * stream repo root. Returns `null` when no such ancestor exists (outside a
 * pdlc repo entirely).
 */
export function findRepoRoot(cwd: string): string | null {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, '.pdlc')) && hasOkfVersion(join(dir, 'index.md'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

type DiscoverBundlesFn = (root: string) => string[];

/**
 * Discover every bundle root in the repo. Prefers the repo's committed
 * `.pdlc/okf-check.mjs`, dynamic-imported via `pathToFileURL` (never a raw
 * absolute-path import — that would resolve relative to this module, not the
 * target repo); falls back to the bundled copy only if the committed checker
 * is missing or fails to load.
 */
export async function resolveMounts(repoRoot: string): Promise<Mount[]> {
  const committedCheckerPath = join(repoRoot, '.pdlc', 'okf-check.mjs');
  let discover: DiscoverBundlesFn = bundledDiscoverBundles;

  if (existsSync(committedCheckerPath)) {
    try {
      const mod = (await import(pathToFileURL(committedCheckerPath).href)) as {
        discoverBundles?: DiscoverBundlesFn;
      };
      if (typeof mod.discoverBundles === 'function') {
        discover = mod.discoverBundles;
      }
    } catch {
      // Committed checker exists but failed to load — fall back to the
      // bundled copy rather than fail mount resolution outright.
    }
  }

  const bundlePaths = discover(repoRoot);
  return bundlePaths.map(p => {
    const abs = resolve(p);
    return { path: abs, kind: abs === repoRoot ? 'stream' : 'product' } as const;
  });
}

function isPathInsideOrEqual(child: string, parent: string): boolean {
  if (child === parent) return true;
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Strips a `--mount <value>` flag out of `process.argv` (in place — the
 * SDK's `hasHeadlessFlag`/`runMCCli` read `process.argv` directly with
 * `strict:false`, so a stray `--mount products/x` would otherwise become a
 * positional headless prompt) and returns the parsed value, if any.
 *
 * The following argv element is only treated as the mount's value when it is
 * defined and does not start with `-` — otherwise `--mount` was given
 * without a usable value (either it's the last argv element, or the next
 * element is another flag like `-p`/`--continue`). In that case only the
 * bare `--mount` flag is spliced out (the following flag, if any, is left
 * alone for the SDK's own parser) and `undefined` is returned so the caller
 * can fail fast with a clear error instead of silently swallowing the next
 * flag or falling through to `selectMount`'s misleading "not a discovered
 * bundle" message.
 */
export function stripMountFlag(): string | undefined {
  const idx = process.argv.indexOf('--mount');
  if (idx === -1) return undefined;
  const next = process.argv[idx + 1];
  const hasValue = next !== undefined && !next.startsWith('-');
  const removeCount = hasValue ? 2 : 1;
  process.argv.splice(idx, removeCount);
  return hasValue ? next : undefined;
}

/**
 * Strips a bare boolean flag (e.g. `--tui`, `--no-open`) out of `process.argv`
 * in place — same rationale as {@link stripMountFlag}: the SDK's headless
 * parser is `strict:false`, so a stray flag would otherwise become a
 * positional headless prompt. Returns whether the flag was present.
 */
export function stripBooleanFlag(name: string): boolean {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return false;
  process.argv.splice(idx, 1);
  return true;
}

export interface StripValueFlagResult {
  present: boolean;
  /** The flag's value, or `undefined` when the flag was given with no usable value. */
  value?: string;
}

/**
 * Strips a `<name> <value>` flag (e.g. `--port 4711`) out of `process.argv` in
 * place, mirroring {@link stripMountFlag}'s "fail-fast on missing value"
 * shape: the following argv element is only consumed as the value when it is
 * defined and does not start with `-`; otherwise only the bare flag is
 * spliced out (the following flag, if any, is left for the SDK's own parser)
 * and `value` comes back `undefined` so the caller can fail fast with a clear
 * error instead of silently swallowing the next flag.
 */
export function stripValueFlag(name: string): StripValueFlagResult {
  const idx = process.argv.indexOf(name);
  if (idx === -1) return { present: false };
  const next = process.argv[idx + 1];
  const hasValue = next !== undefined && !next.startsWith('-');
  const removeCount = hasValue ? 2 : 1;
  process.argv.splice(idx, removeCount);
  return { present: true, value: hasValue ? next : undefined };
}

export interface SelectMountArgs {
  repoRoot: string;
  bundles: Mount[];
  cwd: string;
  /** Explicit `--mount` value from argv, resolved against repoRoot. */
  mountArg?: string;
}

/**
 * Precedence: explicit `--mount` (must resolve to a discovered bundle) → cwd
 * inside a product bundle → exactly one product bundle → repoRoot.
 */
export function selectMount({ repoRoot, bundles, cwd, mountArg }: SelectMountArgs): string {
  if (mountArg !== undefined) {
    const resolved = resolve(repoRoot, mountArg);
    const match = bundles.find(b => b.path === resolved);
    if (!match) {
      const valid = bundles.map(b => (b.path === repoRoot ? '.' : relative(repoRoot, b.path))).join(', ') || '(none discovered)';
      throw new Error(`--mount "${mountArg}" is not a discovered bundle in this repo. Valid mounts: ${valid}`);
    }
    return match.path;
  }

  const cwdAbs = resolve(cwd);
  const productBundles = bundles.filter(b => b.kind === 'product');

  const containing = productBundles
    .filter(b => isPathInsideOrEqual(cwdAbs, b.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (containing) return containing.path;

  if (productBundles.length === 1) return productBundles[0]!.path;

  return repoRoot;
}
