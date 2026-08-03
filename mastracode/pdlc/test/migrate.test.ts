// migrate.test.ts — ticket 19: pdlc migrate. Uses a fixture migration step
// (001-to-2, and a second 002-to-3 for the sequential-steps test) — none
// ships for real (schema is frozen at 1).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { runMigrate } from '../src/migrate.js';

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
let migrationsDir: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-migrate-'));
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
  migrationsDir = path.join(workDir, 'migrations');
  fs.mkdirSync(migrationsDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

/** A no-op step: types.yaml/pdlc_schema bumps are handled by migrate.ts itself. */
function writeStep(id: string, opts: { breakChecker?: boolean } = {}): void {
  const dir = path.join(migrationsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'migrate.md'), `# ${id}\n\nA test migration step.\n`);
  const rewrite = opts.breakChecker
    ? [
        "import fs from 'node:fs';",
        "const p = 'products/checkout/product.md';",
        "fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^status: active$/m, ''));",
        '',
      ].join('\n')
    : "// no-op rewrite for the test\n";
  fs.writeFileSync(path.join(dir, 'rewrite.mjs'), rewrite);
}

describe('runMigrate — human-only edge', () => {
  it('refuses outside an interactive terminal', async () => {
    writeStep('001-to-2');
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: false, ask: async () => 'migrate' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.stepsApplied).toEqual([]);
  });

  it('refuses without an ask function even if isTTY is forced true', async () => {
    writeStep('001-to-2');
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
  });
});

describe('runMigrate — confirm-gated', () => {
  it('does nothing when the typed confirmation does not match', async () => {
    writeStep('001-to-2');
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'nope' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.stepsApplied).toEqual([]);
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');
  });
});

describe('runMigrate — one commit, reserved message', () => {
  it('lands exactly one commit with the reserved migrate message', async () => {
    writeStep('001-to-2');
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'migrate' });

    expect(result.ok).toBe(true);
    expect(result.stepsApplied).toEqual(['001-to-2']);

    const commitsSince = git(repoRoot, ['rev-list', '--count', `${headBefore}..HEAD`]);
    expect(commitsSince).toBe('1');
    expect(git(repoRoot, ['log', '-1', '--format=%s'])).toBe('pdlc(stream): migrate schema 1 -> 2');
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');

    const typesYaml = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
    expect(typesYaml).toMatch(/^schema_version: 2$/m);

    const rootIndex = fs.readFileSync(path.join(repoRoot, 'index.md'), 'utf8');
    expect(rootIndex).toMatch(/^pdlc_schema: 2$/m);
    const productIndex = fs.readFileSync(path.join(repoRoot, 'products', 'checkout', 'index.md'), 'utf8');
    expect(productIndex).toMatch(/^pdlc_schema: 2$/m);

    expect(fs.existsSync(path.join(repoRoot, '.pdlc', 'migrations', '001-to-2', 'migrate.md'))).toBe(true);
  });
});

describe('runMigrate — sequential steps', () => {
  it('applies shipped steps in order, one commit each', async () => {
    writeStep('001-to-2');
    writeStep('002-to-3');
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'migrate' });

    expect(result.ok).toBe(true);
    expect(result.stepsApplied).toEqual(['001-to-2', '002-to-3']);
    const subjects = git(repoRoot, ['log', '--format=%s']).split('\n');
    expect(subjects[0]).toBe('pdlc(stream): migrate schema 2 -> 3');
    expect(subjects[1]).toBe('pdlc(stream): migrate schema 1 -> 2');

    const typesYaml = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
    expect(typesYaml).toMatch(/^schema_version: 3$/m);
  });
});

describe('runMigrate — red-abort restores a clean tree', () => {
  it('a step that leaves the checker red is fully reverted, no commit lands', async () => {
    writeStep('001-to-2', { breakChecker: true });
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);

    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'migrate' });

    expect(result.ok).toBe(false);
    expect(result.state).toBe('aborted');
    expect(result.stepsApplied).toEqual([]);
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');

    const typesYaml = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
    expect(typesYaml).toMatch(/^schema_version: 1$/m);
    // The migrations dir this step would have created must not survive either.
    expect(fs.existsSync(path.join(repoRoot, '.pdlc', 'migrations', '001-to-2'))).toBe(false);
  });
});

describe('runMigrate — restore handles non-ASCII paths (git status -z, not quote-escaped newline porcelain)', () => {
  it('a step that writes an untracked non-ASCII-named file, then breaks the checker, is fully reverted', async () => {
    const dir = path.join(migrationsDir, '001-to-2');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'migrate.md'), '# 001-to-2\n\nA test migration step.\n');
    fs.writeFileSync(
      path.join(dir, 'rewrite.mjs'),
      [
        "import fs from 'node:fs';",
        "fs.writeFileSync('文件.md', 'temp file with a non-ASCII name\\n');",
        "const p = 'products/checkout/product.md';",
        "fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^status: active$/m, ''));",
        '',
      ].join('\n'),
    );
    const headBefore = git(repoRoot, ['rev-parse', 'HEAD']);

    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'migrate' });

    expect(result.ok).toBe(false);
    expect(result.state).toBe('aborted');
    expect(result.stepsApplied).toEqual([]);
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(repoRoot, ['status', '--porcelain'])).toBe('');
    // The untracked non-ASCII-named file must actually be gone — with the
    // newline `--porcelain` form, git quote-escapes this filename by default
    // and the old path-parsing would silently fail to delete it (or delete
    // the wrong path), leaving `git status` dirty.
    expect(fs.existsSync(path.join(repoRoot, '文件.md'))).toBe(false);

    const typesYaml = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
    expect(typesYaml).toMatch(/^schema_version: 1$/m);
  });
});

describe('runMigrate — nothing to migrate', () => {
  it('reports ok with no steps applied when no shipped step is ahead of the repo', async () => {
    const result = await runMigrate({ repoRoot }, { env: baseEnv, migrationsDir, isTTY: true, ask: async () => 'migrate' });
    expect(result.ok).toBe(true);
    expect(result.state).toBe('ok');
    expect(result.stepsApplied).toEqual([]);
  });
});
