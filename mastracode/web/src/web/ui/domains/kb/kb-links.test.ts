import { describe, expect, it } from 'vitest';

import { discoveryKbPath, resolveInternalKbLink } from './kb-links';

describe('resolveInternalKbLink', () => {
  it('resolves a relative .md link against the current doc directory', () => {
    expect(resolveInternalKbLink('discovery/opp.md', 'plan.md')).toBe('discovery/plan.md');
  });

  it('resolves against the mount root when the current doc path is empty (chat citations)', () => {
    expect(resolveInternalKbLink('', 'discovery/opp.md')).toBe('discovery/opp.md');
  });

  it('clamps `..` so it never escapes above the join root', () => {
    expect(resolveInternalKbLink('', '../x.md')).toBe('x.md');
  });

  it('strips a trailing fragment before resolving', () => {
    expect(resolveInternalKbLink('', 'discovery/opp.md#section')).toBe('discovery/opp.md');
  });

  it('returns null for non-.md targets', () => {
    expect(resolveInternalKbLink('', 'diagram.png')).toBeNull();
  });
});

describe('discoveryKbPath', () => {
  const REPO_ROOT = '/repo';
  const PRODUCT_MOUNT = '/repo/products/checkout';

  it('is a no-op when the mount is the repo root', () => {
    expect(discoveryKbPath('discovery/discovery.md', REPO_ROOT, REPO_ROOT)).toBe('discovery/discovery.md');
  });

  it('strips the mount prefix for a product mount', () => {
    expect(discoveryKbPath('products/checkout/discovery/discovery.md', PRODUCT_MOUNT, REPO_ROOT)).toBe(
      'discovery/discovery.md',
    );
  });

  it('falls back to the raw path when it does not fall under the mount (defensive)', () => {
    expect(discoveryKbPath('products/other/discovery.md', PRODUCT_MOUNT, REPO_ROOT)).toBe(
      'products/other/discovery.md',
    );
  });
});
