import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { registerApiRoute } from '@mastra/core/server';
import type { ApiRoute } from '@mastra/core/server';

import { isWithinRoot, realPathWithinRoot } from './fs-routes.js';

const execFileAsync = promisify(execFile);

/**
 * Server-side knowledge-base browser: serves the markdown tree and file
 * contents of a pdlc-studio mount (repo root or a product) so the web `/kb`
 * route — and the product switcher (ticket 15, G11) — can render whichever
 * mount is currently selected, not only the boot-time active mount.
 *
 * Unlike `fs-routes.ts` (absolute paths, clamped to root), the KB API speaks
 * mount-relative POSIX paths exclusively — both in tree entries and the
 * `path` query param — because the client never needs (and must never leak)
 * absolute filesystem paths for KB documents.
 *
 * Confinement mirrors `fs-routes.ts`'s `resolveProject`: a lexical
 * `isWithinRoot` check runs first and rejects absolute/root-escaping input
 * with 403 before the filesystem is touched at all, then `realPathWithinRoot`
 * catches symlink escapes. `realPathWithinRoot` returns `null` for BOTH a
 * nonexistent path and a symlink escape, so distinguishing 404 from 403
 * requires a lexical `lstat` (does *something* exist at this path, ignoring
 * where a symlink component might lead) alongside it.
 *
 * The `mount` query param selects which mount to serve: it must be either
 * `repoRoot` or the `path` of one of `mounts` (the same allowlist the client
 * renders in `ProductSwitcher`) — any other value 403s before touching the
 * filesystem. Absent, it falls back to `defaultMount` (the boot-time active
 * mount), preserving old-client behavior.
 */

export interface KbTreeEntry {
  name: string;
  /** Mount-relative POSIX path (never absolute). */
  path: string;
  type: 'dir' | 'file';
  /** Present only for `type: 'dir'`. */
  children?: KbTreeEntry[];
}

export interface KbTree {
  /** The confined KB root (absolute filesystem path, informational only). */
  root: string;
  entries: KbTreeEntry[];
}

export interface KbFile {
  /** Mount-relative POSIX path, normalized from the request's `path` query param. */
  path: string;
  content: string;
  /** ISO 8601 last-modified timestamp. */
  mtime: string;
}

/**
 * One discovery's derived frontier/phase state, exactly as shelled out of
 * `deriveDiscoveryState` (`.pdlc/okf-check.mjs frontier --json`). Declared
 * structurally here rather than imported: `okf-check.mjs` is untyped JS and,
 * per the `KbMount` comment above, this file must stay reachable from the
 * stricter `src/web/ui` tsconfig program on its own.
 */
export interface KbDiscovery {
  path: string;
  status: string | null;
  /** null for resolved/abandoned discoveries — phase is only derived for charting|active|parked. */
  phase: string | null;
  frontier: unknown[];
  frontier_exhausted: boolean;
  refresh: unknown;
}

/**
 * Sync layer status, exactly as shelled out of `.pdlc/pdlc-sync.mjs status
 * --json` (`cmdStatus`). `cached` is whatever `.pdlc/local/sync-status.json`
 * last held (or `undefined`/`null` if it doesn't exist yet); `unpushed` is
 * `null` when there is no upstream to compare against.
 */
export interface KbSyncStatus {
  ok: boolean;
  dirty: boolean;
  check: 'red' | 'green';
  findings: unknown[];
  cached: unknown;
  unpushed: number | null;
}

/**
 * Structural subset of `pdlc/src/mount.ts`'s `Mount` (just the `path` this
 * module needs). Declared locally rather than imported: this file's types
 * are reachable from `src/web/ui`'s tsconfig (via `shared/api/types.ts`
 * re-exporting `KbTree`/`KbFile`), and `pdlc/src/mount.ts` itself imports an
 * untyped `.mjs` helper that errors under that stricter program — pulling it
 * in here would break `src/web/ui` type-checking for an edge this file
 * doesn't actually need (`kind`). `Mount[]` values (e.g.
 * `runtimeConfig.pdlc.mounts`) are still assignable here structurally.
 */
