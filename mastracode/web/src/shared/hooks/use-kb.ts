import { useQuery } from '@tanstack/react-query';

import { useApiConfig } from '../api/config';
import { queryKeys } from '../api/keys';
import type { KbFile, KbTree } from '../api/types';

/**
 * Server-driven KB tree (mirrors `GET /web/kb/tree`). The tree is small (a
 * project's knowledge base), so this is a single request with no pagination —
 * see `kb-routes.ts` for the mount-relative POSIX path shape of `entries`.
 */
export function useKbTree() {
  const { client } = useApiConfig();
  return useQuery<KbTree>({
    queryKey: queryKeys.kbTree(),
    queryFn: () => client.get<KbTree>('/web/kb/tree'),
  });
}

/**
 * Server-driven KB document fetch (mirrors `GET /web/kb/file`). Disabled
 * while `path` is `undefined` so the doc pane can sit idle until a document is
 * selected; the cache is keyed by `path` so switching documents (or following
 * an internal link) yields a distinct, independently-cached entry.
 */
export function useKbFile(path: string | undefined) {
  const { client } = useApiConfig();
  return useQuery<KbFile>({
    queryKey: queryKeys.kbFile(path),
    queryFn: () => client.get<KbFile>(`/web/kb/file?path=${encodeURIComponent(path as string)}`),
    enabled: path !== undefined,
  });
}
