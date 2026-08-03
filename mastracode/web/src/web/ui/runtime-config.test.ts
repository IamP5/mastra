// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { getAppName, getRuntimeConfig, getStorageKey, isPdlcEnabled } from './runtime-config';

afterEach(() => {
  delete window.__MASTRACODE_CONFIG__;
});

describe('getRuntimeConfig', () => {
  it('returns {} when no config is injected', () => {
    expect(getRuntimeConfig()).toEqual({});
  });

  it('returns the config as-is, including unknown/widened fields (lenient parsing)', () => {
    window.__MASTRACODE_CONFIG__ = {
      authEnabled: true,
      storagePrefix: 'pdlc',
      pdlc: { repoRoot: '/repo', mounts: [], activeMount: '/repo', onboarded: true, appName: 'pdlc-studio' },
    };
    expect(getRuntimeConfig()).toEqual({
      authEnabled: true,
      storagePrefix: 'pdlc',
      pdlc: { repoRoot: '/repo', mounts: [], activeMount: '/repo', onboarded: true, appName: 'pdlc-studio' },
    });
  });
});

describe('getAppName', () => {
  it('falls back to "Mastra Code" when no pdlc block is present', () => {
    expect(getAppName()).toBe('Mastra Code');
  });

  it('returns the pdlc appName when the fold is on', () => {
    window.__MASTRACODE_CONFIG__ = {
      pdlc: { repoRoot: '/repo', mounts: [], activeMount: '/repo', onboarded: false, appName: 'pdlc-studio' },
    };
    expect(getAppName()).toBe('pdlc-studio');
  });
});

describe('isPdlcEnabled', () => {
  it('is false with no config', () => {
    expect(isPdlcEnabled()).toBe(false);
  });

  it('is false when config is present but has no pdlc block (stock)', () => {
    window.__MASTRACODE_CONFIG__ = { authEnabled: true };
    expect(isPdlcEnabled()).toBe(false);
  });

  it('is true when the pdlc block is present — this IS the feature flag', () => {
    window.__MASTRACODE_CONFIG__ = {
      pdlc: { repoRoot: '/repo', mounts: [], activeMount: '/repo', onboarded: false, appName: 'pdlc-studio' },
    };
    expect(isPdlcEnabled()).toBe(true);
  });
});

describe('getStorageKey', () => {
  it('uses the stock "mastracode" prefix when no storagePrefix is injected', () => {
    expect(getStorageKey('.theme')).toBe('mastracode.theme');
    expect(getStorageKey('-projects')).toBe('mastracode-projects');
  });

  it('uses the injected storagePrefix', () => {
    window.__MASTRACODE_CONFIG__ = { storagePrefix: 'pdlc' };
    expect(getStorageKey('.theme')).toBe('pdlc.theme');
  });

  it('is evaluated at call time, not cached at module load', () => {
    expect(getStorageKey('.theme')).toBe('mastracode.theme');
    window.__MASTRACODE_CONFIG__ = { storagePrefix: 'pdlc' };
    expect(getStorageKey('.theme')).toBe('pdlc.theme');
    delete window.__MASTRACODE_CONFIG__;
    expect(getStorageKey('.theme')).toBe('mastracode.theme');
  });
});
