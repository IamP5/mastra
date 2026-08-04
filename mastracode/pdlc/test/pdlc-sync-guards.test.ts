import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cmdApproveReady, cmdCommit, cmdRemote, cmdSharePublic, cmdTracker, guardGit, stopGuard } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, setSyncYamlRemote, writeFile, type SyncRepo } from './fixtures/sync-repo';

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
    // Recover/session-init/approve-ready are human-only landing paths for
    // the ready-edge flip (finding 2) — an agent shelling out directly to
    // pdlc-sync.mjs itself must be denied too, same chokepoint as raw git.
    'node .pdlc/pdlc-sync.mjs recover',
    'node .pdlc/pdlc-sync.mjs recover --json',
    'node .pdlc/pdlc-sync.mjs session-init',
    'node .pdlc/pdlc-sync.mjs session-init --json',
    'node .pdlc/pdlc-sync.mjs approve-ready cross-product-adoption',
    // share-public is the human-only landing path for the public-visibility
    // flip (finding 4) — same chokepoint, denied for the same reason.
    'node .pdlc/pdlc-sync.mjs share-public',
  ];

  it.each(deniedCommands)('denies: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBe('block');
    expect(result.reason).toMatch(/kb_commit/);
  });

  // Findings 1+4: quoting the subcommand token defeats the deny regexes'
  // `\s+` adjacency requirement even though a real shell strips the quotes
  // transparently before exec, producing an argv identical to the
  // unquoted, already-blocked form. guardGit must normalize (strip
  // `"`/`'`/`\`) before testing, so these quoted forms are caught too.
  const quotedBypassCommands = [
    'node ".pdlc/pdlc-sync.mjs" remote --set origin',
    'node .pdlc/pdlc-sync.mjs "remote" --set origin',
    "node .pdlc/pdlc-sync.mjs 'remote' --set origin",
    'git "push" origin main',
  ];

  it.each(quotedBypassCommands)('denies the quoted bypass form: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBe('block');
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
    'node .pdlc/pdlc-sync.mjs commit --scope products/checkout --body "please recover this later"', // "recover" in unrelated prose must not false-positive
    'node .pdlc/pdlc-sync.mjs push',
    'node .pdlc/pdlc-sync.mjs tracker --json',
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

describe('pdlc-sync: guardGit — denies raw gh lifecycle/visibility changes (findings 0+5)', () => {
  const deniedGhCommands = [
    'gh repo edit acme/payments --visibility public --accept-visibility-change-consequences',
    'gh repo create x --public --source=. --remote=origin --push',
    'gh repo delete acme/payments --yes',
    'gh repo archive acme/payments',
    'gh api repos/acme/payments -X PATCH -F visibility=public',
    'gh api repos/acme/payments -X PATCH -F private=false',
    'gh api repos/acme/payments -X DELETE',
    // Quoted-form bypass of the same gh guard.
    'gh repo "edit" acme/payments --visibility public --accept-visibility-change-consequences',
  ];

  it.each(deniedGhCommands)('denies: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBe('block');
    expect(result.reason).toMatch(/share-public/);
  });

  const allowedGhCommands = [
    // The one legitimate gh api mutation this guard must keep open — the
    // teammate-invite step harness/skills/pdlc-share/SKILL.md instructs.
    'gh api repos/acme/payments/collaborators/someone -X PUT',
    'gh repo view acme/payments --json visibility,viewerPermission',
    'gh auth status',
  ];

  it.each(allowedGhCommands)('allows: %s', (command) => {
    const result = guardGit({ tool_input: { command } });
    expect(result.decision).toBeUndefined();
  });
});

describe('pdlc-sync: cmdRemote — --set requires the share-flow handshake (findings 1+4)', () => {
  const originalEnv = process.env.PDLC_SHARE_FLOW;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.PDLC_SHARE_FLOW;
    else process.env.PDLC_SHARE_FLOW = originalEnv;
  });

  it('read-only (no --set) stays open without the handshake', () => {
    repo = makeSyncRepo();
    delete process.env.PDLC_SHARE_FLOW;
    const result = cmdRemote(repo.repoRoot, {});
    expect(result.ok).toBe(true);
  });

  it('refuses --set without PDLC_SHARE_FLOW=1, leaving sync.yaml untouched', () => {
    repo = makeSyncRepo();
    delete process.env.PDLC_SHARE_FLOW;
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdRemote(repo.repoRoot, { set: 'origin' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/share flow/);

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: none$/m);
  });

  it('succeeds with --set when PDLC_SHARE_FLOW=1', () => {
    repo = makeSyncRepo();
    process.env.PDLC_SHARE_FLOW = '1';

    const result = cmdRemote(repo.repoRoot, { set: 'origin' });
    expect(result.ok).toBe(true);
    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^remote: origin$/m);
  });
});

