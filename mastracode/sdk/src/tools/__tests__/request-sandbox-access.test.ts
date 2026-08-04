import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalFilesystem } from '@mastra/core/workspace';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requestSandboxAccessTool } from '../request-sandbox-access.js';

function createMockLocalFilesystem() {
  const tmpDir = os.tmpdir();
  const fs = new LocalFilesystem({ basePath: path.join(tmpDir, 'test-sandbox-access'), contained: true });
  const spy = vi.spyOn(fs, 'setAllowedPaths');
  return { fs, setAllowedPaths: spy };
}

function createAgentControllerCtx(state: Record<string, unknown> = {}) {
  const getState = () => ({ sandboxAllowedPaths: [], ...state });
  const setState = vi.fn();
  return {
    getState,
    setState,
    session: {
      state: {
        get: getState,
        set: setState,
      },
    },
  };
}

/**
 * The tool pauses via the native tool-suspension primitive. The first pass calls
 * `suspend({ kind, path, reason })` and returns; the host resumes the tool with the
 * user's answer as `resumeData`. These helpers exercise both passes.
 */
function suspendPass(agentControllerCtx: any, fs?: any) {
  const suspend = vi.fn();
  const context = {
    agent: { suspend },
    requestContext: { get: (key: string) => (key === 'controller' ? agentControllerCtx : undefined) },
    workspace: fs ? { filesystem: fs } : {},
  };
  return { context, suspend };
}

function resumePass(answer: string, agentControllerCtx: any, fs?: any) {
  const context = {
    agent: { resumeData: answer },
    requestContext: { get: (key: string) => (key === 'controller' ? agentControllerCtx : undefined) },
    workspace: fs ? { filesystem: fs } : {},
  };
  return { context };
}

