/**
 * pdlc-studio boot path (ticket 17 §B.2): spawns the CI-prebuilt server
 * (`mastracode/pdlc/server/`, produced by `scripts/build-server.mjs`) loopback-
 * only with a fresh per-boot token, waits for it to answer, and opens the
 * browser at a URL that exchanges the token for the `pdlc_boot` cookie (see
 * `../../web/src/web/boot-token.ts`).
 *
 * Everything here is pure/injectable and unit-tested without a real server —
 * `runStudio()` takes `{spawn, openUrl, fetchImpl, findFreePortFn, randomToken}`
 * the same way `init.ts` injects `ask` instead of real readline.
 */
import { randomBytes } from 'node:crypto';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';

import { readStudioConfig } from './studio-config.js';

/** Header the CLI's readiness poll (and any programmatic caller) uses instead of the cookie exchange. */
const BOOT_TOKEN_HEADER = 'x-pdlc-boot-token';

/**
 * Resolve the directory containing the prebuilt server's `index.mjs`.
 * Checked in order:
 *   1. `PDLC_SERVER_DIR` — explicit override (also the shipped-package
 *      back-compat seam if the self-contained install path is skipped).
 *   2. `<pkgRoot>/server` — the CI-prebuilt server shipped with the package
 *      (see `scripts/build-server.mjs`).
 *   3. `<pkgRoot>/../web/.mastra/output` — monorepo dev fallback. Run IN
 *      PLACE, never copied: the bundled `index.mjs` resolves its
 *      externalized deps (hono, @mastra/core, ...) relative to its own path
 *      through `web/node_modules` symlinks — copying it elsewhere breaks
 *      that resolution.
 * Returns `undefined` when no candidate has an `index.mjs`.
 */
export function resolveServerDir(pkgRoot: string): string | undefined {
  const candidates = [process.env.PDLC_SERVER_DIR, join(pkgRoot, 'server'), resolve(pkgRoot, '../web/.mastra/output')];
  for (const candidate of candidates) {
    if (candidate && existsSync(join(candidate, 'index.mjs'))) return resolve(candidate);
  }
  return undefined;
}

export interface BuildServerEnvArgs {
  /** Absolute value-stream repo root (the CLI's already-resolved value — never left for the server to re-derive from its own cwd). */
  repoRoot: string;
  /** Absolute resolved mount (product bundle or repoRoot). */
  mount: string;
  /** Absolute path to the server dir index.mjs lives in. */
  serverDir: string;
  /** Absolute pdlc package root (harness/ lives at `<pkgRoot>/harness`). */
  pkgRoot: string;
  port: number;
  token: string;
}

/**
 * Build the exact env map passed to the spawned server. `PDLC_MOUNT` is
 * always the CLI's own already-resolved absolute mount — never left for the
 * server to re-derive via its own `selectMount({cwd: process.cwd()})`, whose
 * cwd-precedence differs from the CLI's and would otherwise mount a
 * different bundle than what the CLI printed (see risk notes).
 */
export function buildServerEnv({ repoRoot, mount, serverDir, pkgRoot, port, token }: BuildServerEnvArgs): Record<string, string> {
  // ticket 18 §B: PDLC_ONBOARDED comes from the CLI's already-resolved
  // studio.json, never re-read by the server — pdlc-fold.ts:173 folds this
  // straight into runtimeConfig.pdlc.onboarded, which gates the wizard.
  const onboarded = readStudioConfig().onboarded;
  return {
    PDLC_STUDIO: '1',
    PDLC_REPO_ROOT: repoRoot,
    PDLC_MOUNT: mount,
    PDLC_HARNESS_DIR: join(pkgRoot, 'harness'),
    MASTRACODE_UI_DIST: join(serverDir, 'ui'),
    PORT: String(port),
    MASTRA_HOST: '127.0.0.1',
    PDLC_BOOT_TOKEN: token,
    PDLC_ONBOARDED: onboarded ? '1' : '0',
  };
}

/** Build the CLI-minted launch URL: exchanges the token for the boot cookie on first load. */
export function buildLaunchUrl(port: number, token: string): string {
  return `http://127.0.0.1:${port}/?pdlc_token=${token}`;
}

/**
 * Probe 127.0.0.1 starting at `start`, incrementing until a port is free.
 * Binds and immediately releases — a genuine TOCTOU race against another
 * process grabbing the same port between probe and the real server's own
 * bind is inherent to this style of port-finding and accepted here (matches
 * common CLI tooling; the server itself will simply fail to bind and the
 * readiness poll will time out in that rare case).
 */
export function findFreePort(start: number): Promise<number> {
  const tryPort = (port: number): Promise<number> =>
    new Promise((resolvePort, reject) => {
      const server = net.createServer();
      server.once('error', (err: NodeJS.ErrnoException) => {
        server.close();
        if (err.code === 'EADDRINUSE') {
          resolvePort(tryPort(port + 1));
        } else {
          reject(err);
        }
      });
      server.listen(port, '127.0.0.1', () => {
        server.close(() => resolvePort(port));
      });
    });
  return tryPort(start);
}

/** Cross-platform "open URL in default browser" — no SDK helper exists. */
export function defaultOpenUrl(url: string): void {
  const platform = process.platform;
  if (platform === 'darwin') {
    nodeSpawn('open', [url], { stdio: 'ignore', detached: true }).unref();
  } else if (platform === 'win32') {
    nodeSpawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  } else {
    nodeSpawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
  }
}

