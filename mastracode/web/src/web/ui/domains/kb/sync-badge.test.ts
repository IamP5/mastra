import { describe, expect, it } from 'vitest';

import { deriveSyncBadge } from './sync-badge';
import type { KbSyncStatus } from '../../../../shared/api/types';

function payload(overrides: Partial<KbSyncStatus>): KbSyncStatus {
  return { ok: true, dirty: false, check: 'green', findings: [], cached: null, unpushed: 0, ...overrides };
}

describe('deriveSyncBadge', () => {
  it('null/undefined payload (script not bootstrapped) reads as local-only, not an error', () => {
    expect(deriveSyncBadge(null)).toEqual({
      variant: 'grey',
      pulse: false,
      message: 'Saved on this computer',
      needsAttention: false,
    });
    expect(deriveSyncBadge(undefined)).toEqual(deriveSyncBadge(null));
  });

  it('red: cached.state needs-human', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'needs-human' } }));
    expect(result.variant).toBe('red');
    expect(result.needsAttention).toBe(true);
    expect(result.message).toBe('One document needs your attention');
  });

  it('red: cached.state sync-blocked', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'sync-blocked' } }));
    expect(result.variant).toBe('red');
    expect(result.needsAttention).toBe(true);
  });

  it('red: live check is red even if cached state looks fine', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'ok' }, check: 'red' }));
    expect(result.variant).toBe('red');
    expect(result.needsAttention).toBe(true);
  });

  it('amber: auth-needed', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'auth-needed' } }));
    expect(result.variant).toBe('amber');
    expect(result.message).toBe('GitHub needs you to sign in again');
    expect(result.needsAttention).toBe(false);
  });

  it('grey: offline includes the unpushed count', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'offline' }, unpushed: 3 }));
    expect(result.variant).toBe('grey');
    expect(result.message).toBe('Offline — 3 changes will share automatically');
  });

  it('grey: offline singularizes "change" for exactly 1', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'offline' }, unpushed: 1 }));
    expect(result.message).toBe('Offline — 1 change will share automatically');
  });

  it('grey: offline with no unpushed count (null) reads as 0', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'offline' }, unpushed: null }));
    expect(result.message).toBe('Offline — 0 changes will share automatically');
  });

  it('pulsing green: unpushed > 0 with no other flags set', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'ok' }, unpushed: 2 }));
    expect(result.variant).toBe('green');
    expect(result.pulse).toBe(true);
    expect(result.message).toBe('Sharing…');
  });

  it('grey: local-only with nothing queued', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'local-only' }, unpushed: null }));
    expect(result.variant).toBe('grey');
    expect(result.pulse).toBe(false);
    expect(result.message).toBe('Saved on this computer');
  });

  it('green: up to date with your team is the default resting state', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'ok' }, unpushed: 0 }));
    expect(result.variant).toBe('green');
    expect(result.pulse).toBe(false);
    expect(result.message).toBe('Up to date with your team');
  });

  it('a dirty tree alone is never "needs you" (mid-transition dirty is normal)', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'ok' }, dirty: true, check: 'green', unpushed: 0 }));
    expect(result.variant).toBe('green');
    expect(result.needsAttention).toBe(false);
  });

  it('precedence: red wins over auth-needed/offline/unpushed when both are present', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'needs-human' }, check: 'red', unpushed: 5 }));
    expect(result.variant).toBe('red');
  });

  it('precedence: offline wins over a positive unpushed count', () => {
    const result = deriveSyncBadge(payload({ cached: { state: 'offline' }, unpushed: 4 }));
    expect(result.variant).toBe('grey');
    expect(result.message).toContain('Offline');
  });

  it('grey: cached is null (sync never checked) reads as saved-locally, not synced', () => {
    const result = deriveSyncBadge(payload({ cached: null, unpushed: 0 }));
    expect(result).toEqual({
      variant: 'grey',
      pulse: false,
      message: 'Saved on this computer',
      needsAttention: false,
    });
  });

  it('grey: cached is null with unpushed also null reads the same way', () => {
    const result = deriveSyncBadge(payload({ cached: null, unpushed: null }));
    expect(result).toEqual({
      variant: 'grey',
      pulse: false,
      message: 'Saved on this computer',
      needsAttention: false,
    });
  });

  it('grey: cached is null does NOT pulse "Sharing…" even with unpushed commits queued', () => {
    const result = deriveSyncBadge(payload({ cached: null, unpushed: 3 }));
    expect(result.variant).toBe('grey');
    expect(result.pulse).toBe(false);
    expect(result.message).toBe('Saved on this computer');
    expect(result.message).not.toBe('Sharing…');
  });

  it('red: cached is null but a live red check still wins (never-checked does not mask a live error)', () => {
    const result = deriveSyncBadge(payload({ cached: null, check: 'red' }));
    expect(result.variant).toBe('red');
    expect(result.needsAttention).toBe(true);
    expect(result.message).toBe('One document needs your attention');
  });
});
