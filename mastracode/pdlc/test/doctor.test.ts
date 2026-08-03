// doctor.test.ts — ticket 19: pdlc doctor. Five scenarios named in the
// ticket brief's Order section: restores a deleted dist asset, refuses to
// touch repo-owned content, reports (never overwrites) a committed
// hand-edit, no-ops on a healthy repo, and stops cold on a dirty tree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { runDoctor } from '../src/doctor.js';
import { cleanupSyncRepo, makeSyncRepo, type SyncRepo } from './fixtures/sync-repo.js';

const author = { name: 'PM Test', email: 'pm@example.com' };
const baseEnv = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: baseEnv }).trim();
}

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-doctor-'));
  const scaffolded = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, 'payments'),
    },
    { author, env: baseEnv },
  );
  repoRoot = scaffolded.repoRoot;
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('runDoctor — healthy repo', () => {
  it('a freshly scaffolded repo is a no-op "healthy" report', async () => {
    const report = await runDoctor({ repoRoot }, { env: baseEnv });
    expect(report.stopped).toBe(false);
    expect(report.healthy).toBe(true);
    expect(report.actionsTaken).toEqual([]);
    expect(report.assetFindings.every(f => f.status === 'ok')).toBe(true);
    expect(report.checkerFindings).toEqual([]);
  });
});

describe('runDoctor — dirty tree stops', () => {
  it('unsaved content changes stop doctor before any repair', async () => {
    const productMd = path.join(repoRoot, 'products', 'checkout', 'product.md');
    const before = fs.readFileSync(productMd, 'utf8');
    fs.writeFileSync(productMd, before.replace('The checkout product.', 'dirty content.'));

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.stopped).toBe(true);
    expect(report.stopReason).toBe('dirty-tree');
    expect(report.actionsTaken).toEqual([]);
    // Never touched — the dirty edit is exactly what the PM left behind.
    expect(fs.readFileSync(productMd, 'utf8')).toContain('dirty content.');
  });

  it('detects a dirty non-ASCII-named untracked path (git status -z, not quote-escaped newline porcelain)', async () => {
    fs.writeFileSync(path.join(repoRoot, '文件.md'), 'unsaved PM content\n');

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.stopped).toBe(true);
    expect(report.stopReason).toBe('dirty-tree');
    expect(report.lines.join('\n')).toContain('文件.md');
  });
});

describe('runDoctor — restores a deleted/corrupted dist-owned asset', () => {
  it('restores a deleted dist asset once confirmed', async () => {
    const assetPath = path.join(repoRoot, '.pdlc', 'okf-check.mjs');
    const original = fs.readFileSync(assetPath, 'utf8');
    fs.rmSync(assetPath);

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.stopped).toBe(false);
    expect(fs.existsSync(assetPath)).toBe(true);
    expect(fs.readFileSync(assetPath, 'utf8')).toBe(original);
    expect(report.actionsTaken.some(a => a.includes('.pdlc/okf-check.mjs'))).toBe(true);
    const finding = report.assetFindings.find(f => f.path === '.pdlc/okf-check.mjs');
    expect(finding?.status).toBe('restored');
    // The restore is a working-tree-only `git checkout` — nothing to commit.
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');
  });

  it('restores a corrupted (not missing) dist asset once confirmed', async () => {
    const assetPath = path.join(repoRoot, '.pdlc', 'hooks.json');
    const original = fs.readFileSync(assetPath, 'utf8');
    fs.writeFileSync(assetPath, '{ this is not valid json anymore');

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(fs.readFileSync(assetPath, 'utf8')).toBe(original);
    const finding = report.assetFindings.find(f => f.path === '.pdlc/hooks.json');
    expect(finding?.status).toBe('restored');
  });

  it('leaves the asset untouched (report-only) when the fix is declined', async () => {
    const assetPath = path.join(repoRoot, '.pdlc', 'okf-check.mjs');
    fs.rmSync(assetPath);

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'no' });
    expect(fs.existsSync(assetPath)).toBe(false);
    const finding = report.assetFindings.find(f => f.path === '.pdlc/okf-check.mjs');
    expect(finding?.status).toBe('restorable');
    expect(report.actionsTaken).toEqual([]);
  });
});

describe('runDoctor — hand-edited dist asset', () => {
  it('reports a committed hand-edit but never overwrites it', async () => {
    const assetPath = path.join(repoRoot, '.pdlc', 'hooks.json');
    const handEdited = '{\n  "hooks": {}\n}\n';
    fs.writeFileSync(assetPath, handEdited);
    git(repoRoot, ['add', '--', '.pdlc/hooks.json']);
    git(repoRoot, ['commit', '-m', 'hand-edit hooks.json for the test']);

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.stopped).toBe(false);
    // Never overwritten, even though `ask` would have said yes to anything.
    expect(fs.readFileSync(assetPath, 'utf8')).toBe(handEdited);
    const finding = report.assetFindings.find(f => f.path === '.pdlc/hooks.json');
    expect(finding?.status).toBe('hand-edited');
    expect(report.actionsTaken.some(a => a.includes('hooks.json'))).toBe(false);
  });
});

