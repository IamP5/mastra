import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProduct, ScaffoldError, scaffoldValueStream } from '../src/bootstrap/scaffold.js';

const fixedOpts = {
  author: { name: 'PM Test', email: 'pm@example.com' },
  env: {
    ...process.env,
    GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
  },
};

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-add-product-'));
  const scaffolded = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, 'payments'),
    },
    fixedOpts,
  );
  repoRoot = scaffolded.repoRoot;
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('addProduct — green path', () => {
  it('adds a second product bundle with exactly one commit and no .pdlc changes', () => {
    const beforeCommits = execFileSync('git', ['log', '--format=%H'], { cwd: repoRoot }).toString().trim().split('\n');

    const { productSlug } = addProduct(repoRoot, { productName: 'Payouts', productDesc: 'The payouts product.' }, fixedOpts);
    expect(productSlug).toBe('payouts');

    expect(fs.existsSync(path.join(repoRoot, 'products/payouts/index.md'))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, 'products/payouts/product.md'))).toBe(true);

    const productsIndex = fs.readFileSync(path.join(repoRoot, 'products/index.md'), 'utf8');
    expect(productsIndex).toContain('* [Checkout](./checkout/index.md) - The checkout product.');
    expect(productsIndex).toContain('* [Payouts](./payouts/index.md) - The payouts product.');

    // checker-green
    execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: repoRoot });

    const log = execFileSync('git', ['log', '--format=%s'], { cwd: repoRoot }).toString().trim().split('\n');
    expect(log).toEqual(['pdlc(stream): add product payouts', 'pdlc(stream): bootstrap valuestream payments']);
    expect(log.length).toBe(beforeCommits.length + 1);

    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');

    // touched exactly the product bundle + products/index.md — .pdlc untouched
    const diffStat = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], { cwd: repoRoot })
      .toString()
      .trim()
      .split('\n')
      .sort();
    expect(diffStat).toEqual(['products/index.md', 'products/payouts/index.md', 'products/payouts/product.md'].sort());
  });

  it('sources pdlc_schema from the root bundle index.md, even when it differs from the shipped types.yaml', () => {
    // Bump the repo's *committed* schema to 2 everywhere the gate checks it —
    // the root bundle, every existing product bundle, and the registry's
    // schema_version — so the fixture's committed state is genuinely at
    // schema 2 while the shipped/dist registry template (repo-template/pdlc/schema/types.yaml)
    // stays at 1. This actually diverges the two sources: if addProduct ever
    // read the shipped dist types.yaml (or a hardcoded "1") instead of the
    // root bundle's current pdlc_schema, the new product would be stamped
    // with the wrong value and this test would catch it.
    const rootIndexPath = path.join(repoRoot, 'index.md');
    const rootIndex = fs.readFileSync(rootIndexPath, 'utf8');
    expect(rootIndex).toContain('pdlc_schema: 1');
    fs.writeFileSync(rootIndexPath, rootIndex.replace('pdlc_schema: 1', 'pdlc_schema: 2'));

    const productsDir = path.join(repoRoot, 'products');
    const productIndexPaths = fs
      .readdirSync(productsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(productsDir, e.name, 'index.md'));
    expect(productIndexPaths.length).toBeGreaterThan(0);
    for (const p of productIndexPaths) {
      const contents = fs.readFileSync(p, 'utf8');
      expect(contents).toContain('pdlc_schema: 1');
      fs.writeFileSync(p, contents.replace('pdlc_schema: 1', 'pdlc_schema: 2'));
    }

    const typesYamlPath = path.join(repoRoot, '.pdlc/schema/types.yaml');
    const typesYaml = fs.readFileSync(typesYamlPath, 'utf8');
    expect(typesYaml).toContain('schema_version: 1');
    fs.writeFileSync(typesYamlPath, typesYaml.replace('schema_version: 1', 'schema_version: 2'));

    execFileSync('git', ['add', '.'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'pdlc(stream): migrate to schema 2'], {
      cwd: repoRoot,
      env: {
        ...fixedOpts.env,
        GIT_AUTHOR_NAME: fixedOpts.author.name,
        GIT_AUTHOR_EMAIL: fixedOpts.author.email,
        GIT_COMMITTER_NAME: 'pdlc-studio',
        GIT_COMMITTER_EMAIL: 'pdlc-studio@localhost',
      },
    });

    addProduct(repoRoot, { productName: 'Payouts', productDesc: 'The payouts product.' }, fixedOpts);

    const productIndex = fs.readFileSync(path.join(repoRoot, 'products/payouts/index.md'), 'utf8');
    expect(productIndex).toContain('pdlc_schema: 2');
    expect(productIndex).not.toContain('pdlc_schema: 1');
  });

  it('rejects a productName containing "]" as a clean ScaffoldError with no rollback needed', () => {
    expect(() => addProduct(repoRoot, { productName: 'Foo] Bar', productDesc: 'The payouts product.' }, fixedOpts)).toThrow(
      ScaffoldError,
    );
    expect(fs.existsSync(path.join(repoRoot, 'products/payouts'))).toBe(false);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');
  });
});

