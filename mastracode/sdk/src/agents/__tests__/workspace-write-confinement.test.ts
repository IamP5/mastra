import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequestContext } from '@mastra/core/request-context';
import { PermissionError, WorkspaceReadOnlyError, createWorkspaceTools } from '@mastra/core/workspace';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MC_TOOLS } from '../../tool-names.js';
import { getDynamicWorkspace } from '../workspace.js';

// NOTE: fixtures deliberately live outside the OS temp dir. `getDynamicWorkspace`
// always adds `os.tmpdir()` / '/tmp' to `allowedPaths` (DEFAULT_ALLOWED_PATHS, so
// the agent has a scratchpad without a permission prompt), so a fixture tree under
// os.tmpdir() would be writable through that grant regardless of readOnlyPaths —
// masking the very confinement this suite tests.
const fixturesRoot = path.join(fileURLToPath(import.meta.url), '..', '.write-confinement-fixtures');

async function mkFixtureDir(): Promise<string> {
  const dir = path.join(fixturesRoot, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

// =============================================================================
// getDynamicWorkspace write confinement (write-down/read-up)
//
// Mirrors the RequestContext('controller') stub pattern used in
// `mastracode/sdk/src/tools/__tests__/get-allowed-paths.test.ts`.
// =============================================================================

function buildRequestContext(state: Record<string, unknown>) {
  const requestContext = new RequestContext();
  const getState = () => state;
  requestContext.set('controller', {
    modeId: 'build',
    getState,
    session: {
      state: {
        get: getState,
      },
    },
  });
  return requestContext;
}

/**
 * Minimal Mastra registry stand-in, mirroring
 * `workspace-worktree-scenario.test.ts`'s `createWorkspaceRegistry`.
 * `getDynamicWorkspace` only reuses a workspace when `mastra.getWorkspaceById(id)`
 * returns one, so the reuse test registers each freshly-built workspace and
 * serves it back on the next resolve with the same reuse key.
 */
function createWorkspaceRegistry() {
  const registry = new Map<string, unknown>();
  return {
    getWorkspaceById: (id: string) => registry.get(id),
    register: (ws: { id: string }) => registry.set(ws.id, ws),
  };
}

describe('getDynamicWorkspace write confinement', () => {
  let repoDir: string;
  let productADir: string;
  let productBDir: string;

  beforeEach(async () => {
    repoDir = await mkFixtureDir();
    productADir = path.join(repoDir, 'products', 'a');
    productBDir = path.join(repoDir, 'products', 'b');
    await fs.mkdir(productADir, { recursive: true });
    await fs.mkdir(productBDir, { recursive: true });
    await fs.writeFile(path.join(productBDir, 'x.md'), 'b content');
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
  });

  it('refuses a write outside the mount when readOnlyPaths includes the repo root', async () => {
    const requestContext = buildRequestContext({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [repoDir],
    });

    const workspace = await getDynamicWorkspace({ requestContext });

    // Reads repo-wide still succeed.
    const content = await workspace.filesystem!.readFile('../b/x.md', { encoding: 'utf-8' });
    expect(content).toBe('b content');

    // Writes outside the mount are refused.
    await expect(workspace.filesystem!.writeFile('../b/new.md', 'nope')).rejects.toThrow(PermissionError);

    // Writes inside the mount still succeed.
    await workspace.filesystem!.writeFile('own.md', 'mine');
    const written = await fs.readFile(path.join(productADir, 'own.md'), 'utf-8');
    expect(written).toBe('mine');
  });

  it('updates readOnlyPaths on workspace reuse (same projectPath, different session)', async () => {
    const reg = createWorkspaceRegistry();
    const resolve = async (state: Record<string, unknown>) => {
      const ws = await getDynamicWorkspace({ requestContext: buildRequestContext(state), mastra: reg as any });
      reg.register(ws as { id: string });
      return ws;
    };

    const firstWorkspace = await resolve({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
    });
    // Without readOnlyPaths, writing outside the mount fails containment entirely
    // (no allowedPaths cover it) — confirms the baseline before reuse.
    await expect(firstWorkspace.filesystem!.writeFile('../b/first.md', 'nope')).rejects.toThrow(PermissionError);

    const secondWorkspace = await resolve({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [repoDir],
    });

    // Same projectPath => same workspaceId => reuse branch runs and must be the
    // exact same instance, with setReadOnlyPaths called so a second same-mount
    // session isn't left with stale (empty) confinement metadata.
    expect(secondWorkspace).toBe(firstWorkspace);
    const content = await secondWorkspace.filesystem!.readFile('../b/x.md', { encoding: 'utf-8' });
    expect(content).toBe('b content');
    await expect(secondWorkspace.filesystem!.writeFile('../b/second.md', 'nope')).rejects.toThrow(PermissionError);
  });

  it('permits a repo-root mount to write across bundles (mount width is the only variable)', async () => {
    const requestContext = buildRequestContext({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    await workspace.filesystem!.writeFile('products/b/from-gpm.md', 'gpm write');
    const written = await fs.readFile(path.join(productBDir, 'from-gpm.md'), 'utf-8');
    expect(written).toBe('gpm write');
  });
});

// =============================================================================
// Whole-filesystem `readOnly` (ticket 19 skew read-only): unlike
// readOnlyPaths, this must block writes into basePath itself — the defect
// readOnlyPaths alone can't fix (basePath ∪ allowedPaths is always writable).
// =============================================================================
describe('getDynamicWorkspace readOnly (skew read-only)', () => {
  let repoDir: string;
  let productADir: string;

  beforeEach(async () => {
    repoDir = await mkFixtureDir();
    productADir = path.join(repoDir, 'products', 'a');
    await fs.mkdir(productADir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
  });

  it('root-mount: readOnly blocks writes into basePath even with no readOnlyPaths set', async () => {
    const requestContext = buildRequestContext({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: true,
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    await expect(workspace.filesystem!.writeFile('own.md', 'nope')).rejects.toThrow(WorkspaceReadOnlyError);
  });

  it('product-mount: readOnly blocks writes into the mount itself, not just the repo root', async () => {
    const requestContext = buildRequestContext({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [repoDir],
      readOnly: true,
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    await expect(workspace.filesystem!.writeFile('own.md', 'nope')).rejects.toThrow(WorkspaceReadOnlyError);
  });

  it('updates readOnly on workspace reuse (same projectPath, different session)', async () => {
    const reg = createWorkspaceRegistry();
    const resolve = async (state: Record<string, unknown>) => {
      const ws = await getDynamicWorkspace({ requestContext: buildRequestContext(state), mastra: reg as any });
      reg.register(ws as { id: string });
      return ws;
    };

    const firstWorkspace = await resolve({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: false,
    });
    await firstWorkspace.filesystem!.writeFile('own.md', 'mine');

    const secondWorkspace = await resolve({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: true,
    });

    // Same projectPath => same workspaceId => reuse branch runs and must be
    // the exact same instance, with setReadOnly called so a later session on
    // the same mount isn't left with the earlier writable verdict.
    expect(secondWorkspace).toBe(firstWorkspace);
    await expect(secondWorkspace.filesystem!.writeFile('own2.md', 'nope')).rejects.toThrow(WorkspaceReadOnlyError);
  });

  it('root-mount: readOnly excludes execute_command from the toolset', async () => {
    const requestContext = buildRequestContext({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: true,
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    const tools = await createWorkspaceTools(workspace, { requestContext, workspace });

    expect(tools[MC_TOOLS.EXECUTE_COMMAND]).toBeUndefined();
  });

  it('updates readOnly on workspace reuse: execute_command disappears once the reused workspace goes read-only', async () => {
    const reg = createWorkspaceRegistry();
    const resolve = async (state: Record<string, unknown>) => {
      const ws = await getDynamicWorkspace({ requestContext: buildRequestContext(state), mastra: reg as any });
      reg.register(ws as { id: string });
      return ws;
    };

    const firstWorkspace = await resolve({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: false,
    });
    const firstTools = await createWorkspaceTools(firstWorkspace, {
      requestContext: buildRequestContext({}),
      workspace: firstWorkspace,
    });
    expect(firstTools[MC_TOOLS.EXECUTE_COMMAND]).toBeDefined();

    const secondWorkspace = await resolve({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
      readOnly: true,
    });

    // Reuse branch: same workspace instance, but setReadOnly(true) + setToolsConfig
    // must have run so the toolset built off the reused instance excludes shell.
    expect(secondWorkspace).toBe(firstWorkspace);
    const secondTools = await createWorkspaceTools(secondWorkspace, {
      requestContext: buildRequestContext({}),
      workspace: secondWorkspace,
    });
    expect(secondTools[MC_TOOLS.EXECUTE_COMMAND]).toBeUndefined();
  });
});

describe('write_file tool refuses writes outside the mount', () => {
  let repoDir: string;
  let productADir: string;
  let productBDir: string;

  beforeEach(async () => {
    repoDir = await mkFixtureDir();
    productADir = path.join(repoDir, 'products', 'a');
    productBDir = path.join(repoDir, 'products', 'b');
    await fs.mkdir(productADir, { recursive: true });
    await fs.mkdir(productBDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {});
  });

  it('refuses a write outside the mount at the tool layer', async () => {
    const requestContext = buildRequestContext({
      projectPath: productADir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [repoDir],
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    const tools = await createWorkspaceTools(workspace, { requestContext, workspace });

    await expect(
      tools[MC_TOOLS.WRITE_FILE].execute({ path: '../b/file.md', content: 'nope' }, { workspace, requestContext }),
    ).rejects.toThrow(PermissionError);
  });

  it('the same write succeeds when the mount is the repo root', async () => {
    const requestContext = buildRequestContext({
      projectPath: repoDir,
      sandboxAllowedPaths: [],
      readOnlyPaths: [],
    });

    const workspace = await getDynamicWorkspace({ requestContext });
    const tools = await createWorkspaceTools(workspace, { requestContext, workspace });

    const result = await tools[MC_TOOLS.WRITE_FILE].execute(
      { path: 'products/b/file.md', content: 'gpm write' },
      { workspace, requestContext },
    );

    expect(typeof result).toBe('string');
    const written = await fs.readFile(path.join(productBDir, 'file.md'), 'utf-8');
    expect(written).toBe('gpm write');
  });
});
