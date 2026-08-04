// share.test.ts — ticket 16: runShare's injected-exec unit tests, plus
// full-sequence integration tests against a fake `gh` PATH shim (never real
// network — the shim `git init --bare`s a dir and wires it up as `origin`).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdSessionInit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { runShare, type ShareExec } from '../src/share.js';
import { cleanupSyncRepo, makeSyncRepo, readFile, setSyncYamlRemote, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

// Words that must never appear in a PM-facing `message` — the whole point of
// findings 1+4 is that raw `gh`/git stderr (which is full of this vocabulary)
// never gets spliced into PM copy. The `Run: gh auth login` / `Run: node
// .pdlc/pdlc-sync.mjs share-public` remedies are the sole, deliberate
// exceptions (literal commands the PM types verbatim) and are asserted
// separately, never through this matcher.
const GIT_VOCAB_RE = /\b(git|github|repository|push(?:ed|ing)?|remote|clone|commit(?:ted|ting)?)\b/i;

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
  /** A function response is invoked fresh on every matching call — use a closure to vary behavior across repeated calls to the same rule (e.g. an idempotency check that fails the first time, succeeds the second). */
  response: string | Error | (() => string | Error);
}

const isRemoteGet: FakeRule['match'] = (_cmd, args) => args[1] === 'remote' && args[2] === undefined;
const isRemoteSetPending: FakeRule['match'] = (_cmd, args) => args[1] === 'remote' && args[2] === '--set' && args[3] === 'pending';
const isRemoteSetOrigin: FakeRule['match'] = (_cmd, args) => args[1] === 'remote' && args[2] === '--set' && args[3] === 'origin';
const isGhAuthStatus: FakeRule['match'] = (cmd, args) => cmd === 'gh' && args[0] === 'auth' && args[1] === 'status';
const isGhRepoCreate: FakeRule['match'] = (cmd, args) => cmd === 'gh' && args[0] === 'repo' && args[1] === 'create';
const isGitPushU: FakeRule['match'] = (cmd, args) => cmd === 'git' && args[0] === 'push' && args[1] === '-u';
const isGitRemoteGetUrl: FakeRule['match'] = (cmd, args) => cmd === 'git' && args.join(' ') === 'remote get-url origin';

/** Builds a fake ShareExec from an ordered rule list of canned responses; records every call for assertion. */
function fakeExec(rules: FakeRule[], calls: Call[]): ShareExec {
  return (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd });
    const rule = rules.find((r) => r.match(cmd, args));
    if (!rule) throw new Error(`fakeExec: no canned response for "${cmd} ${args.join(' ')}"`);
    const response = typeof rule.response === 'function' ? rule.response() : rule.response;
    if (response instanceof Error) throw response;
    return response;
  };
}

/** The default step-4a response: sync.yaml's `remote` flips to "pending". */
const pendingOk = () => JSON.stringify({ ok: true, remote: 'pending' });
/** The default step-5 response: sync.yaml's `remote` flips to "origin". */
const originOk = () => JSON.stringify({ ok: true, remote: 'origin' });

/** A `git remote get-url origin` responder: throws "no such remote" on the first (pre-create idempotency check) call, then returns a URL for repoName on every call after — models a fresh (non-retried) share. */
function freshOriginGetUrl(repoName: string): FakeRule['response'] {
  let calls = 0;
  return () => {
    calls++;
    if (calls === 1) return new Error("fatal: No such remote 'origin'");
    return `https://github.com/acme/${repoName}.git\n`;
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
  it('marks pending, creates a private repo by default, flips remote, pushes with -u', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isRemoteSetPending, response: pendingOk },
        { match: isGitRemoteGetUrl, response: freshOriginGetUrl('repo') },
        { match: isGhRepoCreate, response: '' },
        { match: isRemoteSetOrigin, response: originOk },
        { match: isGitPushU, response: '' },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('ok');
    expect(result.repoName).toBe('repo');
    expect(result.repoUrl).toBe('https://github.com/acme/repo.git');

    const createCall = calls.find((c) => isGhRepoCreate(c.cmd, c.args));
    expect(createCall?.args).toContain('--private');
    expect(createCall?.args).not.toContain('--public');

    // Ordering (finding 3): pending is recorded BEFORE the repo is created,
    // which happens BEFORE the remote flip, which happens BEFORE the first
    // push — any other order leaves a crash window with no retry path (see
    // share.ts's function-level note).
    const order = calls
      .map((c) =>
        isRemoteSetPending(c.cmd, c.args)
          ? 'pending'
          : isGhRepoCreate(c.cmd, c.args)
            ? 'create'
            : isRemoteSetOrigin(c.cmd, c.args)
              ? 'flip'
              : isGitPushU(c.cmd, c.args)
                ? 'push'
                : null,
      )
      .filter(Boolean);
    expect(order).toEqual(['pending', 'create', 'flip', 'push']);
  });
});

