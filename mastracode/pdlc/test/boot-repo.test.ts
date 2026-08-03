import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNoRepoBoot, type BootRepoDeps } from '../src/boot-repo.js';

function baseDeps(overrides: Partial<BootRepoDeps> = {}): BootRepoDeps {
  return {
    cwd: '/nowhere',
    pkgRoot: '/pkg',
    isTTY: true,
    isHeadless: false,
    findRepoRoot: () => null,
    resolveServerDir: () => '/pkg/server',
    readStudioConfig: () => ({ onboarded: false, repos: [], lastRepo: null }),
    recordRepoUsed: vi.fn(),
    provisionDemoStream: vi.fn(() => ({ repoRoot: '/home/PDLC/demo', created: true })),
    ...overrides,
  };
}

let workDir: string | undefined;

afterEach(() => {
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

describe('resolveNoRepoBoot', () => {
  it('returns found when findRepoRoot succeeds, without touching the demo/lastRepo path', () => {
    const provisionDemoStream = vi.fn();
    const result = resolveNoRepoBoot(baseDeps({ findRepoRoot: () => '/repo', provisionDemoStream }));
    expect(result).toEqual({ kind: 'found', repoRoot: '/repo' });
    expect(provisionDemoStream).not.toHaveBeenCalled();
  });

  it('exits with the stderr hint (no-repo-exit) when stdin is not a TTY', () => {
    const result = resolveNoRepoBoot(baseDeps({ isTTY: false }));
    expect(result).toEqual({ kind: 'no-repo-exit' });
  });

  it('exits with the stderr hint (no-repo-exit) when no prebuilt server is shipped', () => {
    const result = resolveNoRepoBoot(baseDeps({ resolveServerDir: () => undefined }));
    expect(result).toEqual({ kind: 'no-repo-exit' });
  });

  it('exits with the stderr hint (no-repo-exit) when headless, even with a TTY and no repo, and never provisions', () => {
    const provisionDemoStream = vi.fn();
    const result = resolveNoRepoBoot(baseDeps({ isTTY: true, isHeadless: true, provisionDemoStream }));
    expect(result).toEqual({ kind: 'no-repo-exit' });
    expect(provisionDemoStream).not.toHaveBeenCalled();
  });

  it('falls back to studio.json.lastRepo when it is still on disk', () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-boot-repo-'));
    const lastRepo = path.join(workDir, 'last');
    fs.mkdirSync(path.join(lastRepo, '.pdlc'), { recursive: true });

    const provisionDemoStream = vi.fn();
    const result = resolveNoRepoBoot(
      baseDeps({
        readStudioConfig: () => ({ onboarded: true, repos: [lastRepo], lastRepo }),
        provisionDemoStream,
      }),
    );
    expect(result).toEqual({ kind: 'last-repo', repoRoot: lastRepo });
    expect(provisionDemoStream).not.toHaveBeenCalled();
  });

  it('provisions the demo stream when lastRepo is set but no longer on disk', () => {
    const provisionDemoStream = vi.fn(() => ({ repoRoot: '/home/PDLC/demo', created: true }));
    const result = resolveNoRepoBoot(
      baseDeps({
        readStudioConfig: () => ({ onboarded: true, repos: ['/gone'], lastRepo: '/gone' }),
        provisionDemoStream,
      }),
    );
    expect(result.kind).toBe('demo');
    expect(provisionDemoStream).toHaveBeenCalled();
  });

  it('provisions the demo stream when there is no usable lastRepo', () => {
    const provisionDemoStream = vi.fn(() => ({ repoRoot: '/home/PDLC/demo', created: true }));
    const recordRepoUsed = vi.fn();
    const result = resolveNoRepoBoot(baseDeps({ provisionDemoStream, recordRepoUsed }));
    expect(result).toEqual({ kind: 'demo', repoRoot: '/home/PDLC/demo', created: true });
    expect(recordRepoUsed).toHaveBeenCalledWith('/home/PDLC/demo');
  });

  it('reuses an existing demo repo (created:false) without re-provisioning logic living here', () => {
    const provisionDemoStream = vi.fn(() => ({ repoRoot: '/home/PDLC/demo', created: false }));
    const result = resolveNoRepoBoot(baseDeps({ provisionDemoStream }));
    expect(result).toEqual({ kind: 'demo', repoRoot: '/home/PDLC/demo', created: false });
  });
});