export interface KbMount {
  path: string;
}

/** Join path segments with POSIX `/`, regardless of the host platform's separator. */
function toPosixRelative(root: string, absPath: string): string {
  return absPath.slice(root.length + 1).split(sep).join('/');
}

/**
 * Recursively walk `absDir` (confined under `root`) collecting only `.md`
 * files. Dot-entries (`.pdlc`, `.git`, ...) are skipped outright, and any
 * directory with no markdown descendants is pruned rather than emitted empty.
 * Sorted directories-first, then `localeCompare` within each group.
 */
async function buildKbTreeEntries(absDir: string, root: string): Promise<KbTreeEntry[]> {
  const dirents = await readdir(absDir, { withFileTypes: true });
  const entries: KbTreeEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name.startsWith('.')) continue;
    const abs = resolve(absDir, dirent.name);

    if (dirent.isDirectory()) {
      const children = await buildKbTreeEntries(abs, root);
      if (children.length === 0) continue; // prune: no markdown descendants
      entries.push({ name: dirent.name, path: toPosixRelative(root, abs), type: 'dir', children });
    } else if (dirent.isFile() && dirent.name.endsWith('.md')) {
      entries.push({ name: dirent.name, path: toPosixRelative(root, abs), type: 'file' });
    }
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

/**
 * Resolve a mount-relative `path` query param to a real, confined absolute
 * path. Returns a discriminated result rather than throwing so the route
 * handler can map each outcome to the right HTTP status.
 */
async function resolveKbPath(
  root: string,
  relPath: string,
): Promise<{ ok: true; real: string } | { ok: false; status: 403 | 404; error: string }> {
  if (isAbsolute(relPath)) {
    return { ok: false, status: 403, error: 'Path must be a mount-relative path' };
  }
  const candidate = resolve(root, relPath);
  if (!isWithinRoot(candidate, root)) {
    return { ok: false, status: 403, error: 'Path is outside the KB root' };
  }

  // Enforce the same visibility rules as the tree endpoint (buildKbTreeEntries)
  // BEFORE the filesystem is touched: dot-segments and non-.md files are
  // invisible in `/web/kb/tree`, so the file endpoint must 404 — not 403 — on
  // them too, or it would reveal (by status code) that hidden entries exist.
  // `..`/absolute escapes are already ruled out above, so a leading `.`
  // segment here is a hidden entry, not a traversal attempt.
  const segments = relPath.split('/');
  const hasDotSegment = segments.some(segment => segment.startsWith('.'));
  const lastSegment = segments[segments.length - 1] ?? '';
  if (hasDotSegment || !lastSegment.endsWith('.md')) {
    return { ok: false, status: 404, error: 'Not found' };
  }

  const real = await realPathWithinRoot(candidate, root);
  if (real) return { ok: true, real };

  // realPathWithinRoot returns null for BOTH a nonexistent path and a symlink
  // escape — the lexical isWithinRoot check above already ruled out plain
  // `..`/absolute escapes, so what's left is: nothing exists there (404), or
  // something exists lexically but resolves outside the root (403).
  const existsLexically = await lstat(candidate)
    .then(() => true)
    .catch(() => false);
  return existsLexically
    ? { ok: false, status: 403, error: 'Path is outside the KB root' }
    : { ok: false, status: 404, error: 'Not found' };
}

/**
 * Validate the `mount` query param against the mount allowlist (`repoRoot`
 * plus every `mounts[].path` — the same universe `ProductSwitcher` renders)
 * and fall back to `defaultMount` when absent. Returns `undefined` for any
 * value not in the allowlist so the caller can 403 before touching the
 * filesystem — this must run before the (memoized) realpath resolution, not
 * after, or an attacker-supplied mount could get realpath'd regardless of
 * whether it's ever allowed to be served.
 */