type SpawnFn = (command: string, args: string[], options: Record<string, unknown>) => ChildProcess;
type FetchFn = (url: string, init?: Record<string, unknown>) => Promise<Response>;

export interface RunStudioOptions {
  /** Absolute value-stream repo root. */
  repoRoot: string;
  /** Absolute resolved mount. */
  mount: string;
  /** Absolute dir containing the prebuilt server's index.mjs. */
  serverDir: string;
  /** Absolute pdlc package root. */
  pkgRoot: string;
  /** Skip opening the browser (still prints the URL). */
  noOpen?: boolean;
  /** Fixed port, bypassing findFreePortFn. */
  port?: number;

  // Injection seams (default to real implementations; tests override).
  spawn?: SpawnFn;
  openUrl?: (url: string) => void | Promise<void>;
  fetchImpl?: FetchFn;
  findFreePortFn?: (start: number) => Promise<number>;
  randomToken?: () => string;
  log?: (message: string) => void;
  /** Readiness poll tuning, exposed for fast tests. */
  pollIntervalMs?: number;
  readyTimeoutMs?: number;
}

/** Describe why the readiness wait ended badly, for a clear error message. */
function describeChildExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return `the server process was killed by signal ${signal} before it became ready`;
  return `the server process exited with exit code ${code ?? 'unknown'} before it became ready`;
}

/**
 * Poll `GET /` on the loopback server with the boot-token header until it
 * answers 200, the child exits, or the timeout elapses.
 */
async function waitUntilReady(args: {
  fetchImpl: FetchFn;
  port: number;
  token: string;
  child: ChildProcess;
  pollIntervalMs: number;
  readyTimeoutMs: number;
}): Promise<void> {
  const { fetchImpl, port, token, child, pollIntervalMs, readyTimeoutMs } = args;
  const deadline = Date.now() + readyTimeoutMs;

  let childExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    childExit = { code, signal };
  };
  child.on('exit', onExit as never);

  try {
    for (;;) {
      if (childExit) {
        throw new Error(`pdlc studio: ${describeChildExit(childExit.code, childExit.signal)}`);
      }
      try {
        const res = await fetchImpl(`http://127.0.0.1:${port}/`, { headers: { [BOOT_TOKEN_HEADER]: token } });
        if (res.status === 200) return;
      } catch {
        // Connection refused while the server is still starting — expected, keep polling.
      }
      if (Date.now() >= deadline) {
        throw new Error(`pdlc studio: timed out after ${readyTimeoutMs}ms waiting for the server to become ready`);
      }
      await new Promise(r => setTimeout(r, pollIntervalMs));
    }
  } finally {
    child.off('exit', onExit as never);
  }
}

/**
 * Orchestrator: spawn the prebuilt server, wait for it to answer, print +
 * open the launch URL, and resolve with the child's exit code once it exits.
 * Registers a `process.on('exit', ...)` hook that SIGTERMs the child — the
 * caller's SIGINT/SIGTERM handlers (`main.ts`'s `handleTermSignal`) call
 * `process.exit(0)`, which fires the `exit` event synchronously, so this is
 * what keeps Ctrl-C from orphaning the server as a wedged background process.
 */
export async function runStudio(options: RunStudioOptions): Promise<number> {
  const spawnFn = options.spawn ?? (nodeSpawn as unknown as SpawnFn);
  const fetchFn = options.fetchImpl ?? (globalThis.fetch as FetchFn);
  const openFn = options.openUrl ?? defaultOpenUrl;
  const findPort = options.findFreePortFn ?? findFreePort;
  const randomToken = options.randomToken ?? (() => randomBytes(32).toString('hex'));
  const log = options.log ?? ((message: string) => process.stderr.write(`${message}\n`));
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const readyTimeoutMs = options.readyTimeoutMs ?? 60_000;

  const token = randomToken();
  const port = options.port ?? (await findPort(4700));
  log(`pdlc studio: starting on port ${port}...`);

  const env = buildServerEnv({
    repoRoot: options.repoRoot,
    mount: options.mount,
    serverDir: options.serverDir,
    pkgRoot: options.pkgRoot,
    port,
    token,
  });

  const child = spawnFn('node', [join(options.serverDir, 'index.mjs')], {
    cwd: options.serverDir,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });

  const killChild = () => {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already exited — nothing to do.
    }
  };
  process.on('exit', killChild);

  const url = buildLaunchUrl(port, token);

  try {
    await waitUntilReady({ fetchImpl: fetchFn, port, token, child: child as ChildProcess, pollIntervalMs, readyTimeoutMs });
  } catch (error) {
    process.off('exit', killChild);
    throw error;
  }

  log(`pdlc studio: ready at ${url}`);
  if (!options.noOpen) {
    try {
      await openFn(url);
    } catch (error) {
      log(`pdlc studio: failed to open the browser automatically (${error instanceof Error ? error.message : String(error)}) — open ${url} manually.`);
    }
  }

  return new Promise<number>(resolvePromise => {
    (child as ChildProcess).on('exit', (code: number | null) => {
      process.off('exit', killChild);
      resolvePromise(code ?? 0);
    });
  });
}
