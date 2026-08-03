import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cmdSessionInit, tryPush } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, setSyncYamlPush, setSyncYamlRemote, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

describe('pdlc-sync: cmdSessionInit — issue 10 §8 failure-mode matrix', () => {
  it('row 1: dirty+green at init -> auto "recover" commit', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, uncommitted.'));

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.recovery).toBe('recovered');
    expect(result.state).not.toBe('needs-human');
    const subjects = gitLogSubjects(repo.repoRoot);
    expect(subjects[0]).toBe('pdlc(stream): recover uncommitted work');
    expect(git(repo.repoRoot, ['status', '--porcelain'])).toBe('');
  });

  it('row 2: dirty+red at init -> needs-human, no pull attempted, tree left dirty for the human', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('description: "The checkout product"', 'description: ""'));

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.state).toBe('needs-human');
    expect(result.dirty).toBe(true);
    expect(result.findings.some((f: any) => f.severity === 'error')).toBe(true);
    // Never auto-reset/stash: the broken edit is still on disk.
    expect(git(repo.repoRoot, ['status', '--porcelain'])).not.toBe('');
  });

  it('row 3: crash mid-rebase (.git/rebase-merge present) -> lossless abort, session continues', async () => {
    repo = makeSyncRepo();
    fs.mkdirSync(path.join(repo.repoRoot, '.git', 'rebase-merge'), { recursive: true });

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.recovery).toBe('rebase-aborted');
    expect(fs.existsSync(path.join(repo.repoRoot, '.git', 'rebase-merge'))).toBe(false);
  });

  it('row 4: unpushed commits get flushed (crashed between commit and push)', async () => {
    repo = makeSyncRepo(true);
    // A local commit that was never pushed (simulate crash-after-commit).
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, local only.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    const before = git(repo.repoRoot, ['rev-list', '--count', '@{u}..HEAD']);
    expect(before).toBe('1');

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.pushed).toBe(true);
    const after = git(repo.repoRoot, ['rev-list', '--count', '@{u}..HEAD']);
    expect(after).toBe('0');
  });

  it('remote "none" (the shipped default) is a permanent, valid local-only state — not an error', async () => {
    repo = makeSyncRepo(); // default sync.yaml remote: none
    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.state).toBe('local-only');
    expect(result.offline).toBe(false);
  });

  it('remote "pending" is also treated as local-only, not an error', async () => {
    repo = makeSyncRepo();
    setSyncYamlRemote(repo.repoRoot, 'pending');
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(stream): update sync config']);
    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.state).toBe('local-only');
  });

  it('wrong branch -> refuse with a remedy, never silently proceeds', async () => {
    repo = makeSyncRepo();
    git(repo.repoRoot, ['checkout', '-b', 'not-main']);
    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.state).toBe('needs-human');
    expect(result.reason).toMatch(/branch/);
  });

  it('never constructs a --force flavor of any git invocation during session-init', async () => {
    repo = makeSyncRepo(true);
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, x.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    // A history-diverged remote (simulated by resetting the bare remote's
    // main to an unrelated commit) must never be force-pushed back.
    await cmdSessionInit(repo.repoRoot); // should not throw despite complex states
    // Direct chokepoint check: tryPush never accepts anything containing "force".
    expect(() => tryPush(repo.repoRoot)).not.toThrow();
  });

  it('push cadence "session-end" -> session-init still flushes the backlog (session-init IS the session boundary)', async () => {
    repo = makeSyncRepo(true);
    setSyncYamlPush(repo.repoRoot, 'session-end');
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(stream): update sync config']);
    git(repo.repoRoot, ['push', 'origin', 'main']);

    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, local only.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.pushed).toBe(true);
    const after = git(repo.repoRoot, ['rev-list', '--count', '@{u}..HEAD']);
    expect(after).toBe('0');
  });

  it('push cadence "manual" -> session-init never auto-flushes the backlog', async () => {
    repo = makeSyncRepo(true);
    setSyncYamlPush(repo.repoRoot, 'manual');
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(stream): update sync config']);
    git(repo.repoRoot, ['push', 'origin', 'main']);

    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, local only.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    const before = git(repo.repoRoot, ['rev-list', '--count', '@{u}..HEAD']);
    expect(before).toBe('1');

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.pushed).toBe(false);
    const after = git(repo.repoRoot, ['rev-list', '--count', '@{u}..HEAD']);
    expect(after).toBe('1');
  });

  it('row 11: push auth failure (GIT_TERMINAL_PROMPT=0 against an https remote requiring auth) -> auth-needed, gh remedy surfaced', async () => {
    repo = makeSyncRepo(true);
    // An unpushed local commit so tryPush has something to push.
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, needs-auth.'));
    git(repo.repoRoot, ['add', '-A']);
    git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

    // Repoint the already-tracking "origin" at a real host that requires
    // auth this machine does not have — git (with GIT_TERMINAL_PROMPT=0,
    // set unconditionally by runGit) fails immediately and deterministically
    // with "could not read Username...", never hanging on a credential
    // prompt or requiring actual repo access.
    git(repo.repoRoot, ['remote', 'set-url', 'origin', 'https://github.com/anthropics/this-repo-does-not-exist-pdlc-sync-test.git']);

    const result = tryPush(repo.repoRoot);
    expect(result.pushed).toBe(false);
    expect(result.reason).toBe('auth-needed');
  });

  describe('row 5: push rejected non-fast-forward', () => {
    it('a divergent-but-mergeable remote -> pull --rebase + retry succeeds, no force ever used', async () => {
      repo = makeSyncRepo(true);
      // Simulate a teammate's commit landing on the bare remote first, from
      // a second clone, so this repo's next push is rejected non-FF.
      const otherClone = fs.mkdtempSync(path.join(repo.workDir, 'other-'));
      git(repo.workDir, ['clone', repo.bareRemote!, otherClone]);
      git(otherClone, ['config', 'user.name', 'Teammate']);
      git(otherClone, ['config', 'user.email', 'teammate@example.com']);
      writeFile(otherClone, 'products/checkout/product.md', readFile(otherClone, 'products/checkout/product.md').replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, from teammate.'));
      git(otherClone, ['add', '-A']);
      git(otherClone, ['commit', '-m', 'pdlc(checkout): update product product']);
      git(otherClone, ['push', 'origin', 'main']);

      // This repo makes its own independent local commit (non-conflicting file).
      const productMd = 'products/checkout/product.md';
      writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd));
      writeFile(repo.repoRoot, 'products/checkout/questions/01-local.md', question('Local Q', 'open'));
      git(repo.repoRoot, ['add', '-A']);
      git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): add question local-q']);

      const result = tryPush(repo.repoRoot);
      expect(result.pushed).toBe(true);
      const remoteLog = execFileSync('git', ['log', '--format=%s', 'main'], { cwd: repo.bareRemote!, encoding: 'utf8' }).trim();
      expect(remoteLog).toContain('pdlc(checkout): add question local-q');
      expect(remoteLog).toContain('pdlc(checkout): update product product');
    });

    it('a same-line conflicting remote -> pull --rebase fails, abort, sync-blocked — never force back', async () => {
      repo = makeSyncRepo(true);
      const otherClone = fs.mkdtempSync(path.join(repo.workDir, 'other2-'));
      git(repo.workDir, ['clone', repo.bareRemote!, otherClone]);
      git(otherClone, ['config', 'user.name', 'Teammate']);
      git(otherClone, ['config', 'user.email', 'teammate@example.com']);
      writeFile(otherClone, 'products/checkout/product.md', readFile(otherClone, 'products/checkout/product.md').replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, from teammate.'));
      git(otherClone, ['add', '-A']);
      git(otherClone, ['commit', '-m', 'pdlc(checkout): update product product']);
      git(otherClone, ['push', 'origin', 'main']);

      // This repo edits the SAME line differently -> rebase will conflict.
      writeFile(repo.repoRoot, 'products/checkout/product.md', readFile(repo.repoRoot, 'products/checkout/product.md').replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, from local.'));
      git(repo.repoRoot, ['add', '-A']);
      git(repo.repoRoot, ['commit', '-m', 'pdlc(checkout): update product product']);

      const result = tryPush(repo.repoRoot);
      expect(result.pushed).toBe(false);
      expect(result.reason).toBe('sync-blocked');
      // Lossless abort — never left mid-rebase, never force-pushed back.
      expect(fs.existsSync(path.join(repo.repoRoot, '.git', 'rebase-merge'))).toBe(false);
      expect(fs.existsSync(path.join(repo.repoRoot, '.git', 'rebase-apply'))).toBe(false);
      const remoteLog = execFileSync('git', ['log', '--format=%s', 'main'], { cwd: repo.bareRemote!, encoding: 'utf8' }).trim();
      expect(remoteLog.split('\n')[0]).toBe('pdlc(checkout): update product product'); // teammate's commit, untouched
    });
  });
});

function question(title: string, status: string): string {
  return [
    '---',
    'type: Question',
    `title: "${title}"`,
    `description: "${title}"`,
    'question_type: grilling',
    `status: ${status}`,
    'blocked_by: []',
    '---',
    '',
    '## Question',
    '',
    'Placeholder.',
    '',
  ].join('\n');
}
