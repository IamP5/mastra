import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLaunchUrl,
  buildServerEnv,
  findFreePort,
  resolveServerDir,
  runStudio,
} from '../src/serve.js';

describe('resolveServerDir', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-serve-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
    delete process.env.PDLC_SERVER_DIR;
  });

  it('prefers PDLC_SERVER_DIR when it has an index.mjs', () => {
    const dir = path.join(workDir, 'custom-server');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// stub');
    process.env.PDLC_SERVER_DIR = dir;

    expect(resolveServerDir(workDir)).toBe(path.resolve(dir));
  });

  it('falls back to <pkgRoot>/server when it has an index.mjs', () => {
    delete process.env.PDLC_SERVER_DIR;
    const dir = path.join(workDir, 'server');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// stub');

    expect(resolveServerDir(workDir)).toBe(path.resolve(dir));
  });

  it('falls back to <pkgRoot>/../web/.mastra/output (monorepo dev) when it has an index.mjs', () => {
    delete process.env.PDLC_SERVER_DIR;
    const dir = path.resolve(workDir, '../web/.mastra/output');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// stub');

    try {
      expect(resolveServerDir(workDir)).toBe(path.resolve(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined when no candidate has an index.mjs', () => {
    delete process.env.PDLC_SERVER_DIR;
    expect(resolveServerDir(workDir)).toBeUndefined();
  });

  it('ignores PDLC_SERVER_DIR when it lacks an index.mjs, falling through to the next candidate', () => {
    const badDir = path.join(workDir, 'missing-entry');
    fs.mkdirSync(badDir, { recursive: true });
    process.env.PDLC_SERVER_DIR = badDir;

    const serverDir = path.join(workDir, 'server');
    fs.mkdirSync(serverDir, { recursive: true });
    fs.writeFileSync(path.join(serverDir, 'index.mjs'), '// stub');

    expect(resolveServerDir(workDir)).toBe(path.resolve(serverDir));
  });
});

describe('buildServerEnv', () => {
  afterEach(() => {
    delete process.env.PDLC_STUDIO_CONFIG;
  });

  it('builds the exact env map, reading PDLC_ONBOARDED off studio.json', () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-serve-env-'));
    const configPath = path.join(workDir, 'studio.json');
    fs.writeFileSync(configPath, JSON.stringify({ onboarded: true, repos: [], lastRepo: null }));
    process.env.PDLC_STUDIO_CONFIG = configPath;

    try {
      const env = buildServerEnv({
        repoRoot: '/repo',
        mount: '/repo/products/checkout',
        serverDir: '/pkg/server',
        pkgRoot: '/pkg',
        port: 4711,
        token: 'tok123',
      });

      expect(env).toEqual({
        PDLC_STUDIO: '1',
        PDLC_REPO_ROOT: '/repo',
        PDLC_MOUNT: '/repo/products/checkout',
        PDLC_HARNESS_DIR: path.join('/pkg', 'harness'),
        MASTRACODE_UI_DIST: path.join('/pkg/server', 'ui'),
        PORT: '4711',
        MASTRA_HOST: '127.0.0.1',
        PDLC_BOOT_TOKEN: 'tok123',
        PDLC_ONBOARDED: '1',
      });
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('defaults PDLC_ONBOARDED to "0" when studio.json has never been written', () => {
    process.env.PDLC_STUDIO_CONFIG = path.join(os.tmpdir(), `pdlc-serve-env-missing-${process.pid}`, 'studio.json');

    const env = buildServerEnv({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: '/pkg/server',
      pkgRoot: '/pkg',
      port: 4712,
      token: 'tok456',
    });

    expect(env.PDLC_ONBOARDED).toBe('0');
  });
});

describe('buildLaunchUrl', () => {
  it('builds a loopback URL carrying the token', () => {
    expect(buildLaunchUrl(4711, 'abc')).toBe('http://127.0.0.1:4711/?pdlc_token=abc');
  });
});

describe('findFreePort', () => {
  it('returns a free port on 127.0.0.1', async () => {
    const port = await findFreePort(4700);
    expect(port).toBeGreaterThanOrEqual(4700);

    // Verify it's actually bindable.
    await new Promise<void>((resolvePromise, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.close(() => resolvePromise());
      });
    });
  });

  it('increments past a port that is already in use', async () => {
    const busy = net.createServer();
    await new Promise<void>(resolvePromise => busy.listen(4750, '127.0.0.1', () => resolvePromise()));
    try {
      const port = await findFreePort(4750);
      expect(port).not.toBe(4750);
      expect(port).toBeGreaterThan(4750);
    } finally {
      await new Promise<void>(resolvePromise => busy.close(() => resolvePromise()));
    }
  });
});

/** Minimal fake ChildProcess for runStudio tests. */
function fakeChild() {
  const emitter = new EventEmitter() as EventEmitter & { kill: (signal?: string) => void; killed: boolean; killSignal?: string };
  emitter.killed = false;
  emitter.kill = (signal?: string) => {
    emitter.killed = true;
    emitter.killSignal = signal;
  };
  return emitter;
}

describe('runStudio', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-runstudio-'));
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('spawns the server, polls until ready, opens the browser, and resolves on child exit', async () => {
    const child = fakeChild();
    const spawnCalls: unknown[] = [];
    const spawnFn = vi.fn((...args: unknown[]) => {
      spawnCalls.push(args);
      return child as never;
    });

    let fetchCalls = 0;
    const fetchFn = vi.fn(async () => {
      fetchCalls++;
      if (fetchCalls < 2) throw new Error('ECONNREFUSED');
      return new Response('ok', { status: 200 });
    });

    const openFn = vi.fn(async () => {});
    const logs: string[] = [];

    const runPromise = runStudio({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: path.join(workDir, 'server'),
      pkgRoot: workDir,
      spawn: spawnFn as never,
      fetchImpl: fetchFn as never,
      openUrl: openFn,
      findFreePortFn: async () => 4712,
      randomToken: () => 'fixed-token',
      log: (msg: string) => logs.push(msg),
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
    });

    // Let the poll loop run and succeed, then end the child process.
    await vi.waitFor(() => expect(openFn).toHaveBeenCalledTimes(1));
    child.emit('exit', 0, null);

    const code = await runPromise;
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(openFn).toHaveBeenCalledWith('http://127.0.0.1:4712/?pdlc_token=fixed-token');
    expect(logs.some(l => l.includes('http://127.0.0.1:4712/?pdlc_token=fixed-token'))).toBe(true);
  });

  it('does not open the browser when noOpen is set', async () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child as never);
    const fetchFn = vi.fn(async () => new Response('ok', { status: 200 }));
    const openFn = vi.fn(async () => {});

    const runPromise = runStudio({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: path.join(workDir, 'server'),
      pkgRoot: workDir,
      spawn: spawnFn as never,
      fetchImpl: fetchFn as never,
      openUrl: openFn,
      findFreePortFn: async () => 4713,
      randomToken: () => 'fixed-token',
      log: () => {},
      noOpen: true,
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
    });

    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
    child.emit('exit', 0, null);
    await runPromise;

    expect(openFn).not.toHaveBeenCalled();
  });

  it('rejects with the child\'s fate when it exits before becoming ready', async () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child as never);
    const fetchFn = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const openFn = vi.fn(async () => {});

    const runPromise = runStudio({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: path.join(workDir, 'server'),
      pkgRoot: workDir,
      spawn: spawnFn as never,
      fetchImpl: fetchFn as never,
      openUrl: openFn,
      findFreePortFn: async () => 4714,
      randomToken: () => 'fixed-token',
      log: () => {},
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
    });

    // Give the poll loop a beat to make at least one attempt, then kill the child.
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10));
    child.emit('exit', 1, null);

    await expect(runPromise).rejects.toThrow(/exit code 1/);
    expect(openFn).not.toHaveBeenCalled();
  });

  it('rejects on readiness timeout without opening the browser', async () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child as never);
    const fetchFn = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const openFn = vi.fn(async () => {});

    const runPromise = runStudio({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: path.join(workDir, 'server'),
      pkgRoot: workDir,
      spawn: spawnFn as never,
      fetchImpl: fetchFn as never,
      openUrl: openFn,
      findFreePortFn: async () => 4715,
      randomToken: () => 'fixed-token',
      log: () => {},
      pollIntervalMs: 1,
      readyTimeoutMs: 20,
    });

    await expect(runPromise).rejects.toThrow(/timed out/i);
    expect(openFn).not.toHaveBeenCalled();
  });

  it('kills the child on process "exit"', async () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child as never);
    const fetchFn = vi.fn(async () => new Response('ok', { status: 200 }));
    const openFn = vi.fn(async () => {});

    const runPromise = runStudio({
      repoRoot: '/repo',
      mount: '/repo',
      serverDir: path.join(workDir, 'server'),
      pkgRoot: workDir,
      spawn: spawnFn as never,
      fetchImpl: fetchFn as never,
      openUrl: openFn,
      findFreePortFn: async () => 4716,
      randomToken: () => 'fixed-token',
      log: () => {},
      noOpen: true,
      pollIntervalMs: 1,
      readyTimeoutMs: 1000,
    });

    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
    process.emit('exit', 0 as never);
    expect(child.killed).toBe(true);

    child.emit('exit', 0, null);
    await runPromise;
  });
});
