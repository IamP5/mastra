import { describe, expect, it } from 'vitest';

import { resolveInternalKbLink } from './kb-links';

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
