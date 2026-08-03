import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPdlcCreateOptions } from '../src/create-options.js';

const repoRoot = path.resolve('/fixtures/payments');
const productMount = path.join(repoRoot, 'products', 'checkout');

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
  });

  it('root mount: readOnlyPaths is empty, projectPath is repoRoot', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.initialState.projectPath).toBe(repoRoot);
    expect(options.initialState.readOnlyPaths).toEqual([]);
  });

  it('includes the bundled harness paths', () => {
    const options = buildPdlcCreateOptions({ repoRoot, mount: repoRoot });
    expect(options.extraSkillPaths).toHaveLength(1);
    expect(options.extraCommandPaths).toHaveLength(1);
    expect(options.extraInstructions.length).toBeGreaterThan(0);
  });
});