describe('addProduct — red-path rollback', () => {
  it('restores products/index.md bytes and removes the new dir when the gate is red', () => {
    // corrupt the registry so a freshly-scaffolded product bundle fails checker L3 (pdlc_schema mismatch)
    const typesYamlPath = path.join(repoRoot, '.pdlc/schema/types.yaml');
    const typesYaml = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, typesYaml.replace('schema_version: 1', 'schema_version: 2'));
    execFileSync('git', ['add', '.pdlc/schema/types.yaml'], { cwd: repoRoot });
    execFileSync('git', ['commit', '-m', 'pdlc(stream): update tooling okf-check test'], {
      cwd: repoRoot,
      env: {
        ...fixedOpts.env,
        GIT_AUTHOR_NAME: fixedOpts.author.name,
        GIT_AUTHOR_EMAIL: fixedOpts.author.email,
        GIT_COMMITTER_NAME: 'pdlc-studio',
        GIT_COMMITTER_EMAIL: 'pdlc-studio@localhost',
      },
    });

    const priorIndex = fs.readFileSync(path.join(repoRoot, 'products/index.md'), 'utf8');

    expect(() => addProduct(repoRoot, { productName: 'Payouts', productDesc: 'The payouts product.' }, fixedOpts)).toThrow();

    expect(fs.existsSync(path.join(repoRoot, 'products/payouts'))).toBe(false);
    expect(fs.readFileSync(path.join(repoRoot, 'products/index.md'), 'utf8')).toBe(priorIndex);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');
  });

  it('leaves a clean index+working tree when the commit step fails (e.g. a rejecting pre-commit hook)', () => {
    const hooksDir = path.join(repoRoot, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, 'pre-commit');
    fs.writeFileSync(hookPath, '#!/bin/sh\nexit 1\n');
    fs.chmodSync(hookPath, 0o755);

    expect(() => addProduct(repoRoot, { productName: 'Payouts', productDesc: 'The payouts product.' }, fixedOpts)).toThrow();

    expect(fs.existsSync(path.join(repoRoot, 'products/payouts'))).toBe(false);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');
  });
});

describe('addProduct — refusals', () => {
  it('refuses on a dirty working tree', () => {
    fs.writeFileSync(path.join(repoRoot, 'stream.md'), 'dirty edit');
    expect(() => addProduct(repoRoot, { productName: 'Payouts', productDesc: 'x' }, fixedOpts)).toThrow(ScaffoldError);
    expect(fs.existsSync(path.join(repoRoot, 'products/payouts'))).toBe(false);
  });

  it('refuses a slug collision with an existing product', () => {
    expect(() => addProduct(repoRoot, { productName: 'Checkout', productDesc: 'dup' }, fixedOpts)).toThrow(ScaffoldError);
  });

  it('refuses the reserved slug "stream"', () => {
    expect(() => addProduct(repoRoot, { productName: 'Stream', productDesc: 'x' }, fixedOpts)).toThrow(ScaffoldError);
  });
});
