import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProduct, scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { findRepoRoot, resolveMounts, selectMount, stripBooleanFlag, stripMountFlag, stripValueFlag } from '../src/mount.js';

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
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-mount-'));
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

describe('findRepoRoot', () => {
  it('finds the repo root from a deep cwd inside a product bundle', () => {
    const deepDir = path.join(repoRoot, 'products', 'checkout', 'discoveries');
    fs.mkdirSync(deepDir, { recursive: true });
    expect(findRepoRoot(deepDir)).toBe(repoRoot);
  });

  it('finds the repo root from the root itself', () => {
    expect(findRepoRoot(repoRoot)).toBe(repoRoot);
  });

  it('returns null outside a pdlc repo', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-outside-'));
    try {
      expect(findRepoRoot(outside)).toBeNull();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('resolveMounts', () => {
  it('discovers the root bundle plus each product bundle', async () => {
    addProduct(repoRoot, { productName: 'Billing', productDesc: 'The billing product.' }, fixedOpts);

    const bundles = await resolveMounts(repoRoot);
    const paths = bundles.map(b => b.path).sort();
    expect(paths).toEqual(
      [repoRoot, path.join(repoRoot, 'products', 'checkout'), path.join(repoRoot, 'products', 'billing')].sort(),
    );

    const root = bundles.find(b => b.path === repoRoot);
    expect(root?.kind).toBe('stream');
    const checkout = bundles.find(b => b.path === path.join(repoRoot, 'products', 'checkout'));
    expect(checkout?.kind).toBe('product');
  });

  it('prefers the repo-committed okf-check.mjs over the bundled copy (committed checker is authoritative)', async () => {
    const sentinelPath = path.join(repoRoot, 'products', '__sentinel-bundle__');
    fs.writeFileSync(
      path.join(repoRoot, '.pdlc', 'okf-check.mjs'),
      `export function discoverBundles() { return ${JSON.stringify([sentinelPath])}; }\n`,
    );

    const bundles = await resolveMounts(repoRoot);
    expect(bundles).toEqual([{ path: sentinelPath, kind: 'product' }]);
  });

  it('falls back to the bundled checker when the committed one is missing', async () => {
    fs.rmSync(path.join(repoRoot, '.pdlc', 'okf-check.mjs'));

    const bundles = await resolveMounts(repoRoot);
    const paths = bundles.map(b => b.path).sort();
    expect(paths).toEqual([repoRoot, path.join(repoRoot, 'products', 'checkout')].sort());
  });

  it('falls back to the bundled checker when the committed one fails to load', async () => {
    fs.writeFileSync(path.join(repoRoot, '.pdlc', 'okf-check.mjs'), 'this is not valid javascript {{{');

    const bundles = await resolveMounts(repoRoot);
    const paths = bundles.map(b => b.path).sort();
    expect(paths).toEqual([repoRoot, path.join(repoRoot, 'products', 'checkout')].sort());
  });
});

describe('selectMount', () => {
  it('picks the product bundle containing cwd', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
    ];
    const mount = selectMount({ repoRoot, bundles, cwd: path.join(repoRoot, 'products', 'checkout', 'discoveries') });
    expect(mount).toBe(path.join(repoRoot, 'products', 'checkout'));
  });

  it('picks the sole product bundle when cwd is at repo root and only one product exists', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
    ];
    const mount = selectMount({ repoRoot, bundles, cwd: repoRoot });
    expect(mount).toBe(path.join(repoRoot, 'products', 'checkout'));
  });

  it('falls back to repoRoot when multiple product bundles exist and cwd is at root', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
      { path: path.join(repoRoot, 'products', 'billing'), kind: 'product' as const },
    ];
    const mount = selectMount({ repoRoot, bundles, cwd: repoRoot });
    expect(mount).toBe(repoRoot);
  });

  it('explicit --mount wins over cwd', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
      { path: path.join(repoRoot, 'products', 'billing'), kind: 'product' as const },
    ];
    const mount = selectMount({
      repoRoot,
      bundles,
      cwd: path.join(repoRoot, 'products', 'checkout'),
      mountArg: 'products/billing',
    });
    expect(mount).toBe(path.join(repoRoot, 'products', 'billing'));
  });

  it('explicit --mount "." selects the repo root', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
    ];
    const mount = selectMount({ repoRoot, bundles, cwd: path.join(repoRoot, 'products', 'checkout'), mountArg: '.' });
    expect(mount).toBe(repoRoot);
  });

  it('throws a listing error for an invalid --mount', () => {
    const bundles = [
      { path: repoRoot, kind: 'stream' as const },
      { path: path.join(repoRoot, 'products', 'checkout'), kind: 'product' as const },
    ];
    expect(() => selectMount({ repoRoot, bundles, cwd: repoRoot, mountArg: 'products/does-not-exist' })).toThrow(
      /not a discovered bundle.*products[/\\]checkout/s,
    );
  });
});

