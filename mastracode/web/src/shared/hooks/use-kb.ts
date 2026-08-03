import { useQuery } from '@tanstack/react-query';

import { useApiConfig } from '../api/config';
import { queryKeys } from '../api/keys';
import type { KbFile, KbTree } from '../api/types';

/**
 * Pure URL builders (ticket 15, product switcher) — split out from the hooks
 * below so the mount-scoping behavior is testable without rendering through
 * `useApiConfig`/`useQuery` (this environment's jsdom render suites hit a
 * pre-existing, unrelated `TooltipProvider` defect — see ticket 15's note).
 */
export function kbTreeUrl(mount: string | undefined): string {
  return `/web/kb/tree${mount ? `?mount=${encodeURIComponent(mount)}` : ''}`;
}

export function kbFileUrl(mount: string | undefined, path: string): string {
  const params = new URLSearchParams({ path });
  if (mount) params.set('mount', mount);
  return `/web/kb/file?${params.toString()}`;
}

/**
 * Server-driven KB tree (mirrors `GET /web/kb/tree`). The tree is small (a
 * project's knowledge base), so this is a single request with no pagination —
 * see `kb-routes.ts` for the mount-relative POSIX path shape of `entries`.
 *
 * `mount` (ticket 15, product switcher) is an absolute mount path — the repo
 * root or a product — from the pdlc mount allowlist; omitted, the server
 * falls back to its boot-time default. Included in the query key so
 * switching the selected product yields a distinct cache entry and refetches
 * automatically, with no manual invalidation required of callers.
 */
export function useKbTree(mount?: string) {
  const { client } = useApiConfig();
  return useQuery<KbTree>({
    queryKey: queryKeys.kbTree(mount),
    queryFn: () => client.get<KbTree>(kbTreeUrl(mount)),
  });
}

/**
 * Server-driven KB document fetch (mirrors `GET /web/kb/file`). Disabled
 * while `path` is `undefined` so the doc pane can sit idle until a document is
 * selected; the cache is keyed by `(mount, path)` so switching documents (or
 * following an internal link) — or switching the selected product (ticket
 * 15) — yields a distinct, independently-cached entry.
 */
export function useKbFile(mount: string | undefined, path: string | undefined) {
  const { client } = useApiConfig();
  return useQuery<KbFile>({
    queryKey: queryKeys.kbFile(mount, path),
    queryFn: () => client.get<KbFile>(kbFileUrl(mount, path as string)),
    enabled: path !== undefined,
  });
}
