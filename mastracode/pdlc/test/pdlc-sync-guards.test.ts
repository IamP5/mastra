import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { guardGit, stopGuard } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

describe('pdlc-sync: stopGuard — Stop hook, loop-guarded by a run_id marker', () => {
  it('clean tree -> no decision (allow implicitly)', () => {
    repo = makeSyncRepo();
    const result = stopGuard(repo.repoRoot, { run_id: 'run-1' });
    expect(result.decision).toBeUndefined();
  });

  it('dirty tree, first Stop -> block and create the run_id marker', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const result = stopGuard(repo.repoRoot, { run_id: 'run-2' });
    expect(result.decision).toBe('block');
    expect(result.reason).toMatch(/kb_commit/);
    expect(fs.existsSync(path.join(repo.repoRoot, '.pdlc', 'local', 'stop-guard-run-2'))).toBe(true);
  });

  it('dirty tree, second Stop for the SAME run_id -> allow (never traps the agent)', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const first = stopGuard(repo.repoRoot, { run_id: 'run-3' });
    expect(first.decision).toBe('block');
    const second = stopGuard(repo.repoRoot, { run_id: 'run-3' });
    expect(second.decision).toBe('allow');
    expect(fs.existsSync(path.join(repo.repoRoot, '.pdlc', 'local', 'stop-guard-run-3'))).toBe(false);
  });

  it('a different run_id starts fresh — no cross-run leakage of the marker', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    stopGuard(repo.repoRoot, { run_id: 'run-a' });
    const otherRun = stopGuard(repo.repoRoot, { run_id: 'run-b' });
    expect(otherRun.decision).toBe('block');
  });
});

describe('pdlc-sync: guardGit — PreToolUse denial of raw mutating git', () => {
  const deniedCommands = [
    'git commit -m "sneaky"',
    'git push origin main',
    'git pull',
    'git rebase main',
    'git merge feature',
    'git reset --hard HEAD~1',
    'git stash',
    'git restore .',
    'git clean -fd',
    'git cherry-pick abc123',
    'git filter-branch --tree-filter x',
    'git update-ref refs/heads/main abc123',
    'git checkout -- products/checkout/product.md',
    // Global-option bypass shapes (finding 4): a global option between "git"
    // and the subcommand must not let a mutating command through.
    'git -C . commit -m "sneaky"',
    'git -c a=b push',
    'git --no-pager commit -m "sneaky"',
    'git --git-dir=.git commit -m "sneaky"',
    'git --git-dir .git commit -m "sneaky"',
  ];

  it.each(deniedCommands)('denies: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBe('block');
    expect(result.reason).toMatch(/kb_commit/);
  });

  const allowedCommands = [
    'git log --oneline',
    'git diff HEAD~1',
    'git show HEAD:products/checkout/product.md',
    'git blame products/checkout/product.md',
    'git status --porcelain',
    'git checkout main', // branch checkout (no "-- pathspec") stays open
    'ls -la',
    'node .pdlc/pdlc-sync.mjs status --json',
  ];

  it.each(allowedCommands)('allows: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBeUndefined();
  });

  it('handles a missing/non-string command gracefully (never throws)', () => {
    expect(() => guardGit({})).not.toThrow();
    expect(() => guardGit({ tool_input: {} })).not.toThrow();
    expect(guardGit({}).decision).toBeUndefined();
  });
});