describe('runShare — public always refuses (spec invariant 5, findings 4)', () => {
  it('refuses outright, attempting nothing mechanical, and hands back the one PM-run command', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo', visibility: 'public' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toBe('Run: node .pdlc/pdlc-sync.mjs share-public');
    expect(calls.some((c) => isGhRepoCreate(c.cmd, c.args))).toBe(false);
    expect(calls.some((c) => isRemoteSetPending(c.cmd, c.args) || isRemoteSetOrigin(c.cmd, c.args))).toBe(false);
    expect(calls.some((c) => isGitPushU(c.cmd, c.args))).toBe(false);
  });

  it('has no input shape that can talk it into creating anything public — repo/cadence alongside visibility:"public" still just refuses', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
      ],
      calls,
    );
    const result = await runShare(
      { repoRoot: '/repo', mount: '/repo', repo: 'payments', visibility: 'public', cadence: 'session-end' },
      { exec },
    );
    expect(result.state).toBe('needs-you');
    expect(result.message).toBe('Run: node .pdlc/pdlc-sync.mjs share-public');
    expect(calls.some((c) => isGhRepoCreate(c.cmd, c.args))).toBe(false);
  });
});

describe('runShare — name taken suggests alternatives (issues/12 §11, finding 2)', () => {
  it('detects gh\'s already-exists failure and returns 2-3 concrete alternatives, pushing nothing', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isRemoteSetPending, response: pendingOk },
        { match: isGitRemoteGetUrl, response: new Error("fatal: No such remote 'origin'") },
        // Realistic gh stderr for a name collision.
        { match: isGhRepoCreate, response: new Error('GraphQL: Name already exists on this account (createRepository)') },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo', repo: 'payments' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).toContain('payments-2');
    expect(result.message).toContain('payments-team');
    expect(result.message).not.toMatch(GIT_VOCAB_RE);
    expect(result.detail).toMatch(/already exists/i);
    // Never pushes an unconfirmed alternative — no flip, no push.
    expect(calls.some((c) => isRemoteSetOrigin(c.cmd, c.args))).toBe(false);
    expect(calls.some((c) => isGitPushU(c.cmd, c.args))).toBe(false);
  });
});

describe('runShare — PM-facing failures never splice in raw gh/git stderr (findings 1+4)', () => {
  it('already-shared-check failure: message is PM-language, detail carries the raw error', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [{ match: isRemoteGet, response: new Error("Error: spawn .pdlc/pdlc-sync.mjs ENOENT (git worktree not initialized)") }],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(GIT_VOCAB_RE);
    expect(result.detail).toMatch(/ENOENT/);
  });

  it('create failure (non-name-taken): message is PM-language, detail carries the raw gh stderr', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isRemoteSetPending, response: pendingOk },
        { match: isGitRemoteGetUrl, response: new Error("fatal: No such remote 'origin'") },
        { match: isGhRepoCreate, response: new Error('HTTP 401: Bad credentials (https://api.github.com/user/repos)') },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(GIT_VOCAB_RE);
    expect(result.detail).toMatch(/Bad credentials/);
  });

  it('flip-record failure after a successful create: message is PM-language, detail carries the raw error', async () => {
    const calls: Call[] = [];
    const exec = fakeExec(
      [
        { match: isRemoteGet, response: JSON.stringify({ ok: true, remote: 'none', branch: 'main' }) },
        { match: isGhAuthStatus, response: '' },
        { match: isRemoteSetPending, response: pendingOk },
        { match: isGitRemoteGetUrl, response: new Error("fatal: No such remote 'origin'") },
        { match: isGhRepoCreate, response: '' },
        { match: isRemoteSetOrigin, response: new Error("Error: EACCES: permission denied, open '.pdlc/sync.yaml'") },
      ],
      calls,
    );
    const result = await runShare({ repoRoot: '/repo', mount: '/repo' }, { exec });
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(GIT_VOCAB_RE);
    expect(result.detail).toMatch(/EACCES/);
  });
});

