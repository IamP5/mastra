import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { PdlcDirtyTreeProcessor } from '../src/processors/dirty-tree.js';
import { cleanupSyncRepo, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function stepArgs(): ProcessInputStepArgs {
  return { systemMessages: [{ role: 'system', content: 'base instructions' }] } as never;
}

describe('PdlcDirtyTreeProcessor', () => {
  it('clean tree -> no-op (undefined), never touches systemMessages', () => {
    repo = makeSyncRepo();
    const processor = new PdlcDirtyTreeProcessor(repo.repoRoot);
    expect(processor.processInputStep(stepArgs())).toBeUndefined();
  });

  it('dirty tree -> appends one reminder system message naming the doc count', () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const processor = new PdlcDirtyTreeProcessor(repo.repoRoot);
    const result = processor.processInputStep(stepArgs());
    expect(result?.systemMessages).toHaveLength(2);
    expect(result?.systemMessages?.[0]).toEqual({ role: 'system', content: 'base instructions' });
    expect(String(result?.systemMessages?.[1]?.content)).toMatch(/unsaved changes.*kb_commit/i);
  });

  it('counts multiple dirty documents', () => {
    repo = makeSyncRepo();
    writeFile(repo.repoRoot, 'products/checkout/product.md', readFile(repo.repoRoot, 'products/checkout/product.md').replace('Mid-market e-commerce teams.', 'a.'));
    writeFile(repo.repoRoot, 'stream.md', readFile(repo.repoRoot, 'stream.md') + '\nmore.\n');

    const processor = new PdlcDirtyTreeProcessor(repo.repoRoot);
    const result = processor.processInputStep(stepArgs());
    expect(String(result?.systemMessages?.[1]?.content)).toContain('2 documents');
  });

  it('never throws when the repo root is not a git repository (defense in depth)', () => {
    const processor = new PdlcDirtyTreeProcessor('/definitely/not/a/repo/path');
    expect(() => processor.processInputStep(stepArgs())).not.toThrow();
    expect(processor.processInputStep(stepArgs())).toBeUndefined();
  });

  it('is read-only — never mutates the working tree', () => {
    repo = makeSyncRepo();
    writeFile(repo.repoRoot, 'products/checkout/product.md', readFile(repo.repoRoot, 'products/checkout/product.md').replace('Mid-market e-commerce teams.', 'dirty.'));
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: repo.repoRoot, encoding: 'utf8' });

    const processor = new PdlcDirtyTreeProcessor(repo.repoRoot);
    processor.processInputStep(stepArgs());

    const after = execFileSync('git', ['status', '--porcelain'], { cwd: repo.repoRoot, encoding: 'utf8' });
    expect(after).toBe(before);
  });
});
