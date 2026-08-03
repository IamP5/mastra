import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildKbTools } from '../src/tools/kb-tools.js';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

type ToolExecute = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

describe('buildKbTools', () => {
  it('exposes kb_status and kb_commit with the ids the boot config keys on', () => {
    repo = makeSyncRepo();
    const tools = buildKbTools({ repoRoot: repo.repoRoot, mount: path.join(repo.repoRoot, 'products', 'checkout') });
    expect(tools.kb_status.id).toBe('kb_status');
    expect(tools.kb_commit.id).toBe('kb_commit');
  });

  it('kb_status on a clean, local-only repo reports "saved" PM copy, never git words', async () => {
    repo = makeSyncRepo();
    const mount = path.join(repo.repoRoot, 'products', 'checkout');
    const { kb_status } = buildKbTools({ repoRoot: repo.repoRoot, mount });
    const execute = kb_status.execute as unknown as ToolExecute;

    const result = await execute({});
    expect(result.state).toBe('ok');
    expect(String(result.message)).not.toMatch(/\bgit\b|commit|branch|rebase/i);
  });

  it('kb_status on a dirty tree reports needs-you', async () => {
    repo = makeSyncRepo();
    const mount = path.join(repo.repoRoot, 'products', 'checkout');
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'dirty.'));

    const { kb_status } = buildKbTools({ repoRoot: repo.repoRoot, mount });
    const execute = kb_status.execute as unknown as ToolExecute;
    const result = await execute({});
    expect(result.state).toBe('needs-you');
  });

  it('kb_commit end to end: edit a doc, save it, and land a conformant commit in the log', async () => {
    repo = makeSyncRepo();
    const mount = path.join(repo.repoRoot, 'products', 'checkout');
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, via kb_commit.'));

    const { kb_commit } = buildKbTools({ repoRoot: repo.repoRoot, mount });
    const execute = kb_commit.execute as unknown as ToolExecute;
    const result = await execute({});

    expect(result.state).toBe('ok');
    expect(String(result.message)).toMatch(/saved/i);
    expect(String(result.message)).not.toMatch(/\bgit\b|rebase|branch/i);
    expect(gitLogSubjects(repo.repoRoot)[0]).toBe('pdlc(checkout): update product product');
  });

  it('kb_commit on a red gate translates findings into PM-language detail lines', async () => {
    repo = makeSyncRepo();
    const mount = path.join(repo.repoRoot, 'products', 'checkout');
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('description: "The checkout product"', 'description: ""'));

    const { kb_commit } = buildKbTools({ repoRoot: repo.repoRoot, mount });
    const execute = kb_commit.execute as unknown as ToolExecute;
    const result = await execute({});

    expect(result.state).toBe('needs-you');
    expect(Array.isArray(result.details)).toBe(true);
    expect((result.details as string[]).length).toBeGreaterThan(0);
  });

  it('kb_commit forwards the intent parameter to disambiguate two staged transitions', async () => {
    repo = makeSyncRepo();
    const mount = repo.repoRoot; // root mount for this scenario
    const dir = 'discoveries/cross-product-thing/questions';
    const question = (title: string, status: string) =>
      ['---', 'type: Question', `title: "${title}"`, `description: "${title}"`, 'question_type: grilling', `status: ${status}`, 'blocked_by: []', '---', ''].join(
        '\n',
      );

    writeFile(repo.repoRoot, `${dir}/01-a.md`, question('A', 'open'));
    const { kb_commit } = buildKbTools({ repoRoot: repo.repoRoot, mount });
    const execute = kb_commit.execute as unknown as ToolExecute;
    await execute({});
    writeFile(repo.repoRoot, `${dir}/02-b.md`, question('B', 'open'));
    await execute({});

    writeFile(repo.repoRoot, `${dir}/01-a.md`, question('A', 'resolved'));
    writeFile(repo.repoRoot, `${dir}/02-b.md`, question('B', 'dropped'));

    const refused = await execute({});
    expect(refused.state).toBe('needs-you');
    expect(String(refused.message)).toMatch(/two things/);

    const resolved = await execute({ intent: 'resolve:Question:01-a' });
    expect(resolved.state).toBe('ok');
    expect(gitLogSubjects(repo.repoRoot)[0]).toBe('pdlc(stream): resolve question 01-a');
  });
});
