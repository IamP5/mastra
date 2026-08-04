// Spawns pdlc-sync.mjs's guard-git/stop-guard subcommands as a real
// subprocess, exactly the way the SDK's hook executor does it
// (sdk/src/hooks/executor.ts: `/bin/sh -c <hook.command>`, stdin piped as
// JSON, decision read from the EXIT CODE, not stdout content). The
// in-process guardGit()/stopGuard() tests in pdlc-sync-guards.test.ts only
// prove the returned object shape is correct — they say nothing about
// whether the actual CLI process that the executor spawns exits with the
// code the executor checks. This file is the one that would have caught
// main()'s hook cases always exiting 0 regardless of `result.decision`.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupSyncRepo, makeSyncRepo, writeFile, readFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

/** Spawns `node .pdlc/pdlc-sync.mjs <subcommand>` as a real subprocess, piping `stdinPayload` as JSON — the same shape the SDK hook executor uses. */
function spawnHook(cwd: string, subcommand: string, stdinPayload: unknown) {
  const scriptPath = path.join(cwd, '.pdlc', 'pdlc-sync.mjs');
  const result = spawnSync(process.execPath, [scriptPath, subcommand], {
    cwd,
    input: JSON.stringify(stdinPayload),
    encoding: 'utf8',
  });
  let stdout: any;
  try {
    stdout = JSON.parse((result.stdout || '').trim());
  } catch {
    stdout = undefined;
  }
  return { status: result.status, stdout, raw: result.stdout };
}

describe('pdlc-sync CLI: guard-git spawned as a real subprocess (SDK executor contract)', () => {
  it('exits 2 with a block decision on a denied raw git command', () => {
    repo = makeSyncRepo();
    const { status, stdout } = spawnHook(repo.repoRoot, 'guard-git', {
      tool_input: { command: 'git commit -m "sneaky"' },
    });
    expect(status).toBe(2);
    expect(stdout.decision).toBe('block');
    expect(stdout.reason).toMatch(/kb_commit/);
  });

  it('exits 0 with no decision on an allowed command', () => {
    repo = makeSyncRepo();
    const { status, stdout } = spawnHook(repo.repoRoot, 'guard-git', {
      tool_input: { command: 'git log --oneline' },
    });
    expect(status).toBe(0);
    expect(stdout.decision).toBeUndefined();
  });
});

describe('pdlc-sync CLI: stop-guard spawned as a real subprocess (SDK executor contract)', () => {
  it('exits 2 with a block decision on a dirty tree, first Stop for the run', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const { status, stdout } = spawnHook(repo.repoRoot, 'stop-guard', { run_id: 'cli-run-1' });
    expect(status).toBe(2);
    expect(stdout.decision).toBe('block');
  });

  it('exits 0 (allow) on a clean tree', () => {
    repo = makeSyncRepo();
    const { status, stdout } = spawnHook(repo.repoRoot, 'stop-guard', { run_id: 'cli-run-2' });
    expect(status).toBe(0);
    expect(stdout.decision).toBeUndefined();
  });

  it('exits 0 (allow) on the second Stop for the same dirty run_id (never traps the agent)', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const first = spawnHook(repo.repoRoot, 'stop-guard', { run_id: 'cli-run-3' });
    expect(first.status).toBe(2);
    const second = spawnHook(repo.repoRoot, 'stop-guard', { run_id: 'cli-run-3' });
    expect(second.status).toBe(0);
    expect(second.stdout.decision).toBe('allow');
  });
});
