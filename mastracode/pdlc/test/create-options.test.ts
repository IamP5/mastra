import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { buildPdlcCreateOptions } from '../src/create-options.js';

const author = { name: 'PM Test', email: 'pm@example.com' };
const baseEnv = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

let workDir: string;
let repoRoot: string;
let productMount: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-create-options-'));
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
  productMount = path.join(repoRoot, 'products', 'checkout');
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('buildPdlcCreateOptions', () => {
  it('uses the .pdlc config directory and repoRoot as cwd', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.configDir).toBe('.pdlc');
    expect(options.cwd).toBe(repoRoot);
  });

  it('product mount: readOnlyPaths is [repoRoot], projectPath is the mount', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: productMount });
    expect(options.initialState.projectPath).toBe(productMount);
    expect(options.initialState.readOnlyPaths).toEqual([repoRoot]);
    expect(options.initialState.readOnly).toBe(false);
  });

  it('root mount: readOnlyPaths is empty, projectPath is repoRoot', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.initialState.projectPath).toBe(repoRoot);
    expect(options.initialState.readOnlyPaths).toEqual([]);
    expect(options.initialState.readOnly).toBe(false);
  });

  it('includes the bundled harness paths', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.extraSkillPaths).toHaveLength(1);
    expect(options.extraCommandPaths).toHaveLength(1);
    expect(options.extraInstructions.length).toBeGreaterThan(0);
  });

  it('wires kb_status/kb_commit and the dirty-tree processor (ticket 06) — feeds both TUI and headless callers', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: productMount });
    expect(Object.keys(options.extraTools)).toEqual(['kb_status', 'kb_commit', 'kb_add_product', 'kb_share']);
    expect(options.extraTools.kb_status.id).toBe('kb_status');
    expect(options.extraTools.kb_commit.id).toBe('kb_commit');
    expect(options.extraTools.kb_add_product.id).toBe('kb_add_product');
    expect(options.extraTools.kb_share.id).toBe('kb_share');
    expect(options.extraInputProcessors).toHaveLength(1);
    expect(options.extraInputProcessors[0]!.id).toBe('pdlc-dirty-tree');
  });
});

describe('buildPdlcCreateOptions — read-only wiring (ticket 19)', () => {
  it('a freshly scaffolded repo (matching versions) is never read-only', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.initialState.readOnlyPaths).toEqual([]);
  });

  it('a repo whose committed schema is newer than bundled forces read-only at the root mount', () => {
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const raw = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, raw.replace(/^schema_version: .*$/m, 'schema_version: 999'));

    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.initialState.readOnlyPaths).toEqual([repoRoot]);
    // The fs-layer hard guarantee: readOnlyPaths alone cannot revoke
    // basePath's own writability at the root mount (basePath ∪ allowedPaths
    // is always writable) — readOnly: true is what actually blocks writes.
    expect(options.initialState.readOnly).toBe(true);
    expect(options.extraInstructions.some(entry => /read-only/i.test(entry))).toBe(true);
  });

  it('read-only: kb_commit/kb_add_product/kb_share refuse; kb_status still works', async () => {
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const raw = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, raw.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));

    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    type ToolExecute = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

    const commitExecute = options.extraTools.kb_commit.execute as unknown as ToolExecute;
    const commitResult = await commitExecute({});
    expect(commitResult.state).toBe('needs-you');
    expect(String(commitResult.message)).toMatch(/read-only/i);

    const addProductExecute = options.extraTools.kb_add_product.execute as unknown as ToolExecute;
    const addProductResult = await addProductExecute({ productName: 'X', productDesc: 'Y' });
    expect(addProductResult.state).toBe('needs-you');
    expect(String(addProductResult.message)).toMatch(/read-only/i);

    const shareExecute = options.extraTools.kb_share.execute as unknown as ToolExecute;
    const shareResult = await shareExecute({});
    expect(shareResult.state).toBe('needs-you');
    expect(String(shareResult.message)).toMatch(/read-only/i);

    // kb_status is never refused by read-only mode itself — it still runs the
    // real status check (which may legitimately report needs-you for other
    // reasons, e.g. the mutation above left the tree dirty); what matters is
    // it was never short-circuited with the read-only refusal message.
    const statusExecute = options.extraTools.kb_status.execute as unknown as ToolExecute;
    const statusResult = await statusExecute({});
    expect(String(statusResult.message)).not.toMatch(/read-only right now/i);
  });
});
