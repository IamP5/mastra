import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';

import { registerApiRoute } from '@mastra/core/server';
import type { ApiRoute } from '@mastra/core/server';

import { isWithinRoot, realPathWithinRoot } from './fs-routes.js';

/**
 * Server-side knowledge-base browser: serves the markdown tree and file
 * contents of the active session's mount so the web `/kb` route can render
 * them (ticket 12, G1/G2).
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
 * Build the web KB routes as Mastra `apiRoutes`:
 *   - `GET /web/kb/tree`        — the markdown-filtered tree, confined to `root`
 *   - `GET /web/kb/file?path=...` — a single doc's content + mtime
 *
 * `root` is the active session's mount (never the home directory / a default
 * fs-browse root) — callers resolve it from `resolvePdlcFold()`.
 */
export function buildKbRoutes(options: { root: string }): ApiRoute[] {
  const root = resolve(options.root);

  return [
    registerApiRoute('/web/kb/tree', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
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
  ];
}