describe('pdlc-sync: cmdTracker — self-committing get/set for sync.yaml\'s "tracker" key', () => {
  it('get defaults to "none" on a freshly-bootstrapped repo', () => {
    repo = makeSyncRepo();
    const result = cmdTracker(repo.repoRoot, {});
    expect(result).toEqual({ ok: true, tracker: 'none' });
  });

  it('set writes the key, self-commits with the exact subject, and stages only .pdlc/sync.yaml', () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdTracker(repo.repoRoot, { set: 'acme/checkout' });
    expect(result.ok).toBe(true);
    expect(result.tracker).toBe('acme/checkout');
    expect(result.subject).toBe('pdlc(stream): update tooling sync');
    expect(gitLogSubjects(repo.repoRoot)[0]).toBe('pdlc(stream): update tooling sync');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).not.toBe(before);

    const changedFiles = execFileSync('git', ['diff', '--name-only', `${before}..${after}`], { cwd: repo.repoRoot, encoding: 'utf8' }).trim().split('\n');
    expect(changedFiles).toEqual(['.pdlc/sync.yaml']);

    expect(readFile(repo.repoRoot, '.pdlc/sync.yaml')).toMatch(/^tracker: acme\/checkout$/m);
    expect(cmdTracker(repo.repoRoot, {}).tracker).toBe('acme/checkout');
  });

  it('refuses a malformed repo shape, and leaves HEAD unchanged', () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = cmdTracker(repo.repoRoot, { set: 'not-a-valid-repo' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
  });
});

/** Temporarily forces process.stdin/stdout.isTTY to simulate (or not simulate) an interactive shell, restoring the original descriptors afterward. */
function withTty<T>(value: boolean, fn: () => T): T {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { value, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true });
  try {
    return fn();
  } finally {
    if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
    else delete (process.stdin as unknown as Record<string, unknown>).isTTY;
    if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
    else delete (process.stdout as unknown as Record<string, unknown>).isTTY;
  }
}

describe('pdlc-sync: cmdApproveReady — the human-only landing path for the ready-edge flip (finding 2)', () => {
  const specRel = 'products/checkout/specs/cross-product-adoption.md';

  async function grillTheSpec(root: string) {
    writeFile(root, specRel, readFile(root, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(root, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);
  }

  it('refuses outside an interactive TTY — agent execute_command is always non-TTY, so it can never invoke this even without guardGit', async () => {
    repo = makeSyncRepo();
    await grillTheSpec(repo.repoRoot);
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = await withTty(false, () => cmdApproveReady(repo.repoRoot, 'cross-product-adoption'));
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/interactive terminal/);

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
  });

  it('with an interactive TTY, lands only the named spec\'s ready flip, nothing else', async () => {
    repo = makeSyncRepo();
    await grillTheSpec(repo.repoRoot);
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = await withTty(true, () => cmdApproveReady(repo.repoRoot, 'cross-product-adoption'));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toContain('spec cross-product-adoption');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).not.toBe(before);
    expect(readFile(repo.repoRoot, specRel)).toContain('status: ready');
    const changedFiles = execFileSync('git', ['diff', '--name-only', `${before}..${after}`], { cwd: repo.repoRoot, encoding: 'utf8' })
      .trim()
      .split('\n');
    expect(changedFiles).toEqual([specRel]);
  });

  it('refuses when there is no uncommitted ready flip for the given spec id, and leaves HEAD unchanged', async () => {
    repo = makeSyncRepo();
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();

    const result = await withTty(true, () => cmdApproveReady(repo.repoRoot, 'cross-product-adoption'));
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');

    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(after).toBe(before);
  });
});

