// share.test.ts — ticket 16: runShare's injected-exec unit tests, plus one
// full-sequence integration test against a fake `gh` PATH shim (never real
// network — the shim `git init --bare`s a dir and wires it up as `origin`).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdSessionInit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { runShare, type ShareExec } from '../src/share.js';
import { cleanupSyncRepo, makeSyncRepo, readFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

// ---------------------------------------------------------------------------
// injected-exec unit tests — no real subprocess, just recorded calls
// ---------------------------------------------------------------------------

interface Call {
  cmd: string;
  args: string[];
  cwd: string;
}

interface FakeRule {
  match: (cmd: string, args: string[]) => boolean;
  response: string | Error;
}

const isRemoteGet: FakeRule['match'] = (_cmd, args) => args[1] === 'remote' && args[2] === undefined;
const isRemoteSet: FakeRule['match'] = (_cmd, args) => args[1] === 'remote' && args[2] === '--set';
const isGhAuthStatus: FakeRule['match'] = (cmd, args) => cmd === 'gh' && args[0] === 'auth' && args[1] === 'status';
const isGhApiUser: FakeRule['match'] = (cmd, args) => cmd === 'gh' && args[0] === 'api' && args[1] === 'user';
const isGhRepoCreate: FakeRule['match'] = (cmd, args) => cmd === 'gh' && args[0] === 'repo' && args[1] === 'create';
const isGitPushU: FakeRule['match'] = (cmd, args) => cmd === 'git' && args[0] === 'push' && args[1] === '-u';
const isGitRemoteGetUrl: FakeRule['match'] = (cmd, args) => cmd === 'git' && args.join(' ') === 'remote get-url origin';

/** Builds a fake ShareExec from an ordered rule list of canned responses; records every call for assertion. */
function fakeExec(rules: FakeRule[], calls: Call[]): ShareExec {
  return (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd });
    const rule = rules.find((r) => r.match(cmd, args));
    if (!rule) throw new Error(`fakeExec: no canned response for "${cmd} ${args.join(' ')}"`);
    if (rule.response instanceof Error) throw rule.response;
    return rule.response;
  };
}

describe('runShare — product-mount refusal', () => {
  it('refuses without any exec call when mount !== repoRoot', async () => {
    const calls: Call[] = [];
    const exec = fakeExec([], calls);
    const result = await runShare({ repoRoot: '/repo', mount: '/repo/products/checkout' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/all-products/);
    expect(calls).toHaveLength(0);
  });
});

describe('runShare — already-shared refusal', () => {
  it('refuses when sync.yaml remote is already something other than none/pending', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [{ match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'origin', branch: 'main' }) }],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/already shared/);
    // No gh call was ever made — refusal happens before any mechanical step.
    expect(calls.every((c) => c.cmd !== 'gh')).toBe(true);
  });
});

describe('runShare — unauthenticated', () => {
  it('returns the exact needs-you remedy tryPush\'s auth-needed row uses, without creating anything', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: new Error('not logged in') },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toBe('Run: gh auth login');
    expect(calls.some((c) => isGhRepoCreate(c.cmd, c.args))).toBe(false);
  });
});

describe('runShare — happy path passes --private', () => {
  it('creates a private repo by default, flips remote, pushes with -u', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isGhRepoCreate, response: '' },
        { match: isRemoteSet, response: JSON.stringify({ ok: true, remote: 'origin' }) },
        { match: isGitPushU, response: '' },
        { match: isGitRemoteGetUrl, response: 'https://github.com/acme/payments.git\n' },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('ok');
    expect(result.repoName).toBe('repo');
    expect(result.repoUrl).toBe('https://github.com/acme/payments.git');

    const createCall = calls.find((c) => isGhRepoCreate(c.cmd, c.args));
    expect(createCall?.args).toContain('--private');
    expect(createCall?.args).not.toContain('--public');

    // Ordering: repo create happens BEFORE the remote flip, which happens
    // BEFORE the first push — reversed, a created remote strands with no
    // retry path (see share.ts's function-level note).
    const order = calls.map((c) => (isGhRepoCreate(c.cmd, c.args) ? 'create' : isRemoteSet(c.cmd, c.args) ? 'flip' : isGitPushU(c.cmd, c.args) ? 'push' : null)).filter(Boolean);
    expect(order).toEqual(['create', 'flip', 'push']);
  });
});

describe('runShare — public without confirmation refuses', () => {
  it('never calls gh repo create when confirmedRepoName is missing', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isGhApiUser, response: 'acme-pm\n' },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' as string, visibility: 'public' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/acme-pm\/repo/);
    expect(calls.some((c) => isGhRepoCreate(c.cmd, c.args))).toBe(false);
  });
});

describe('runShare — public with wrong confirmation refuses', () => {
  it('never calls gh repo create when confirmedRepoName does not match owner/repo', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isGhApiUser, response: 'acme-pm\n' },
      ],
      calls,
    );
    const result = await runShare(
      { repoRoot: '/repo', mount: '/repo', visibility: 'public', confirmedRepoName: 'someone-else/repo' },
      { exec },
    );
    expect(result.state).toBe('needs-you');
    expect(calls.some((c) => isGhRepoCreate(c.cmd, c.args))).toBe(false);
  });
});

