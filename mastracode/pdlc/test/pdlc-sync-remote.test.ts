// pdlc-sync-remote.test.ts — ticket 16: cmdRemote, the self-committing
// get/set for sync.yaml's `remote` (+ optional `push` cadence) keys. This is
// the human-consent chokepoint for sharing (spec invariant 5) — guardGit
// must deny the raw CLI form so the agent can never flip it without going
// through kb_share.
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cmdRemote, guardGit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

describe('pdlc-sync: cmdRemote — self-committing get/set for sync.yaml\'s "remote"/"push" keys', () => {
  // Findings 1+4: `--set` now requires the PDLC_SHARE_FLOW=1 handshake
  // runShare's own deps.exec sets — a dedicated describe block below covers
  // the handshake itself; every test in this block exercises the mutation
  // mechanics with the handshake already present.
  const originalEnv = process.env.PDLC_SHARE_FLOW;
  beforeEach(() => {
    process.env.PDLC_SHARE_FLOW = '1';
  });
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.PDLC_SHARE_FLOW;
    else process.env.PDLC_SHARE_FLOW = originalEnv;
  });

  it('get defaults to "none" on a freshly-bootstrapped repo', () => {
    repo = makeSyncRepo();
    expect(cmdRemote(repo.repoRoot, {})).toEqual({ ok: true, remote: 'none', branch: 'main' });
  });

  it('set writes the remote line, self-commits with the exact subject, and stages only .pdlc/sync.yaml', () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdRemote(repo.repoRoot, { set: 'origin' });
    expect(result.ok).toBe(true);
    expect(result.remote).toBe('origin');
    expect(result.subject).toBe('pdlc(stream): update tooling sync');
    expect(gitLogSubjects(repo.repoRoot)[0]).toBe('pdlc(stream): update tooling sync');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).not.toBe(before);

    const changedFiles = execFileSync('git', ['diff', '--name-only', `${before}..${after}`], { cwd: repo.repoRoot, encoding: 'utf8' }).trim().split('\n');
    expect(changedFiles).toEqual(['.pdlc/sync.yaml']);

    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: origin$/m);
    expect(cmdRemote(repo.repoRoot, {}).remote).toBe('origin');
  });

  it('an optional cadence flips "push" in the same commit, anchored per-line so push_retry is untouched', () => {
    repo = makeSyncRepo();
    const result = cmdRemote(repo.repoRoot, { set: 'origin', cadence: 'session-end' });
    expect(result.ok).toBe(true);

    const text = readFile(repo.repoRoot, '.pdlc/sync.yaml');
    expect(text).toMatch(/^push: session-end$/m);
    expect(text).toMatch(/^push_retry: 1$/m);
  });

  it('refuses a malformed remote name, and leaves HEAD unchanged', () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdRemote(repo.repoRoot, { set: 'not a valid remote!' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
  });

  it('refuses an unknown cadence value, and leaves HEAD unchanged', () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdRemote(repo.repoRoot, { set: 'origin', cadence: 'sometimes' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
  });

  it('tolerates a no-upstream push result right after gh repo create (no push has happened yet)', () => {
    repo = makeSyncRepo();
    const result = cmdRemote(repo.repoRoot, { set: 'origin' });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.pushReason).toBe('no-upstream');
  });
});

describe('pdlc-sync: guardGit denies the raw "pdlc-sync.mjs remote" CLI form', () => {
  it('denies remote --set', () => {
    const result = guardGit({ tool_input: { command: 'node .pdlc/pdlc-sync.mjs remote --set origin' } });
    expect(result.decision).toBe('block');
    expect(result.reason).toMatch(/kb_commit/);
  });

  it('denies bare remote (get form too — the whole subcommand is human/tool-only)', () => {
    const result = guardGit({ tool_input: { command: 'node .pdlc/pdlc-sync.mjs remote --json' } });
    expect(result.decision).toBe('block');
  });

  it('still allows unrelated commands mentioning "remote" in prose', () => {
    const result = guardGit({
      tool_input: { command: 'node .pdlc/pdlc-sync.mjs commit --scope products/checkout --body "configure the remote later"' },
    });
    expect(result.decision).toBeUndefined();
  });
});