describe('runDoctor — --fix-indexes', () => {
  // Uses the richer conformant fixture (has an outcomes/ dir with frontmatter
  // to regenerate from) rather than scaffoldValueStream's minimal skeleton.
  let repo: SyncRepo | undefined;

  afterEach(() => {
    if (repo) cleanupSyncRepo(repo);
    repo = undefined;
  });

  it('regenerates a directory listing from frontmatter, gated on the checker staying green, in one confirmed commit', async () => {
    repo = makeSyncRepo();
    const outcomesIndex = path.join(repo.repoRoot, 'outcomes', 'index.md');
    fs.writeFileSync(outcomesIndex, '* [Stale bullet](./nope.md) - wrong\n');
    git(repo.repoRoot, ['add', '--', 'outcomes/index.md']);
    execFileSync('git', ['commit', '-m', 'pdlc(stream): corrupt index for the test', '--no-verify'], {
      cwd: repo.repoRoot,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });

    const headBefore = git(repo.repoRoot, ['rev-parse', 'HEAD']);
    const report = await runDoctor({ repoRoot: repo.repoRoot, fixIndexesDir: 'outcomes' }, { env: baseEnv, ask: async () => 'y' });

    expect(report.stopped).toBe(false);
    const regenerated = fs.readFileSync(outcomesIndex, 'utf8');
    expect(regenerated).toContain('[Increase weekly activation](./activation.md)');
    expect(regenerated).not.toContain('nope.md');
    expect(git(repo.repoRoot, ['rev-parse', 'HEAD'])).not.toBe(headBefore);
    expect(git(repo.repoRoot, ['log', '-1', '--format=%s'])).toBe('pdlc(stream): update index outcomes');
    expect(git(repo.repoRoot, ['status', '--porcelain'])).toBe('');
  });
});

describe('runDoctor — read-only skew gates every write path', () => {
  it('min_app-newer repo with --fix-indexes set never regenerates or commits, even when asked yes', async () => {
    const repo = makeSyncRepo();
    try {
      const typesYamlPath = path.join(repo.repoRoot, '.pdlc', 'schema', 'types.yaml');
      const rawTypesYaml = fs.readFileSync(typesYamlPath, 'utf8');
      fs.writeFileSync(typesYamlPath, rawTypesYaml.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));
      git(repo.repoRoot, ['add', '--', '.pdlc/schema/types.yaml']);
      execFileSync('git', ['commit', '-m', 'pdlc(stream): bump min_app for the test', '--no-verify'], {
        cwd: repo.repoRoot,
        env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
        stdio: 'pipe',
      });

      const outcomesIndex = path.join(repo.repoRoot, 'outcomes', 'index.md');
      const staleIndex = '* [Stale bullet](./nope.md) - wrong\n';
      fs.writeFileSync(outcomesIndex, staleIndex);
      git(repo.repoRoot, ['add', '--', 'outcomes/index.md']);
      execFileSync('git', ['commit', '-m', 'pdlc(stream): corrupt index for the test', '--no-verify'], {
        cwd: repo.repoRoot,
        env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
        stdio: 'pipe',
      });

      const headBefore = git(repo.repoRoot, ['rev-parse', 'HEAD']);
      const report = await runDoctor({ repoRoot: repo.repoRoot, fixIndexesDir: 'outcomes' }, { env: baseEnv, ask: async () => 'y' });

      expect(report.skew.mode).toBe('read-only');
      expect(report.stopped).toBe(false);
      expect(git(repo.repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
      expect(report.actionsTaken).toEqual([]);
      expect(fs.readFileSync(outcomesIndex, 'utf8')).toBe(staleIndex);
    } finally {
      cleanupSyncRepo(repo);
    }
  });

  it('a corrupted dist asset is reported restorable, never restored, on a read-only repo even when asked yes', async () => {
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const rawTypesYaml = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, rawTypesYaml.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));
    git(repoRoot, ['add', '--', '.pdlc/schema/types.yaml']);
    execFileSync('git', ['commit', '-m', 'pdlc(stream): bump min_app for the test', '--no-verify'], {
      cwd: repoRoot,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });

    const assetPath = path.join(repoRoot, '.pdlc', 'hooks.json');
    const original = fs.readFileSync(assetPath, 'utf8');
    fs.writeFileSync(assetPath, '{ this is not valid json anymore');

    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);
    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });

    expect(report.skew.mode).toBe('read-only');
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(report.actionsTaken).toEqual([]);
    expect(fs.readFileSync(assetPath, 'utf8')).not.toBe(original);
    const finding = report.assetFindings.find(f => f.path === '.pdlc/hooks.json');
    expect(finding?.status).toBe('restorable');
    expect(finding?.detail).not.toMatch(/git checkout/);
  });
});