describe('runShare — public with correct confirmation succeeds and passes --public', () => {
  it('creates a public repo once confirmedRepoName exactly matches owner/repo', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isGhApiUser, response: 'acme-pm\n' },
        { match: isGhRepoCreate, response: '' },
        { match: isRemoteSet, response: JSON.stringify({ ok: true, remote: 'origin' }) },
        { match: isGitPushU, response: '' },
        { match: isGitRemoteGetUrl, response: 'https://github.com/acme-pm/payments.git\n' },
      ],
      calls,
    );
    const result = await runShare(
      { repoRoot: '/repo', mount: '/repo', repo: 'payments', visibility: 'public', confirmedRepoName: 'acme-pm/payments' },
      { exec },
    );
    expect(result.state).toBe('ok');
    const createCall = calls.find((c) => isGhRepoCreate(c.cmd, c.args));
    expect(createCall?.args).toContain('--public');
    expect(createCall?.args).not.toContain('--private');
  });
});

// ---------------------------------------------------------------------------
// integration test — real subprocesses, a fake `gh` on PATH, file:// bare
// remotes. Proves the full self-healing sequence offline (acceptance #4).
// ---------------------------------------------------------------------------

/** Writes an executable Node shim named "gh" that fakes just enough of the CLI for share.ts's sequence. */
function writeGhShim(shimDir: string, bareRemoteDir: string): void {
  const shimPath = path.join(shimDir, 'gh');
  const script = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const [, , cmd, sub] = process.argv;

if (cmd === 'auth' && sub === 'status') {
  process.exit(process.env.FAKE_GH_AUTH_FAIL === '1' ? 1 : 0);
}
if (cmd === 'api' && sub === 'user') {
  process.stdout.write('acme-pm\\n');
  process.exit(0);
}
if (cmd === 'repo' && sub === 'create') {
  const bare = process.env.FAKE_GH_BARE_DIR;
  execFileSync('git', ['init', '--bare', '-q', bare], { stdio: 'ignore' });
  try {
    execFileSync('git', ['remote', 'remove', 'origin'], { stdio: 'ignore' });
  } catch {}
  execFileSync('git', ['remote', 'add', 'origin', bare], { stdio: 'ignore' });
  if (process.env.FAKE_GH_BREAK_PUSH === '1') {
    // Simulate a remote that vanishes between creation and the first push —
    // this is the push-failure-degrade scenario.
    execFileSync('rm', ['-rf', bare], { stdio: 'ignore' });
  }
  process.exit(0);
}
process.exit(1);
`;
  fs.writeFileSync(shimPath, script);
  fs.chmodSync(shimPath, 0o755);
  void bareRemoteDir;
}

function shimEnv(shimDir: string, bareRemoteDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: `${shimDir}:${process.env.PATH}`,
    FAKE_GH_BARE_DIR: bareRemoteDir,
    ...extra,
  };
}

function makeShimExec(env: NodeJS.ProcessEnv): ShareExec {
  return (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env }).toString();
}

describe('runShare — integration, fake gh shim on PATH, offline', () => {
  it('happy path: shares private, flips remote, pushes with -u — verifiable end to end', async () => {
    repo = makeSyncRepo();
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-shim-'));
    const bareRemoteDir = path.join(shimDir, 'origin.git');
    writeGhShim(shimDir, bareRemoteDir);
    const env = shimEnv(shimDir, bareRemoteDir);

    const result = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot }, { exec: makeShimExec(env) });

    expect(result.state).toBe('ok');
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: origin$/m);

    const upstream = execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      cwd: repo.repoRoot,
      encoding: 'utf8',
    }).trim();
    expect(upstream).toBe('origin/main');

    const remoteLog = execFileSync('git', ['log', '--format=%s'], { cwd: bareRemoteDir, encoding: 'utf8' }).trim().split('\n');
    expect(remoteLog[0]).toBe('pdlc(stream): update tooling sync');

    fs.rmSync(shimDir, { recursive: true, force: true });
  });

  it('push-failure degrade: shim remote deleted -> needs-you, then a restored remote flushes on the next cmdSessionInit', async () => {
    repo = makeSyncRepo();
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-shim-'));
    const bareRemoteDir = path.join(shimDir, 'origin.git');
    writeGhShim(shimDir, bareRemoteDir);
    const breakEnv = shimEnv(shimDir, bareRemoteDir, { FAKE_GH_BREAK_PUSH: '1' });

    const result = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot }, { exec: makeShimExec(breakEnv) });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/saved locally/i);
    // Self-healing precondition: config is already flipped even though the push failed.
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: origin$/m);

    // Restore the remote (an empty bare repo, same as gh repo create would produce) and flush.
    execFileSync('git', ['init', '--bare', '-q', bareRemoteDir]);
    const flush = await cmdSessionInit(repo.repoRoot);
    expect(flush.pushed).toBe(true);

    const remoteLog = execFileSync('git', ['log', '--format=%s'], { cwd: bareRemoteDir, encoding: 'utf8' }).trim().split('\n');
    expect(remoteLog[0]).toBe('pdlc(stream): update tooling sync');

    fs.rmSync(shimDir, { recursive: true, force: true });
  });
});
