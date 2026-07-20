import { beforeEach, describe, expect, it } from 'vitest';
import { getStats, recordSaving, resetStats } from './stats.js';

describe('token-opt stats', () => {
  beforeEach(() => {
    resetStats();
  });

  it('starts empty', () => {
    expect(getStats()).toEqual({ totalBefore: 0, totalAfter: 0, saved: 0, byCategory: {} });
  });

  it('accumulates totals and per-category figures', () => {
    recordSaving('cmd:git-status', 100, 30);
    recordSaving('cmd:git-status', 50, 20);
    recordSaving('aging', 1000, 200);

    const stats = getStats();
    expect(stats.totalBefore).toBe(1150);
    expect(stats.totalAfter).toBe(250);
    expect(stats.saved).toBe(900);
    expect(stats.byCategory['cmd:git-status']).toEqual({ before: 150, after: 50, saved: 100, count: 2 });
    expect(stats.byCategory['aging']).toEqual({ before: 1000, after: 200, saved: 800, count: 1 });
  });

  it('returns an independent snapshot', () => {
    recordSaving('dedupe', 40, 10);

    const first = getStats();
    first.totalBefore = 0;
    first.byCategory['dedupe']!.saved = 0;

    expect(getStats().totalBefore).toBe(40);
    expect(getStats().byCategory['dedupe']!.saved).toBe(30);
  });

  it('resetStats clears everything', () => {
    recordSaving('dedupe', 40, 10);
    resetStats();
    expect(getStats().saved).toBe(0);
    expect(getStats().byCategory).toEqual({});
  });
});