describe('runDoctor — pdlc doctor:342 PM vocabulary (no git commands surfaced to a PM audience)', () => {
  it('the content-check recovery pointer never mentions git', async () => {
    const productMd = path.join(repoRoot, 'products', 'checkout', 'product.md');
    const broken = fs.readFileSync(productMd, 'utf8').replace(/^status: active$/m, '');
    fs.writeFileSync(productMd, broken);
    git(repoRoot, ['add', '--', 'products/checkout/product.md']);
    execFileSync('git', ['commit', '-m', 'pdlc(product): drop status for the test', '--no-verify'], {
      cwd: repoRoot,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.checkerFindings.length).toBeGreaterThan(0);
    expect(report.lines.join('\n')).not.toMatch(/git checkout/);
    expect(report.lines.join('\n')).toMatch(/kb_commit/);
  });
});

describe('runDoctor — applyCheckerUpdate (findings 4/6)', () => {
  function bumpCheckerVersionAndCommit(root: string, newVersion: string): void {
    const okfCheckPath = path.join(root, '.pdlc', 'okf-check.mjs');
    const raw = fs.readFileSync(okfCheckPath, 'utf8');
    fs.writeFileSync(okfCheckPath, raw.replace(/export const CHECKER_VERSION = '[^']+'/, `export const CHECKER_VERSION = '${newVersion}'`));
    git(root, ['add', '--', '.pdlc/okf-check.mjs']);
    execFileSync('git', ['commit', '-m', 'pdlc(stream): downgrade checker version for the test', '--no-verify'], {
      cwd: root,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });
  }

  it('an older committed CHECKER_VERSION with a green gate lands one commit', async () => {
    bumpCheckerVersionAndCommit(repoRoot, '0.0.1');
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });

    expect(report.skew.mode).toBe('checker-update-available');
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).not.toBe(headBefore);
    const commitsSince = git(repoRoot, ['rev-list', '--count', `${headBefore}..HEAD`]);
    expect(commitsSince).toBe('1');
    expect(git(repoRoot, ['log', '-1', '--format=%s'])).toMatch(/^pdlc\(stream\): update tooling okf-check /);
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');
    expect(report.actionsTaken.some(a => a.includes('okf-check.mjs'))).toBe(true);
  });

  it('an older committed CHECKER_VERSION with a red gate reverts both files, lands no commit, and never throws', async () => {
    bumpCheckerVersionAndCommit(repoRoot, '0.0.1');

    // Break repo content the (identical-logic) new checker will also flag red.
    const productMd = path.join(repoRoot, 'products', 'checkout', 'product.md');
    const broken = fs.readFileSync(productMd, 'utf8').replace(/^status: active$/m, '');
    fs.writeFileSync(productMd, broken);
    git(repoRoot, ['add', '--', 'products/checkout/product.md']);
    execFileSync('git', ['commit', '-m', 'pdlc(product): drop status for the test', '--no-verify'], {
      cwd: repoRoot,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });

    const okfCheckBefore = fs.readFileSync(path.join(repoRoot, '.pdlc', 'okf-check.mjs'), 'utf8');
    const manifestBefore = fs.readFileSync(path.join(repoRoot, '.pdlc', 'manifest.yaml'), 'utf8');
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });

    expect(report.skew.mode).toBe('checker-update-available');
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');
    expect(fs.readFileSync(path.join(repoRoot, '.pdlc', 'okf-check.mjs'), 'utf8')).toBe(okfCheckBefore);
    expect(fs.readFileSync(path.join(repoRoot, '.pdlc', 'manifest.yaml'), 'utf8')).toBe(manifestBefore);
    expect(report.actionsTaken.some(a => a.includes('okf-check.mjs'))).toBe(false);
    expect(report.lines.join('\n')).toMatch(/reverted/);
  });
});

describe('runDoctor — repo-owned content is never touched', () => {
  it('a committed change to a repo-owned file that breaks the checker is reported, never fixed', async () => {
    const productMd = path.join(repoRoot, 'products', 'checkout', 'product.md');
    const broken = fs.readFileSync(productMd, 'utf8').replace(/^status: active$/m, '');
    fs.writeFileSync(productMd, broken);
    git(repoRoot, ['add', '--', 'products/checkout/product.md']);
    // A repo-local checker-breaking commit isn't something scaffoldValueStream
    // itself would ever produce — bypass the "gate must stay green" precedent
    // deliberately here, this is the fixture setup, not doctor's own write path.
    execFileSync('git', ['commit', '-m', 'pdlc(product): drop status for the test', '--no-verify'], {
      cwd: repoRoot,
      env: { ...baseEnv, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
      stdio: 'pipe',
    });

    const report = await runDoctor({ repoRoot }, { env: baseEnv, ask: async () => 'y' });
    expect(report.stopped).toBe(false);
    expect(fs.readFileSync(productMd, 'utf8')).toBe(broken);
    expect(report.checkerFindings.length).toBeGreaterThan(0);
    expect(report.actionsTaken).toEqual([]);
    // product.md was never in the manifest's dist-owned asset list, so the
    // asset audit never even considers it.
    expect(report.assetFindings.some(f => f.path.includes('product.md'))).toBe(false);
  });
});