/** Feeds `value` back as the sole `fs.readFileSync(0, ...)` call inside `fn` (cmdSharePublic's live confirmation prompt), leaving every other `fs.readFileSync` call untouched. */
async function withStdin<T>(value: string, fn: () => Promise<T>): Promise<T> {
  const original = fs.readFileSync.bind(fs);
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === 0) return value as unknown as ReturnType<typeof fs.readFileSync>;
    return original(...(args as Parameters<typeof original>));
  }) as typeof fs.readFileSync);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

/** Writes a `gh` shim on PATH covering just `repo view --json nameWithOwner` and `repo edit ... --visibility public` — the two calls cmdSharePublic makes. */
function writeGhViewEditShim(shimDir: string, nameWithOwner: string): void {
  const shimPath = path.join(shimDir, 'gh');
  const script = `#!/usr/bin/env node
const [, , cmd, sub] = process.argv;
if (cmd === 'repo' && sub === 'view') {
  process.stdout.write(${JSON.stringify(nameWithOwner)} + '\\n');
  process.exit(0);
}
if (cmd === 'repo' && sub === 'edit') {
  process.exit(0);
}
process.exit(1);
`;
  fs.writeFileSync(shimPath, script);
  fs.chmodSync(shimPath, 0o755);
}

describe('pdlc-sync: cmdSharePublic — the human-only public-visibility flip (finding 4, spec invariant 5)', () => {
  const nameWithOwner = 'acme-pm/payments';
  let shimDir: string;
  let originalPath: string | undefined;

  function installShim() {
    shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-view-edit-shim-'));
    writeGhViewEditShim(shimDir, nameWithOwner);
    originalPath = process.env.PATH;
    process.env.PATH = `${shimDir}:${process.env.PATH}`;
  }

  function removeShim() {
    if (originalPath !== undefined) process.env.PATH = originalPath;
    if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true });
  }

  it('refuses outside an interactive TTY, without touching gh or stdin at all', async () => {
    repo = makeSyncRepo();
    setSyncYamlRemote(repo.repoRoot, 'origin');

    const result = await withTty(false, () => cmdSharePublic(repo!.repoRoot));
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/interactive terminal/);
  });

  it('refuses when the value stream is not shared yet', async () => {
    repo = makeSyncRepo(); // remote defaults to "none"
    const result = await withTty(true, () => cmdSharePublic(repo!.repoRoot));
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/not shared yet/);
  });

  it('with a TTY and the exact typed confirmation, flips visibility to public', async () => {
    repo = makeSyncRepo();
    setSyncYamlRemote(repo.repoRoot, 'origin');
    installShim();
    try {
      const result = await withTty(true, () => withStdin(`${nameWithOwner}\n`, () => cmdSharePublic(repo!.repoRoot)));
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.state).toBe('ok');
      expect(result.repo).toBe(nameWithOwner);
      expect(result.visibility).toBe('public');
    } finally {
      removeShim();
    }
  });

  it('a mismatched (or empty) typed confirmation refuses and never calls gh repo edit', async () => {
    repo = makeSyncRepo();
    setSyncYamlRemote(repo.repoRoot, 'origin');
    // A shim whose `repo edit` branch would throw if ever reached, proving it's never called.
    const strictShimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-gh-strict-shim-'));
    const shimPath = path.join(strictShimDir, 'gh');
    fs.writeFileSync(
      shimPath,
      `#!/usr/bin/env node
const [, , cmd, sub] = process.argv;
if (cmd === 'repo' && sub === 'view') { process.stdout.write(${JSON.stringify(nameWithOwner)} + '\\n'); process.exit(0); }
process.exit(1); // any other call (e.g. "repo edit") is a bug in this test's expectations
`,
    );
    fs.chmodSync(shimPath, 0o755);
    const originalPathValue = process.env.PATH;
    process.env.PATH = `${strictShimDir}:${process.env.PATH}`;
    try {
      const result = await withTty(true, () => withStdin('someone-else/payments\n', () => cmdSharePublic(repo!.repoRoot)));
      expect(result.ok).toBe(false);
      expect(result.state).toBe('refused');
      expect(result.reason).toMatch(/did not match/);
    } finally {
      process.env.PATH = originalPathValue;
      fs.rmSync(strictShimDir, { recursive: true, force: true });
    }
  });
});