// ---------------------------------------------------------------------------
// integration tests — real subprocesses, a fake `gh` on PATH, file:// bare
// remotes. Prove the full self-healing sequence offline (acceptance #4).
// ---------------------------------------------------------------------------

/**
 * Writes an executable Node shim named "gh" that fakes just enough of the
 * CLI for share.ts's sequence — including `repo view` (findings 2+3), which
 * the provenance/privacy check runs against any pre-existing `origin`
 * before ever reusing it.
 */
function writeGhShim(shimDir: string, bareRemoteDir: string): void {
  const shimPath = path.join(shimDir, 'gh');
  const script = `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const [, , cmd, sub] = process.argv;

if (cmd === 'auth' && sub === 'status') {
  process.exit(process.env.FAKE_GH_AUTH_FAIL === '1' ? 1 : 0);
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
if (cmd === 'repo' && sub === 'view') {
  process.stdout.write(JSON.stringify({
    visibility: process.env.FAKE_GH_VISIBILITY || 'PRIVATE',
    viewerPermission: process.env.FAKE_GH_VIEWER_PERMISSION || 'ADMIN',
  }));
  process.exit(process.env.FAKE_GH_VIEW_FAIL === '1' ? 1 : 0);
}
process.exit(1);
`;
  fs.writeFileSync(shimPath, script);
  fs.chmodSync(shimPath, 0o755);
  void bareRemoteDir;
}

/**
 * Wraps a `ShareExec` so `git remote get-url origin` reports a fixed
 * github.com URL, while every other command (including the real push/fetch
 * that actually needs to reach the local bare remote) passes straight
 * through unchanged. This is what lets these offline tests satisfy the
 * new provenance check (findings 2+3, which requires a real github.com host)
 * without a real GitHub remote ever existing — `git remote get-url`
 * transparently expands any `url.<x>.insteadOf` rewrite, which would defeat
 * a rewrite-based approach, so faking the reported URL directly at this
 * layer is the simplest thing that's still honest about what's exercised.
 */
