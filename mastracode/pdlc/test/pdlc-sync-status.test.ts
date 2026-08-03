import { execFileSync } from 'node:child_process';
import { describe, expect, it, afterEach } from 'vitest';
import { cmdStatus } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

// Ticket 14: cmdStatus grows an `unpushed` field (git rev-list --count
// @{u}..HEAD) so the sidebar sync badge can render "N changes" for the
// offline state without the SPA (or the web route) reimplementing git logic.
describe('pdlc-sync: cmdStatus().unpushed', () => {
  it('is null when there is no upstream configured (remote: none, the shipped default)', async () => {
    repo = makeSyncRepo(); // no remote
    const result = await cmdStatus(repo.repoRoot);
    expect(result.unpushed).toBeNull();
  });

  it('counts local commits ahead of the upstream branch', async () => {
    repo = makeSyncRepo(true); // with remote, pushed at bootstrap
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, unpushed.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    const result = await cmdStatus(repo.repoRoot);
    expect(result.unpushed).toBe(1);
  });

  it('is 0 when fully pushed', async () => {
    repo = makeSyncRepo(true);
    const result = await cmdStatus(repo.repoRoot);
    expect(result.unpushed).toBe(0);
  });
});
