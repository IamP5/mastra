import { describe, expect, it } from 'vitest';

import type { KbDiscovery } from '../../../../shared/api/types';
import { deriveChipLabel, isDiscoveryVisible } from './discovery-display';

function discovery(overrides: Partial<KbDiscovery> = {}): KbDiscovery {
  return {
    path: 'discovery/opp/discovery.md',
    status: 'active',
    phase: 'testing',
    frontier: [],
    frontier_exhausted: false,
    refresh: null,
    ...overrides,
  };
}

describe('isDiscoveryVisible', () => {
  it('shows charting discoveries', () => {
    expect(isDiscoveryVisible(discovery({ status: 'charting' }))).toBe(true);
  });

  it('shows active discoveries', () => {
    expect(isDiscoveryVisible(discovery({ status: 'active' }))).toBe(true);
  });

  it('shows parked discoveries', () => {
    expect(isDiscoveryVisible(discovery({ status: 'parked' }))).toBe(true);
  });

  it('excludes resolved discoveries', () => {
    expect(isDiscoveryVisible(discovery({ status: 'resolved' }))).toBe(false);
  });

  it('excludes abandoned discoveries', () => {
    expect(isDiscoveryVisible(discovery({ status: 'abandoned' }))).toBe(false);
  });

  it('excludes a null status', () => {
    expect(isDiscoveryVisible(discovery({ status: null }))).toBe(false);
  });
});

describe('deriveChipLabel', () => {
  it('uses the derived phase for an in-progress discovery', () => {
    expect(deriveChipLabel(discovery({ status: 'active', phase: 'testing' }))).toBe('testing');
  });

  it('overrides to parked when status is parked, regardless of phase', () => {
    expect(deriveChipLabel(discovery({ status: 'parked', phase: 'deciding' }))).toBe('parked');
  });

  it('overrides to parked when the frontier is exhausted, even if status has not caught up', () => {
    expect(deriveChipLabel(discovery({ status: 'active', phase: 'deciding', frontier_exhausted: true }))).toBe(
      'parked',
    );
  });

  it('falls back to parked when phase is null', () => {
    expect(deriveChipLabel(discovery({ status: 'active', phase: null }))).toBe('parked');
  });
});