function withFakeGithubOriginUrl(base: ShareExec, githubUrl: string): ShareExec {
  return (cmd, args, cwd, env) => {
    if (isGitRemoteGetUrl(cmd, args)) return `${githubUrl}\n`;
    return base(cmd, args, cwd, env);
  };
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
  return (cmd, args, cwd, callEnv) =>
    execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...callEnv } }).toString();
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

  it('crash between create and flip (finding 3): the retry finds a verified origin already wired, skips re-creating it, and finishes idempotently', async () => {
    repo = makeSyncRepo();
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-shim-'));
    const bareRemoteDir = path.join(shimDir, 'origin.git');
    writeGhShim(shimDir, bareRemoteDir);
    const env = shimEnv(shimDir, bareRemoteDir);
    // Findings 2+3: the retry's provenance check requires a real
    // github.com origin URL — fake the `git remote get-url origin` report
    // (see withFakeGithubOriginUrl) while every real git operation still
    // reaches the local bare dir, and the shim answers `gh repo view` with
    // PRIVATE/ADMIN so the check passes for this legitimate retry.
    const githubUrl = 'https://github.com/acme/origin.git';

    // First attempt: everything runs for real (gh repo create really wires
    // up "origin" locally) EXCEPT the very next step — flipping sync.yaml's
    // `remote` to "origin" — which is made to throw, simulating a process
    // crash landing exactly in the gap this finding is about.
    // No URL faking needed on this first attempt: "origin" genuinely
    // doesn't exist yet, so `git remote get-url origin` naturally throws
    // and `gh repo create` really runs, wiring up a real local origin —
    // exactly what the retry below needs to find already there.
    let flipAttempts = 0;
    const crashOnFirstFlipExec: ShareExec = (cmd, args, cwd, callEnv) => {
      if (isRemoteSetOrigin(cmd, args)) {
        flipAttempts++;
        if (flipAttempts === 1) throw new Error('simulated crash: process died before the origin flip landed');
      }
      return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...callEnv } }).toString();
    };

    // repoName "origin" matches the fake github.com URL's basename
    // (acme/origin.git) so step 4b's "does the existing origin match what
    // we're about to (re)create" check has something real to compare.
    const first = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot, repo: 'origin' }, { exec: crashOnFirstFlipExec });
    expect(first.state).toBe('needs-you');
    // Retriable, not stranded: remote is "pending" (from step 4a), and the
    // remote repo really was created and wired up locally as "origin".
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: pending$/m);
    const originUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(originUrl).toBe(bareRemoteDir);

    // Retry: a plain shim exec, counting `gh repo create` invocations —
    // idempotent step 4b must skip it entirely this time.
    let createCalls = 0;
    const retryExec: ShareExec = withFakeGithubOriginUrl((cmd, args, cwd, callEnv) => {
      if (isGhRepoCreate(cmd, args)) createCalls++;
      return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...callEnv } }).toString();
    }, githubUrl);
    const second = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot, repo: 'origin' }, { exec: retryExec });
    expect(second.state, JSON.stringify(second)).toBe('ok');
    expect(createCalls).toBe(0);
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: origin$/m);

    const upstream = execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
      cwd: repo.repoRoot,
      encoding: 'utf8',
    }).trim();
    expect(upstream).toBe('origin/main');

    fs.rmSync(shimDir, { recursive: true, force: true });
  });

  it('planted non-GitHub origin with matching basename refuses and never pushes (findings 2+3)', async () => {
    repo = makeSyncRepo();
    // Plant a plain non-GitHub "origin" whose basename happens to match the
    // repo name, marking sync.yaml "pending" first (so the "remote must be
    // pending" leg alone can't be what trips the refusal) to isolate the
    // GitHub-host check.
    const plantedBareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-planted-origin-'));
    execFileSync('git', ['init', '--bare', '-q', path.join(plantedBareDir, 'payments.git')]);
    execFileSync('git', ['remote', 'add', 'origin', path.join(plantedBareDir, 'payments.git')], { cwd: repo.repoRoot });
    setSyncYamlRemote(repo.repoRoot, 'pending');

    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-shim-'));
    const bareRemoteDir = path.join(shimDir, 'origin.git');
    // A shim whose `repo create`/`repo view` branches would prove a bug in
    // this test's expectations if ever reached — the refusal must happen
    // before either is called.
    const shimPath = path.join(shimDir, 'gh');
    fs.writeFileSync(
      shimPath,
      `#!/usr/bin/env node
const [, , cmd, sub] = process.argv;
if (cmd === 'auth' && sub === 'status') process.exit(0);
process.exit(1); // repo create / repo view must never be reached
`,
    );
    fs.chmodSync(shimPath, 0o755);
    const env = shimEnv(shimDir, bareRemoteDir);

    const result = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot, repo: 'payments' }, { exec: makeShimExec(env) });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/unexpected remote/i);
    expect(result.message).toContain(path.join(plantedBareDir, 'payments.git'));

    // Never pushed — remote is still "pending", never flipped to "origin".
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: pending$/m);

    fs.rmSync(plantedBareDir, { recursive: true, force: true });
    fs.rmSync(shimDir, { recursive: true, force: true });
  });

  it('matching-basename origin that is PUBLIC refuses and never pushes (findings 2+3)', async () => {
    repo = makeSyncRepo();
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-shim-'));
    const bareRemoteDir = path.join(shimDir, 'origin.git');
    writeGhShim(shimDir, bareRemoteDir);
    const githubUrl = 'https://github.com/acme/payments.git';
    execFileSync('git', ['remote', 'add', 'origin', githubUrl], { cwd: repo.repoRoot });
    setSyncYamlRemote(repo.repoRoot, 'pending');

    const env = shimEnv(shimDir, bareRemoteDir, { FAKE_GH_VISIBILITY: 'PUBLIC' });

    const result = await runShare({ repoRoot: repo.repoRoot, mount: repo.repoRoot, repo: 'payments' }, { exec: makeShimExec(env) });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/unexpected remote/i);

    // Never pushed — remote is still "pending", never flipped to "origin".
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: pending$/m);

    fs.rmSync(shimDir, { recursive: true, force: true });
  });
});