describe('request_access', () => {
  it('suspends with the request payload on the first pass', async () => {
    const agentControllerCtx = createAgentControllerCtx();
    const { context, suspend } = suspendPass(agentControllerCtx);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'need to read config' },
      context,
    );

    // Suspending returns no value; the suspend payload carries the request details.
    expect(result).toBeUndefined();
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(suspend.mock.calls[0]![0]).toEqual({
      kind: 'sandbox_access_request',
      path: '/outside/project/dir',
      reason: 'need to read config',
    });
  });

  it('calls setAllowedPaths on workspace filesystem when access is approved', async () => {
    const { fs, setAllowedPaths } = createMockLocalFilesystem();
    const agentControllerCtx = createAgentControllerCtx();
    const { context } = resumePass('yes', agentControllerCtx, fs);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'need to read config' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');

    // The grant must be persisted to controller state so the workspace factory
    // re-derives the same allowlist on the next tool call (otherwise the
    // factory's setAllowedPaths rebuild clobbers the in-turn widen below).
    expect(agentControllerCtx.setState).toHaveBeenCalledTimes(1);
    expect(agentControllerCtx.setState).toHaveBeenCalledWith({
      sandboxAllowedPaths: ['/outside/project/dir'],
    });

    // The key assertion: setAllowedPaths must be called mid-turn
    expect(setAllowedPaths).toHaveBeenCalledTimes(1);
    const arg = setAllowedPaths.mock.calls[0]![0];
    expect(typeof arg).toBe('function');
    // The updater should append the new path
    const updater = arg as (current: readonly string[]) => string[];
    expect(updater([])).toEqual(['/outside/project/dir']);
    expect(updater(['/existing'])).toEqual(['/existing', '/outside/project/dir']);
  });

  it('widens the live filesystem via the controller context when tool context has no workspace', async () => {
    // Regression: in the real runtime the tool-execution context does NOT
    // expose `workspace` (it is undefined). The live, resolved workspace is
    // only reachable through the controller request context. Granting access must
    // widen that filesystem so same-turn `view` calls can read the path.
    const { fs, setAllowedPaths } = createMockLocalFilesystem();
    const getState = () => ({ sandboxAllowedPaths: [] });
    const setState = vi.fn();
    const agentControllerCtx: any = {
      getState,
      setState,
      session: {
        state: {
          get: getState,
          set: setState,
        },
      },
      workspace: { filesystem: fs },
    };
    // Tool context intentionally has NO workspace, matching production.
    const context = {
      agent: { resumeData: 'yes' },
      requestContext: { get: (key: string) => (key === 'controller' ? agentControllerCtx : undefined) },
    };

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'need to read config' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');
    // The live filesystem from the controller context must be widened.
    expect(setAllowedPaths).toHaveBeenCalledTimes(1);
    const updater = setAllowedPaths.mock.calls[0]![0] as (c: readonly string[]) => string[];
    expect(updater(['/existing'])).toEqual(['/existing', '/outside/project/dir']);
  });

  it('does not call setAllowedPaths when access is denied', async () => {
    const { fs, setAllowedPaths } = createMockLocalFilesystem();
    const agentControllerCtx = createAgentControllerCtx();
    const { context } = resumePass('no', agentControllerCtx, fs);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'need to read config' },
      context,
    );

    expect(result.content).toContain('Access denied');
    expect(setAllowedPaths).not.toHaveBeenCalled();
  });

  it('works when workspace has no filesystem', async () => {
    const agentControllerCtx = createAgentControllerCtx();
    const { context } = resumePass('yes', agentControllerCtx);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'testing' },
      context,
    );

    // Should still succeed — just won't call setAllowedPaths
    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');
  });

  it('expands tilde paths instead of nesting under project root', async () => {
    const { fs, setAllowedPaths } = createMockLocalFilesystem();
    const agentControllerCtx = createAgentControllerCtx();
    const { context } = resumePass('yes', agentControllerCtx, fs);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '~/.config/opencode', reason: 'need config access' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');
    // Must resolve to the real home dir, not nest under project root
    const expectedPath = os.homedir() + '/.config/opencode';
    expect(result.content).toContain(expectedPath);
    expect(result.content).not.toContain('already granted');

    // setAllowedPaths should be called with the expanded path
    expect(setAllowedPaths).toHaveBeenCalledTimes(1);
    const arg = setAllowedPaths.mock.calls[0]![0];
    const updater = arg as (current: readonly string[]) => string[];
    expect(updater([])).toEqual([expectedPath]);
  });

  it('returns the read-only message without suspending or mutating state for a path inside readOnlyPaths', async () => {
    const agentControllerCtx = createAgentControllerCtx({ readOnlyPaths: ['/repo/root'] });
    const { context, suspend } = suspendPass(agentControllerCtx);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/repo/root/sibling-bundle/file.txt', reason: 'need to read a sibling bundle' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access already granted (read-only)');
    expect(result.content).toContain('/repo/root/sibling-bundle/file.txt');
    expect(result.content).toContain('Write access cannot be granted by this tool');

    // Must never enter the suspend flow for a readOnlyPaths hit.
    expect(suspend).not.toHaveBeenCalled();
    // Must never mutate controller state (sandboxAllowedPaths).
    expect(agentControllerCtx.setState).not.toHaveBeenCalled();
  });

  it('still follows the existing approve flow unchanged for a path outside both the mount and readOnlyPaths', async () => {
    const { fs, setAllowedPaths } = createMockLocalFilesystem();
    const agentControllerCtx = createAgentControllerCtx({ readOnlyPaths: ['/repo/root'] });
    const { context } = resumePass('yes', agentControllerCtx, fs);

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'need to read config' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');
    expect(agentControllerCtx.setState).toHaveBeenCalledTimes(1);
    expect(agentControllerCtx.setState).toHaveBeenCalledWith({
      sandboxAllowedPaths: ['/outside/project/dir'],
    });
    expect(setAllowedPaths).toHaveBeenCalledTimes(1);
  });

  describe('multi-mount readOnlyPaths (projectRoot derived from session state, not process.cwd())', () => {
    let originalCwd: string;
    let tmpDir: string;

    beforeEach(() => {
      originalCwd = process.cwd();
      tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-access-cwd-')));
      // Simulate a session whose OS process cwd is NOT the project mount
      // (e.g. a PM session's cwd sitting at the repo root while the mount
      // is a product bundle beneath it).
      process.chdir(tmpDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('refuses write access for a path outside the mount but inside readOnlyPaths, even though it is under the OS cwd', async () => {
      const projectPath = path.join(tmpDir, 'products', 'a');
      const agentControllerCtx = createAgentControllerCtx({ projectPath, readOnlyPaths: [tmpDir] });
      const { context, suspend } = suspendPass(agentControllerCtx);

      const target = path.join(tmpDir, 'products', 'b', 'secret.md');
      const result = await (requestSandboxAccessTool as any).execute(
        { path: target, reason: 'peek at sibling product' },
        context,
      );

      expect(result.isError).toBe(false);
      expect(result.content).toContain("readable but outside this session's writable mount");
      expect(result.content).toContain('Write access cannot be granted');
      expect(result.content).not.toContain('Access already granted:');

      expect(suspend).not.toHaveBeenCalled();
      expect(agentControllerCtx.setState).not.toHaveBeenCalled();
    });

    it('still reports plain "already granted" for a path inside the mount under the same multi-mount setup', async () => {
      const projectPath = path.join(tmpDir, 'products', 'a');
      const agentControllerCtx = createAgentControllerCtx({ projectPath, readOnlyPaths: [tmpDir] });
      const { context, suspend } = suspendPass(agentControllerCtx);

      const target = path.join(projectPath, 'file.md');
      const result = await (requestSandboxAccessTool as any).execute(
        { path: target, reason: 'read a project file' },
        context,
      );

      expect(result.isError).toBe(false);
      expect(result.content).toContain('Access already granted: ');
      expect(result.content).not.toContain('read-only');

      expect(suspend).not.toHaveBeenCalled();
      expect(agentControllerCtx.setState).not.toHaveBeenCalled();
    });
  });

  it('works when filesystem lacks setAllowedPaths method', async () => {
    const agentControllerCtx = createAgentControllerCtx();
    const context = {
      agent: { resumeData: 'yes' },
      requestContext: { get: (key: string) => (key === 'controller' ? agentControllerCtx : undefined) },
      workspace: { filesystem: {} }, // no setAllowedPaths
    };

    const result = await (requestSandboxAccessTool as any).execute(
      { path: '/outside/project/dir', reason: 'testing' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('Access granted');
  });
});
