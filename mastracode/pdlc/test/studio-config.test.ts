import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { markOnboarded, readStudioConfig, recordRepoUsed, writeStudioConfig } from '../src/studio-config.js';

describe('studio-config', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pdlc-studio-config-'));
    path = join(dir, '.pdlc', 'studio.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaults to onboarded:false, empty repos, no lastRepo when the file is missing', () => {
    const config = readStudioConfig(path);
    expect(config).toEqual({ onboarded: false, repos: [], lastRepo: null });
  });

  it('round-trips a write through read', () => {
    writeStudioConfig({ onboarded: true, repos: ['/a', '/b'], lastRepo: '/b' }, path);
    expect(existsSync(path)).toBe(true);
    const config = readStudioConfig(path);
    expect(config).toEqual({ onboarded: true, repos: ['/a', '/b'], lastRepo: '/b' });
  });

  it('preserves unknown keys through a read -> mutate -> write round trip', () => {
    // Seed a file with an unknown key by writing raw JSON directly.
    mkdirSync(join(dir, '.pdlc'), { recursive: true });
    writeFileSync(path, JSON.stringify({ onboarded: false, repos: [], lastRepo: null, futureField: 'kept' }));

    const config = readStudioConfig(path);
    expect(config.futureField).toBe('kept');

    const updated = { ...config, onboarded: true };
    writeStudioConfig(updated, path);

    const reread = readStudioConfig(path);
    expect(reread.futureField).toBe('kept');
    expect(reread.onboarded).toBe(true);
  });

  it('defaults gracefully on corrupt JSON', () => {
    mkdirSync(join(dir, '.pdlc'), { recursive: true });
    writeFileSync(path, '{not json');
    const config = readStudioConfig(path);
    expect(config).toEqual({ onboarded: false, repos: [], lastRepo: null });
  });

  it('recordRepoUsed appends and dedupes, keeping most-recent-last', () => {
    recordRepoUsed('/repo-a', path);
    recordRepoUsed('/repo-b', path);
    const config = recordRepoUsed('/repo-a', path);
    expect(config.repos).toEqual(['/repo-b', '/repo-a']);
    expect(config.lastRepo).toBe('/repo-a');
  });

  it('markOnboarded flips onboarded without touching repos', () => {
    recordRepoUsed('/repo-a', path);
    const config = markOnboarded(path);
    expect(config.onboarded).toBe(true);
    expect(config.repos).toEqual(['/repo-a']);
  });

  it('reads back exactly what markOnboarded wrote on disk', () => {
    markOnboarded(path);
    const onDisk = JSON.parse(readFileSync(path, 'utf8'));
    expect(onDisk.onboarded).toBe(true);
  });
});