describe('stripMountFlag', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('returns undefined and leaves argv untouched when --mount is absent', () => {
    process.argv = ['node', 'pdlc', '-p', 'hello'];
    const before = [...process.argv];
    const value = stripMountFlag();
    expect(value).toBeUndefined();
    expect(process.argv).toEqual(before);
  });

  it('returns the value and splices both elements out for a normal --mount value', () => {
    process.argv = ['node', 'pdlc', '--mount', 'products/checkout', '-p', 'hello'];
    const value = stripMountFlag();
    expect(value).toBe('products/checkout');
    expect(process.argv).toEqual(['node', 'pdlc', '-p', 'hello']);
  });

  it('returns undefined and splices only the bare flag when --mount is followed by -p', () => {
    process.argv = ['node', 'pdlc', '--mount', '-p', 'hello'];
    const value = stripMountFlag();
    expect(value).toBeUndefined();
    expect(process.argv).toEqual(['node', 'pdlc', '-p', 'hello']);
  });

  it('returns undefined and splices only the bare flag when --mount is followed by --continue', () => {
    process.argv = ['node', 'pdlc', '--mount', '--continue'];
    const value = stripMountFlag();
    expect(value).toBeUndefined();
    expect(process.argv).toEqual(['node', 'pdlc', '--continue']);
  });

  it('returns undefined and splices only the bare flag when --mount is the last argument', () => {
    process.argv = ['node', 'pdlc', '--mount'];
    const value = stripMountFlag();
    expect(value).toBeUndefined();
    expect(process.argv).toEqual(['node', 'pdlc']);
  });
});

describe('stripBooleanFlag', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('returns false and leaves argv untouched when the flag is absent', () => {
    process.argv = ['node', 'pdlc', '-p', 'hello'];
    const before = [...process.argv];
    expect(stripBooleanFlag('--tui')).toBe(false);
    expect(process.argv).toEqual(before);
  });

  it('returns true and splices the flag out when present', () => {
    process.argv = ['node', 'pdlc', '--tui', '-p', 'hello'];
    expect(stripBooleanFlag('--tui')).toBe(true);
    expect(process.argv).toEqual(['node', 'pdlc', '-p', 'hello']);
  });
});

describe('stripValueFlag', () => {
  let originalArgv: string[];

  beforeEach(() => {
    originalArgv = process.argv;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('returns not-present and leaves argv untouched when absent', () => {
    process.argv = ['node', 'pdlc', '-p', 'hello'];
    const before = [...process.argv];
    expect(stripValueFlag('--port')).toEqual({ present: false });
    expect(process.argv).toEqual(before);
  });

  it('returns the value and splices both elements out for a normal value', () => {
    process.argv = ['node', 'pdlc', '--port', '4711', '-p', 'hello'];
    expect(stripValueFlag('--port')).toEqual({ present: true, value: '4711' });
    expect(process.argv).toEqual(['node', 'pdlc', '-p', 'hello']);
  });

  it('returns undefined value and splices only the bare flag when followed by another flag', () => {
    process.argv = ['node', 'pdlc', '--port', '--tui'];
    expect(stripValueFlag('--port')).toEqual({ present: true, value: undefined });
    expect(process.argv).toEqual(['node', 'pdlc', '--tui']);
  });

  it('returns undefined value and splices only the bare flag when it is the last argument', () => {
    process.argv = ['node', 'pdlc', '--port'];
    expect(stripValueFlag('--port')).toEqual({ present: true, value: undefined });
    expect(process.argv).toEqual(['node', 'pdlc']);
  });
});
