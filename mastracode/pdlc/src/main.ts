#!/usr/bin/env node
/**
 * Main entry point for the pdlc-studio TUI — a custom coding-agent
 * distribution built on the Mastra Code SDK (`createMastraCode`) and TUI
 * (`MastraTUI`), mounted on a value-stream repo's OKF bundle.
 *
 * Mirrors mastracode/t0/src/main.ts, with:
 * - configDir '.pdlc' instead of '.t0-code'
 * - bundled harness skills/commands/instructions (see src/config.ts)
 * - a pre-boot mount resolution step (see src/mount.ts): the repo root is
 *   located, its bundles discovered, and one mount selected — root or a
 *   single product bundle — before `createMastraCode` is ever called
 * - write confinement wired via `initialState.readOnlyPaths` for product
 *   mounts (see src/create-options.ts)
 * - appName 'pdlc-studio' (renders the neutral banner)
 *
 * No token-opt, workflows, or extraTools — those are t0-only.
 */
import fs from 'node:fs';

import { createMastraCode } from '@mastra/code-sdk';
import { isStreamDestroyedError } from '@mastra/code-sdk/error-classification';
import { hasHeadlessFlag, runMCCli } from '@mastra/code-sdk/headless/index';
import { createBrowserFromSettings, loadSettings } from '@mastra/code-sdk/onboarding/settings';
import { setupDebugLogging } from '@mastra/code-sdk/utils/debug-log';
import { drainPipedStdin, reopenStdinFromTTY } from '@mastra/code-sdk/utils/stdin-pipe';
import { releaseAllThreadLocks } from '@mastra/code-sdk/utils/thread-lock';
import { applyThemeMode, MastraTUI } from 'mastracode/tui';
import { buildPdlcCreateOptions } from './create-options.js';
import { findRepoRoot, resolveMounts, selectMount } from './mount.js';
import { getCurrentVersion } from './version.js';

let controller: Awaited<ReturnType<typeof createMastraCode>>['controller'];
let mcpManager: Awaited<ReturnType<typeof createMastraCode>>['mcpManager'];
let hookManager: Awaited<ReturnType<typeof createMastraCode>>['hookManager'];
let authStorage: Awaited<ReturnType<typeof createMastraCode>>['authStorage'];
let signalsPubSub: Awaited<ReturnType<typeof createMastraCode>>['signalsPubSub'];
let tui: MastraTUI | undefined;

function isTruthyEnv(name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(process.env[name]?.trim().toLowerCase() ?? '');
}

/**
 * Strips pdlc-specific flags out of `process.argv` (in place — the SDK's
 * `hasHeadlessFlag`/`runMCCli` read `process.argv` directly with
 * `strict:false`, so a stray `--mount products/x` would otherwise become a
 * positional headless prompt) and returns the parsed `--mount` value, if any.
 */
function stripMountFlag(): string | undefined {
  const idx = process.argv.indexOf('--mount');
  if (idx === -1) return undefined;
  const value = process.argv[idx + 1];
  const removeCount = value !== undefined ? 2 : 1;
  process.argv.splice(idx, removeCount);
  return value;
}

/**
 * Resolves the repo root and mount before any SDK boot work. Exits with a
 * one-line hint when run outside a value-stream repo — `pdlc init` (ticket
 * 10) is not implemented yet.
 */