function resolveMountParam(
  mountParam: string | undefined,
  { repoRoot, mounts, defaultMount }: { repoRoot: string; mounts: KbMount[]; defaultMount: string },
): string | undefined {
  if (mountParam === undefined) return defaultMount;
  return mountParam === repoRoot || mounts.some(mount => mount.path === mountParam) ? mountParam : undefined;
}

/**
 * Build the web KB routes as Mastra `apiRoutes`:
 *   - `GET /web/kb/tree?mount=...`        — the markdown-filtered tree, confined to `mount`
 *   - `GET /web/kb/file?mount=...&path=...` — a single doc's content + mtime
 *
 * `mount` is optional and must be one of `repoRoot`/`mounts[].path` (the pdlc
 * mount universe — `runtimeConfig.pdlc`); an unrecognized value 403s, and an
 * absent one falls back to `defaultMount` (the boot-time active mount),
 * preserving old-client behavior. This lets the product switcher (ticket 15)
 * scope the KB browser to whichever product is currently selected instead of
 * being pinned to the mount the server booted with.
 */
export function buildKbRoutes(options: { repoRoot: string; mounts: KbMount[]; defaultMount: string }): ApiRoute[] {
  const { repoRoot, mounts, defaultMount } = options;

  // Resolve each mount through symlinks once (memoized per mount) so every
  // confinement check downstream compares real paths — same intent as
  // `listDirectory`'s `resolvedRoot` in fs-routes.ts. Without this, a root
  // that is itself reached through a symlink (e.g. macOS's `/var` ->
  // `/private/var`) makes every later `isWithinRoot`/`realPathWithinRoot`
  // comparison against a realpath'd candidate fail spuriously, since the
  // candidate's real path and the unresolved root no longer share a prefix.
  //
  // This uses `realpath` directly rather than `realPathWithinRoot(root, root)`:
  // the latter's containment check compares the *resolved* candidate against
  // the *unresolved* root, which — for this exact symlinked-root case — never
  // matches (there's nothing to "contain": root is trivially within itself
  // regardless of symlinks), so it would always fall through to the
  // unresolved fallback and silently reproduce the bug this fix exists to
  // close.
  const realRootByMount = new Map<string, Promise<string>>();
  function resolveRealRoot(configuredMount: string): Promise<string> {
    const cached = realRootByMount.get(configuredMount);
    if (cached) return cached;
    const configuredRoot = resolve(configuredMount);
    const resolved = realpath(configuredRoot).catch(() => configuredRoot);
    realRootByMount.set(configuredMount, resolved);
    return resolved;
  }

  function resolveRoot(mountParam: string | undefined): { ok: true; root: Promise<string> } | { ok: false } {
    const mount = resolveMountParam(mountParam, { repoRoot, mounts, defaultMount });
    if (mount === undefined) return { ok: false };
    return { ok: true, root: resolveRealRoot(mount) };
  }

  // Discoveries/sync shell the repo's own COMMITTED `.pdlc` scripts (never a
  // bundled copy — spec invariant 4: the repo checker is authoritative) with
  // `cwd: repoRoot`, since both scripts use `process.cwd()` as their root and
  // load sibling modules (okf-check.mjs) relative to themselves. The `mount`
  // query param is validated against the same allowlist as tree/file
  // (`resolveMountParam`) BEFORE it ever reaches `--scope`/`execFile` args —
  // client input must never flow into execFile args unvalidated. Unlike
  // `resolveRoot` above, this deliberately does NOT realpath the mount: the
  // scope passed to the scripts must match `repoRoot`-relative paths the way
  // the scripts themselves compute them, and comparing against the
  // *configured* (pre-realpath) `repoRoot` is what makes `mount === repoRoot`
  // correctly omit `--scope` for the repo-root case.
  function resolveScope(mountParam: string | undefined): { ok: true; scope: string | undefined } | { ok: false } {
    const mount = resolveMountParam(mountParam, { repoRoot, mounts, defaultMount });
    if (mount === undefined) return { ok: false };
    return { ok: true, scope: mount === repoRoot ? undefined : relative(repoRoot, mount) };
  }

  const PDLC_SCRIPT_TIMEOUT_MS = 10_000;

  /**
   * Shell `node <scriptRelPath> ...args` with `cwd: repoRoot`, parsing stdout
   * as JSON. Fail-soft by design (this backs a poll loop the sidebar hits
   * every 30s):
   *   - script file missing entirely (repo not bootstrapped) -> `{ ok: true, missing: true }`
   *   - script exits non-zero, times out, or emits non-JSON stdout -> `{ ok: false, error }`
   */
  async function runPdlcScript(
    scriptRelPath: string,
    args: string[],
  ): Promise<{ ok: true; missing: true } | { ok: true; missing: false; json: unknown } | { ok: false; error: string }> {
    const scriptAbsPath = join(repoRoot, scriptRelPath);
    if (!existsSync(scriptAbsPath)) return { ok: true, missing: true };

    try {
      const { stdout } = await execFileAsync(process.execPath, [scriptAbsPath, ...args], {
        cwd: repoRoot,
        timeout: PDLC_SCRIPT_TIMEOUT_MS,
      });
      try {
        return { ok: true, missing: false, json: JSON.parse(stdout) };
      } catch {
        return { ok: false, error: `${scriptRelPath}: produced non-JSON output` };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `${scriptRelPath}: ${message}` };
    }
  }

  return [
    registerApiRoute('/web/kb/tree', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
        const resolvedMount = resolveRoot(c.req.query('mount'));
        if (!resolvedMount.ok) return c.json({ error: 'Unknown mount' }, 403);
        const root = await resolvedMount.root;
        try {
          const entries = await buildKbTreeEntries(root, root);
          const tree: KbTree = { root, entries };
          return c.json(tree);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return c.json({ error: message }, 500);
        }
      },
    }),
    registerApiRoute('/web/kb/file', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
        const resolvedMount = resolveRoot(c.req.query('mount'));
        if (!resolvedMount.ok) return c.json({ error: 'Unknown mount' }, 403);
        const root = await resolvedMount.root;
        const relPath = c.req.query('path');
        if (!relPath) return c.json({ error: 'Missing required query param: path' }, 400);

        const resolved = await resolveKbPath(root, relPath);
        if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

        try {
          const [content, info] = await Promise.all([readFile(resolved.real, 'utf8'), stat(resolved.real)]);
          const file: KbFile = { path: toPosixRelative(root, resolved.real), content, mtime: info.mtime.toISOString() };
          return c.json(file);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return c.json({ error: message }, 500);
        }
      },
    }),
    registerApiRoute('/web/kb/discoveries', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
        const resolvedScope = resolveScope(c.req.query('mount'));
        if (!resolvedScope.ok) return c.json({ error: 'Unknown mount' }, 403);
        const { scope } = resolvedScope;

        const result = await runPdlcScript('.pdlc/okf-check.mjs', [
          'frontier',
          '--json',
          ...(scope ? ['--scope', scope] : []),
        ]);
        if (!result.ok) return c.json({ error: result.error }, 500);
        if (result.missing) return c.json([] satisfies KbDiscovery[]);
        return c.json(result.json);
      },
    }),
    registerApiRoute('/web/kb/sync', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
        const resolvedScope = resolveScope(c.req.query('mount'));
        if (!resolvedScope.ok) return c.json({ error: 'Unknown mount' }, 403);
        const { scope } = resolvedScope;

        const result = await runPdlcScript('.pdlc/pdlc-sync.mjs', ['status', '--json', ...(scope ? ['--scope', scope] : [])]);
        if (!result.ok) return c.json({ error: result.error }, 500);
        if (result.missing) return c.json(null);
        return c.json(result.json);
      },
    }),
  ];
}
