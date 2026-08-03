/**
 * Ticket 15 (product switcher, G11) fix-directive coverage: the KB query key
 * and request URL must change with the selected product's mount so
 * `ProductSwitcher` gets an automatic refetch with no manual invalidation.
 * Render-free (no hook render, no `renderWithProviders`/`TooltipProvider`) —
 * this environment's jsdom render suites hit a pre-existing, unrelated
 * react-duplication defect (see ticket 15's ticket-file note); this suite
 * mirrors `deriveProjectPath.pdlc.msw.test.tsx`'s pure-logic pattern instead.
 */
import { describe, expect, it } from 'vitest';

import { queryKeys } from '../../api/keys';
import { kbDiscoveriesUrl, kbFileUrl, kbTreeUrl } from '../use-kb';

const REPO_ROOT = '/repo';
const PRODUCT_A = '/repo/products/a';
const PRODUCT_B = '/repo/products/b';

describe('kb query keys — mount scoping', () => {
  it('kbTree keys differ across mounts', () => {
    expect(queryKeys.kbTree(PRODUCT_A)).not.toEqual(queryKeys.kbTree(PRODUCT_B));
    expect(queryKeys.kbTree(PRODUCT_A)).not.toEqual(queryKeys.kbTree(undefined));
  });

  it('kbTree key is stable for the same mount', () => {
    expect(queryKeys.kbTree(PRODUCT_A)).toEqual(queryKeys.kbTree(PRODUCT_A));
  });

  it('kbFile keys differ across mounts for the same path', () => {
    expect(queryKeys.kbFile(PRODUCT_A, 'index.md')).not.toEqual(queryKeys.kbFile(PRODUCT_B, 'index.md'));
    expect(queryKeys.kbFile(PRODUCT_A, 'index.md')).not.toEqual(queryKeys.kbFile(undefined, 'index.md'));
  });

  it('kbFile key still differs across paths for the same mount', () => {
    expect(queryKeys.kbFile(PRODUCT_A, 'a.md')).not.toEqual(queryKeys.kbFile(PRODUCT_A, 'b.md'));
  });
});

describe('kb request URLs — mount scoping', () => {
  it('kbTreeUrl omits `mount` when absent (preserves old-client behavior)', () => {
    expect(kbTreeUrl(undefined)).toBe('/web/kb/tree');
  });

  it('kbTreeUrl includes `mount` when a product is selected', () => {
    expect(kbTreeUrl(PRODUCT_A)).toBe(`/web/kb/tree?mount=${encodeURIComponent(PRODUCT_A)}`);
  });

  it('kbTreeUrl changes when the selected product changes', () => {
    expect(kbTreeUrl(PRODUCT_A)).not.toBe(kbTreeUrl(PRODUCT_B));
  });

  it('kbTreeUrl selects the repo root explicitly (root/"all products" selection)', () => {
    expect(kbTreeUrl(REPO_ROOT)).toBe(`/web/kb/tree?mount=${encodeURIComponent(REPO_ROOT)}`);
  });

  it('kbFileUrl omits `mount` when absent (preserves old-client behavior)', () => {
    expect(kbFileUrl(undefined, 'index.md')).toBe('/web/kb/file?path=index.md');
  });

  it('kbFileUrl includes both `mount` and `path` when a product is selected', () => {
    const url = kbFileUrl(PRODUCT_A, 'index.md');
    const parsed = new URL(url, 'http://localhost');
    expect(parsed.pathname).toBe('/web/kb/file');
    expect(parsed.searchParams.get('mount')).toBe(PRODUCT_A);
    expect(parsed.searchParams.get('path')).toBe('index.md');
  });

  it('kbFileUrl changes when the selected product changes, same doc path', () => {
    expect(kbFileUrl(PRODUCT_A, 'index.md')).not.toBe(kbFileUrl(PRODUCT_B, 'index.md'));
  });

  it('kbDiscoveriesUrl omits `mount` when absent', () => {
    expect(kbDiscoveriesUrl(undefined)).toBe('/web/kb/discoveries');
  });

  it('kbDiscoveriesUrl includes `mount` when a product is selected', () => {
    expect(kbDiscoveriesUrl(PRODUCT_A)).toBe(`/web/kb/discoveries?mount=${encodeURIComponent(PRODUCT_A)}`);
  });

  it('kbDiscoveriesUrl changes when the selected product changes', () => {
    expect(kbDiscoveriesUrl(PRODUCT_A)).not.toBe(kbDiscoveriesUrl(PRODUCT_B));
  });
});

describe('kb query keys — discoveries/sync', () => {
  it('kbDiscoveries keys differ across mounts', () => {
    expect(queryKeys.kbDiscoveries(PRODUCT_A)).not.toEqual(queryKeys.kbDiscoveries(PRODUCT_B));
    expect(queryKeys.kbDiscoveries(PRODUCT_A)).not.toEqual(queryKeys.kbDiscoveries(undefined));
  });

  it('kbSync key is stable (not mount-scoped)', () => {
    expect(queryKeys.kbSync()).toEqual(queryKeys.kbSync());
  });
});
