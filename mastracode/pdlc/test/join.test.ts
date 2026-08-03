// join.test.ts — ticket 16: `pdlc join` end to end. Builds a source repo with
// scaffoldValueStream, shares it to a real bare remote ("share-to-bare",
// mirroring what kb_share leaves behind), clones it via runJoinCommand, and
// asserts HEAD is unchanged, repo-local config/identity are set, and the
// checker is green — then a follow-up cmdCommit in the clone round-trips a
// push back to the bare remote (acceptance #3). Refusals: non-empty target
// dir, a clone that isn't a value stream, and a schema-ahead manifest.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdCommit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import {
  JoinInputError,
  parseJoinArgs,
  repoNameFromUrl,
  runJoinCommand,
  validateJoinUrl,
} from '../src/join.js';

const author = { name: 'PM Test', email: 'pm@example.com' };
const baseEnv = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

let workDir: string | undefined;

afterEach(() => {
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = baseEnv): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env }).trim();
}

/** Forces global git identity to be unset regardless of the host machine, and returns the env join should use. */
function envWithNoGlobalIdentity(dir: string): NodeJS.ProcessEnv {
  const emptyGlobal = path.join(dir, 'empty-global-gitconfig');
  fs.writeFileSync(emptyGlobal, '');
  return { ...baseEnv, GIT_CONFIG_GLOBAL: emptyGlobal };
}

/** Scaffolds a source repo, flips sync.yaml's remote to "origin" (what a real kb_share leaves behind), and pushes it to a fresh bare remote. */
function shareToBare(dirRoot: string): { repoRoot: string; bareRemote: string; headBeforeJoin: string } {
  const { repoRoot } = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(dirRoot, 'source'),
    },
    { author, env: baseEnv },
  );

  const syncYamlPath = path.join(repoRoot, '.pdlc', 'sync.yaml');
  fs.writeFileSync(syncYamlPath, fs.readFileSync(syncYamlPath, 'utf8').replace(/^remote: .*$/m, 'remote: origin'));
  git(repoRoot, ['add', '-A']);
  git(repoRoot, ['commit', '-m', 'pdlc(stream): update tooling sync']);

  const bareRemote = path.join(dirRoot, 'origin.git');
  execFileSync('git', ['clone', '--bare', repoRoot, bareRemote], { stdio: 'pipe', env: baseEnv });
  git(repoRoot, ['remote', 'add', 'origin', bareRemote]);
  git(repoRoot, ['push', '-u', 'origin', 'main']);

  const headBeforeJoin = git(repoRoot, ['rev-parse', 'HEAD']);
  return { repoRoot, bareRemote, headBeforeJoin };
}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

describe('parseJoinArgs', () => {
  it('takes the first non-flag token as the url and --dir as the target', () => {
    expect(parseJoinArgs(['https://example.com/acme/payments.git', '--dir', '/tmp/x'])).toEqual({
      url: 'https://example.com/acme/payments.git',
      dir: '/tmp/x',
    });
  });

  it('works with no --dir', () => {
    expect(parseJoinArgs(['git@github.com:acme/payments.git'])).toEqual({ url: 'git@github.com:acme/payments.git' });
  });
});

describe('validateJoinUrl', () => {
  it('refuses an empty link', () => {
    expect(() => validateJoinUrl('')).toThrow(JoinInputError);
    expect(() => validateJoinUrl(undefined)).toThrow(JoinInputError);
  });

  it('refuses something that does not look like a git url', () => {
    expect(() => validateJoinUrl('not a link at all')).toThrow(JoinInputError);
  });

  it('accepts https, git@, and ssh:// shapes', () => {
    expect(validateJoinUrl('https://github.com/acme/payments.git')).toBe('https://github.com/acme/payments.git');
    expect(validateJoinUrl('git@github.com:acme/payments.git')).toBe('git@github.com:acme/payments.git');
    expect(validateJoinUrl('ssh://git@github.com/acme/payments.git')).toBe('ssh://git@github.com/acme/payments.git');
  });
});

describe('repoNameFromUrl', () => {
  it('strips a trailing .git and takes the last path segment', () => {
    expect(repoNameFromUrl('https://github.com/acme/payments.git')).toBe('payments');
    expect(repoNameFromUrl('git@github.com:acme/payments.git')).toBe('payments');
    expect(repoNameFromUrl('file:///tmp/origin.git/')).toBe('origin');
  });
});

// ---------------------------------------------------------------------------
// happy path — round trip
// ---------------------------------------------------------------------------