async function resolveMountOrExit(mountArg: string | undefined): Promise<{ repoRoot: string; mount: string }> {
  const cwd = process.cwd();
  const repoRoot = findRepoRoot(cwd);
  if (!repoRoot) {
    process.stderr.write('pdlc: run inside a value-stream repo, or pdlc init to create one.\n');
    process.exit(1);
  }

  const bundles = await resolveMounts(repoRoot);
  try {
    const mount = selectMount({ repoRoot, bundles, cwd, mountArg });
    return { repoRoot, mount };
  } catch (error) {
    process.stderr.write(`pdlc: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

// Global safety nets — catch any uncaught errors from storage init, etc.
process.on('uncaughtException', error => {
  // ERR_STREAM_DESTROYED is non-fatal — happens routinely when streams close
  // during shutdown, cancelled LLM requests, or LSP/subprocess exits
  if (isStreamDestroyedError(error)) return;
  handleFatalError(error);
});
process.on('unhandledRejection', reason => {
  if (isStreamDestroyedError(reason)) return;
  handleFatalError(reason instanceof Error ? reason : new Error(String(reason)));
});

async function tuiMain(repoRoot: string, mount: string, pipedInput?: string | null) {
  const settings = loadSettings();
  let browserPromise: ReturnType<typeof createBrowserFromSettings> | undefined;
  const loadBrowser = () => {
    browserPromise ??= createBrowserFromSettings(settings.browser);
    return browserPromise;
  };

  const result = await createMastraCode({
    ...buildPdlcCreateOptions({ repoRoot, mount }),
    unixSocketPubSub: !isTruthyEnv('MASTRACODE_DISABLE_UNIX_SOCKET_PUBSUB'),
    disableMcp: isTruthyEnv('MASTRACODE_DISABLE_MCP'),
    disableHooks: isTruthyEnv('MASTRACODE_DISABLE_HOOKS'),
    ...(isTruthyEnv('MASTRACODE_DISABLE_MEMORY') ? { memory: false as never } : {}),
  });

  controller = result.controller;
  mcpManager = result.mcpManager;
  hookManager = result.hookManager;
  authStorage = result.authStorage;
  signalsPubSub = result.signalsPubSub;

  if (result.storageWarning) {
    console.info(`⚠ ${result.storageWarning}`);
  }
  if (result.observabilityWarning) {
    console.info(`⚠ ${result.observabilityWarning}`);
  }

  setupDebugLogging();

  // Apply terminal theme. MASTRA_THEME env var is the highest-priority
  // override, then the persisted preference; default to dark (the TUI's
  // terminal-background detection helpers are not part of the public
  // mastracode/tui API).
  const envTheme = process.env.MASTRA_THEME?.toLowerCase();
  let themeMode: 'dark' | 'light';
  if (envTheme === 'dark' || envTheme === 'light') {
    themeMode = envTheme;
  } else {
    const themePref = settings.preferences.theme;
    themeMode = themePref === 'light' ? 'light' : 'dark';
  }
  applyThemeMode(themeMode);

  // createMastraCode() brought up shared resources and minted the single
  // session that all work runs through.
  const session = result.session;

  tui = new MastraTUI({
    controller,
    session,
    hookManager,
    authStorage,
    mcpManager,
    pluginManager: result.pluginManager,
    // Keep the bundled harness alive across plugin reloads: the TUI rebuilds
    // pluginSkillPaths/pluginCommandPaths/pluginInstructions from these plus
    // the active plugins whenever plugins reload.
    distributionExtras: result.distributionExtras,
    storageMaintenance: result.storageMaintenance,
    appName: 'pdlc-studio',
    version: getCurrentVersion(),
    inlineQuestions: true,
    githubSignals: result.githubSignals,
    ...(pipedInput ? { initialMessage: `The following was piped via stdin:\n\n${pipedInput}` } : {}),
  });
  tui.run().catch(error => {
    handleFatalError(error);
  });

  if (settings.browser.enabled) {
    void loadBrowser()
      .then(browser => {
        if (!browser) return;
        controller.setBrowser(browser);
        void session.state.set({ activeBrowserSettings: settings.browser } as never).catch(() => {});
      })
      .catch(() => {});
  }
}

const asyncCleanup = async () => {
  releaseAllThreadLocks();
  const closeSignalsPubSub = (signalsPubSub as { close?: () => Promise<void> | void } | undefined)?.close;
  await Promise.allSettled([
    mcpManager?.disconnect(),
    controller?.getMastra()?.stopWorkers(),
    controller?.stopIntervals(),
    closeSignalsPubSub?.(),
  ]);
};

process.on('beforeExit', () => {
  void asyncCleanup();
});
process.on('exit', () => {
  // Ensure terminal protocols (kitty keyboard, modifyOtherKeys, bracketed
  // paste, raw mode) are disabled on ANY exit path.
  try {
    tui?.stop();
  } catch {
    // Failsafe below writes raw reset sequences regardless.
  }
  try {
    process.stdout.write(
      '\x1b[?2004l' + // disable bracketed paste
        '\x1b[<u' + // pop kitty keyboard protocol
        '\x1b[>4;0m' + // disable modifyOtherKeys
        '\x1b[?25h', // show cursor
    );
    if (process.stdin.setRawMode) {
      process.stdin.setRawMode(false);
    }
  } catch {
    // stdout may already be closed during exit
  }
  releaseAllThreadLocks();
});

// Stop the TUI FIRST (synchronous, disables keyboard protocol immediately)
// before doing any async cleanup.
const handleTermSignal = () => {
  try {
    tui?.stop();
  } catch {
    // ignored — exit handler has failsafe reset
  }
  void asyncCleanup().finally(() => process.exit(0));
};
process.on('SIGINT', handleTermSignal);
process.on('SIGTERM', handleTermSignal);
process.on('SIGHUP', handleTermSignal);

function hasEconnrefused(err: unknown, depth = 0): boolean {
  if (!err || depth > 5) return false;
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown };
  if (e.code === 'ECONNREFUSED') return true;
  if (e.cause) return hasEconnrefused(e.cause, depth + 1);
  // AggregateError has .errors array
  if (Array.isArray(e.errors)) return e.errors.some((inner: unknown) => hasEconnrefused(inner, depth + 1));
  return false;
}

function handleFatalError(error: unknown): never {
  // Always write to real stderr, even if console.error was overridden
  const write = (msg: string) => process.stderr.write(msg + '\n');

  if (hasEconnrefused(error)) {
    const settings = loadSettings();
    const connStr = settings.storage?.pg?.connectionString;
    const target = connStr ?? 'localhost:5432';
    write(
      `\nFailed to connect to PostgreSQL at ${target}.` +
        `\nMake sure the database is running and accessible.` +
        `\n\nTo switch back to LibSQL:` +
        `\n  Set MASTRA_STORAGE_BACKEND=libsql or change the backend in /settings\n`,
    );
    process.exit(1);
  }

  const msg = `Fatal error: ${error instanceof Error ? error.message : String(error)}`;
  write(msg);
  // Write crash log to file so it persists even if terminal closes
  try {
    const crashLog = `[${new Date().toISOString()}] ${msg}\n${error instanceof Error && error.stack ? error.stack + '\n' : ''}`;
    fs.appendFileSync('/tmp/pdlc-studio-crash.log', crashLog);
  } catch {}
  if (error instanceof Error && error.stack) {
    write(error.stack);
  }
  process.exit(1);
}

async function main() {
  // Help exits inside runMCCli before any config is needed — keep this branch
  // free of mount resolution so `--help` never touches the filesystem.
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    return runMCCli();
  }

  // Strip pdlc-specific flags out of argv before anything reads it — the
  // SDK's headless arg parser is strict:false, so a stray --mount would
  // otherwise be swallowed as a positional prompt.
  const mountArg = stripMountFlag();
  const { repoRoot, mount } = await resolveMountOrExit(mountArg);

  // Headless runs go through the stock mastracode CLI with the pdlc extras
  // passed as config overrides, so `pdlc -p` gets the same harness, mount,
  // and write confinement as the TUI.
  if (hasHeadlessFlag(process.argv)) {
    return runMCCli(undefined, buildPdlcCreateOptions({ repoRoot, mount }));
  }

  // When stdin is piped (e.g. `cat foo | pdlc`), drain the pipe fully before
  // starting the TUI.
  let pipedInput: string | null = null;
  if (!process.stdin.isTTY) {
    process.stderr.write('Reading piped input...\n');
    pipedInput = await drainPipedStdin();

    // Always reopen a real TTY — even if the pipe was empty, the original
    // stdin is consumed/closed and the TUI needs a live TTY for keyboard input.
    const reopenedStdin = reopenStdinFromTTY();
    if (!reopenedStdin) {
      process.stderr.write('No TTY available — falling back to headless mode.\n');
      return runMCCli(pipedInput, buildPdlcCreateOptions({ repoRoot, mount }));
    }
  }

  return tuiMain(repoRoot, mount, pipedInput);
}

main().catch(error => {
  handleFatalError(error);
});
