import { waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../../../../e2e/web-ui/msw-server';
import { TEST_BASE_URL, renderHookWithProviders } from '../../../../e2e/web-ui/render';
import { useKbDiscoveries, useKbFile, useKbSync, useKbTree } from '../use-kb';

const TREE_URL = `${TEST_BASE_URL}/web/kb/tree`;
const FILE_URL = `${TEST_BASE_URL}/web/kb/file`;
const DISCOVERIES_URL = `${TEST_BASE_URL}/web/kb/discoveries`;
const SYNC_URL = `${TEST_BASE_URL}/web/kb/sync`;

describe('useKbTree', () => {
  it('fetches the whole tree in one request', async () => {
    server.use(
      http.get(TREE_URL, () =>
        HttpResponse.json({
          root: '/repo',
          entries: [
            {
              name: 'discovery',
              path: 'discovery',
              type: 'dir',
              children: [{ name: 'a.md', path: 'discovery/a.md', type: 'file' }],
            },
            { name: 'index.md', path: 'index.md', type: 'file' },
          ],
        }),
      ),
    );

    const { result } = renderHookWithProviders(() => useKbTree());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.entries).toHaveLength(2);
    expect(result.current.data?.entries[0]?.children?.[0]?.path).toBe('discovery/a.md');
  });

  it('surfaces an error on failure', async () => {
    server.use(http.get(TREE_URL, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));

    const { result } = renderHookWithProviders(() => useKbTree());

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(Error);
  });
});

describe('useKbFile', () => {
  it('stays idle without a path', async () => {
    const { result } = renderHookWithProviders(() => useKbFile(undefined, undefined));

    // No handler registered: any fetch would trip MSW's onUnhandledRequest: 'error'.
    expect(result.current.isPending).toBe(true);
    expect(result.current.fetchStatus).toBe('idle');
  });

  it('fetches the file and refetches when the path changes', async () => {
    server.use(
      http.get(FILE_URL, ({ request }) => {
        const path = new global.URL(request.url).searchParams.get('path');
        if (path === 'discovery/a.md') {
          return HttpResponse.json({ path: 'discovery/a.md', content: '# A', mtime: '2026-01-01T00:00:00.000Z' });
        }
        return HttpResponse.json({ path: 'index.md', content: '# Index', mtime: '2026-01-01T00:00:00.000Z' });
      }),
    );

    const { result, rerender } = renderHookWithProviders(({ path }: { path?: string }) => useKbFile(undefined, path), {
      initialProps: { path: 'index.md' as string | undefined },
    });

    await waitFor(() => expect(result.current.data?.content).toBe('# Index'));

    rerender({ path: 'discovery/a.md' });

    await waitFor(() => expect(result.current.data?.content).toBe('# A'));
  });

  it('surfaces a 403 confinement refusal as isError', async () => {
    server.use(http.get(FILE_URL, () => HttpResponse.json({ error: 'Path is outside the KB root' }, { status: 403 })));

    const { result } = renderHookWithProviders(() => useKbFile(undefined, '../outside.md'));

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe('useKbDiscoveries', () => {
  it('fetches the discovery list', async () => {
    server.use(
      http.get(DISCOVERIES_URL, () =>
        HttpResponse.json([
          { path: 'discovery/discovery.md', status: 'active', phase: 'framing', frontier: [], frontier_exhausted: false, refresh: null },
        ]),
      ),
    );

    const { result } = renderHookWithProviders(() => useKbDiscoveries());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0]?.phase).toBe('framing');
  });

  it('surfaces an error on failure', async () => {
    server.use(http.get(DISCOVERIES_URL, () => HttpResponse.json({ error: 'boom' }, { status: 500 })));

    const { result } = renderHookWithProviders(() => useKbDiscoveries());

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe('useKbSync', () => {
  it('fetches sync status', async () => {
    server.use(
      http.get(SYNC_URL, () =>
        HttpResponse.json({ ok: true, dirty: false, check: 'green', findings: [], cached: null, unpushed: 0 }),
      ),
    );

    const { result } = renderHookWithProviders(() => useKbSync());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.check).toBe('green');
  });

  it('handles a null payload (script not bootstrapped yet)', async () => {
    server.use(http.get(SYNC_URL, () => HttpResponse.json(null)));

    const { result } = renderHookWithProviders(() => useKbSync());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });
});