describe('runJoinCommand — happy path (round trip)', () => {
  it('clones without committing, sets repo-local config + identity fallback, checker green, then a follow-up commit round-trips a push to the bare remote', async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-join-'));
    const { bareRemote, headBeforeJoin } = shareToBare(workDir);
    const targetDir = path.join(workDir, 'joined');
    const joinEnv = envWithNoGlobalIdentity(workDir);

    const askResponses = ['Joiner Name', 'joiner@example.com'];
    let askIdx = 0;
    const ask = async () => askResponses[askIdx++]!;

    const result = await runJoinCommand([`file://${bareRemote}`, '--dir', targetDir], { env: joinEnv, ask });
    expect(result.repoRoot).toBe(targetDir);

    // Zero commits — join is clone, never re-bootstrap.
    expect(git(targetDir, ['rev-parse', 'HEAD'], joinEnv)).toBe(headBeforeJoin);
    expect(git(targetDir, ['status', '--porcelain'], joinEnv)).toBe('');

    // The three repo-local configs scaffold.ts sets, which a clone does not inherit.
    expect(git(targetDir, ['config', 'pull.rebase'], joinEnv)).toBe('true');
    expect(git(targetDir, ['config', 'rebase.autoStash'], joinEnv)).toBe('false');
    expect(git(targetDir, ['config', 'push.default'], joinEnv)).toBe('current');

    // Identity fallback — asked for, since global was forced unset.
    expect(git(targetDir, ['config', 'user.name'], joinEnv)).toBe('Joiner Name');
    expect(git(targetDir, ['config', 'user.email'], joinEnv)).toBe('joiner@example.com');

    // Checker green — the exact committed copy, same as a joiner would run.
    expect(() =>
      execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: targetDir, env: joinEnv }),
    ).not.toThrow();

    // Round trip: a normal kb_commit-shaped transaction in the clone pushes
    // back to the same bare remote the sharer created (acceptance #3).
    const productMd = path.join(targetDir, 'products', 'checkout', 'product.md');
    fs.writeFileSync(productMd, fs.readFileSync(productMd, 'utf8').replace('The checkout product.', 'The checkout product, now joined.'));

    const commitResult = await cmdCommit(targetDir, { scope: 'products/checkout' });
    expect(commitResult.ok, JSON.stringify(commitResult)).toBe(true);
    expect(commitResult.pushed).toBe(true);

    const remoteLog = execFileSync('git', ['log', '--format=%s'], { cwd: bareRemote, encoding: 'utf8', env: joinEnv }).trim().split('\n');
    expect(remoteLog[0]).toContain('update product product');
  });
});

// ---------------------------------------------------------------------------
// refusals
// ---------------------------------------------------------------------------

describe('runJoinCommand — refusals', () => {
  it('refuses a non-empty target dir without attempting to clone', async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-join-'));
    const { bareRemote } = shareToBare(workDir);
    const targetDir = path.join(workDir, 'occupied');
    fs.mkdirSync(targetDir);
    fs.writeFileSync(path.join(targetDir, 'something'), 'already here');

    await expect(runJoinCommand([`file://${bareRemote}`, '--dir', targetDir], { env: baseEnv })).rejects.toThrow(JoinInputError);
    expect(fs.existsSync(path.join(targetDir, '.pdlc'))).toBe(false);
  });

  it('refuses a clone that is not a value stream (no .pdlc)', async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-join-'));
    const plainRepo = path.join(workDir, 'plain');
    fs.mkdirSync(plainRepo, { recursive: true });
    fs.writeFileSync(path.join(plainRepo, 'readme.txt'), 'hello');
    git(plainRepo, ['init', '-b', 'main']);
    git(plainRepo, ['config', 'user.name', author.name]);
    git(plainRepo, ['config', 'user.email', author.email]);
    git(plainRepo, ['add', '-A']);
    git(plainRepo, ['commit', '-m', 'init']);

    const bareRemote = path.join(workDir, 'plain.git');
    execFileSync('git', ['clone', '--bare', plainRepo, bareRemote], { stdio: 'pipe', env: baseEnv });

    const targetDir = path.join(workDir, 'joined-plain');
    await expect(runJoinCommand([`file://${bareRemote}`, '--dir', targetDir], { env: baseEnv })).rejects.toThrow(JoinInputError);
  });

  it('refuses a schema-ahead manifest ("update pdlc-studio")', async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-join-'));
    const { repoRoot } = scaffoldValueStream(
      {
        streamName: 'Payments',
        streamDesc: 'One value stream for every payments product.',
        productName: 'Checkout',
        productDesc: 'The checkout product.',
        targetDir: path.join(workDir, 'source-ahead'),
      },
      { author, env: baseEnv },
    );
    const manifestPath = path.join(repoRoot, '.pdlc', 'manifest.yaml');
    fs.writeFileSync(manifestPath, fs.readFileSync(manifestPath, 'utf8').replace(/^schema_version: .*$/m, 'schema_version: 999'));
    git(repoRoot, ['add', '-A']);
    git(repoRoot, ['commit', '-m', 'pdlc(stream): migrate schema 1 -> 999']);

    const bareRemote = path.join(workDir, 'origin-ahead.git');
    execFileSync('git', ['clone', '--bare', repoRoot, bareRemote], { stdio: 'pipe', env: baseEnv });

    const targetDir = path.join(workDir, 'joined-ahead');
    await expect(runJoinCommand([`file://${bareRemote}`, '--dir', targetDir], { env: baseEnv })).rejects.toThrow(/update pdlc-studio/);
  });
});
