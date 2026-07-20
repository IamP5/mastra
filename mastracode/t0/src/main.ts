#!/usr/bin/env node
/**
 * Main entry point for the t0-code TUI — a custom coding-agent distribution
 * built on the Mastra Code SDK (`createMastraCode`) and TUI (`MastraTUI`).
 *
 * Mirrors mastracode/tui/src/main.ts, with:
 * - configDir '.t0-code' instead of '.mastracode'
 * - bundled harness skills/commands/instructions (see src/config.ts)
 * - the t0_workflow and t0_token_mode tools wired in via extraTools
 * - the token optimization processor wired in via extraInputProcessors
 * - appName 't0-code' (renders the neutral banner)
 */
import fs from 'node:fs';

import { createMastraCode } from '@mastra/code-sdk';
import { resolveModel } from '@mastra/code-sdk/agents/model';
import { isStreamDestroyedError } from '@mastra/code-sdk/error-classification';
import { hasHeadlessFlag, runMCCli } from '@mastra/code-sdk/headless/index';
import { createBrowserFromSettings, loadSettings } from '@mastra/code-sdk/onboarding/settings';
import { setupDebugLogging } from '@mastra/code-sdk/utils/debug-log';
import { drainPipedStdin, reopenStdinFromTTY } from '@mastra/code-sdk/utils/stdin-pipe';
import { releaseAllThreadLocks } from '@mastra/code-sdk/utils/thread-lock';
import { applyThemeMode, MastraTUI } from 'mastracode/tui';
import { buildT0HarnessConfig, T0_CONFIG_DIR } from './config.js';
import { TokenOptProcessor } from './token-opt/processor.js';
import { tokenModeTool } from './tools/token-mode-tool.js';
import { t0WorkflowTool } from './tools/workflow-tool.js';
import { getCurrentVersion } from './version.js';
import { configureT0Runner, defaultTierModelId } from './workflows/runner.js';

let controller: Awaited<ReturnType<typeof createMastraCode>>['controller'];
let mcpManager: Awaited<ReturnType<typeof createMastraCode>>['mcpManager'];
let hookManager: Awaited<ReturnType<typeof createMastraCode>>['hookManager'];
let authStorage: Awaited<ReturnType<typeof createMastraCode>>['authStorage'];
let signalsPubSub: Awaited<ReturnType<typeof createMastraCode>>['signalsPubSub'];
let tui: MastraTUI | undefined;

function isTruthyEnv(name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(process.env[name]?.trim().toLowerCase() ?? '');
}

function resolveInitialStateFromEnv() {
  const currentModelId = process.env.MASTRACODE_MODEL_ID?.trim();
  const initialState: Record<string, unknown> = {};
  if (currentModelId) initialState.currentModelId = currentModelId;
  if (isTruthyEnv('MASTRACODE_YOLO')) initialState.yolo = true;
  const tokenOpt = process.env.T0_TOKEN_OPT?.trim().toLowerCase();
  if (tokenOpt === 'on' || tokenOpt === 'ultra') initialState.tokenOptLevel = tokenOpt;
  return Object.keys(initialState).length > 0 ? initialState : undefined;
}

/**
 * The t0 distribution's `createMastraCode` options, shared by the TUI path and
 * the headless CLI (via `runMCCli`'s config overrides) so both run with the
 * same config dir, harness, tools, token-opt processor, and env-seeded state.
 */
function buildT0CreateOptions() {
  const harness = buildT0HarnessConfig();
  const initialState = resolveInitialStateFromEnv();
  return {
    configDir: T0_CONFIG_DIR,
    extraSkillPaths: harness.extraSkillPaths,
    extraCommandPaths: harness.extraCommandPaths,
    extraInstructions: harness.extraInstructions,
    extraTools: { [t0WorkflowTool.id]: t0WorkflowTool, [tokenModeTool.id]: tokenModeTool },
    extraInputProcessors: [new TokenOptProcessor()],
    ...(initialState ? { initialState: initialState as never } : {}),
  };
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

async function tuiMain(pipedInput?: string | null) {
  const settings = loadSettings();
  let browserPromise: ReturnType<typeof createBrowserFromSettings> | undefined;
  const loadBrowser = () => {
    browserPromise ??= createBrowserFromSettings(settings.browser);
    return browserPromise;
  };

  const result = await createMastraCode({
    ...buildT0CreateOptions(),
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
    appName: 't0-code',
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
    fs.appendFileSync('/tmp/t0-code-crash.log', crashLog);
  } catch {}
  if (error instanceof Error && error.stack) {
    write(error.stack);
  }
  process.exit(1);
}

async function main() {
  // Help exits inside runMCCli before any config is needed — keep this branch
  // free of buildT0CreateOptions() so `--help` never touches the filesystem.
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    return runMCCli();
  }

  // Route workflow subagent model tiers through the SDK's auth-aware model
  // resolution (OAuth credentials or stored API keys) on every entry path —
  // TUI and headless alike. T0_MODEL_<TIER> env overrides still win inside
  // the runner and resolve as plain router ids. The resolver is invoked
  // lazily when a workflow subagent starts, so wiring before boot is safe.
  configureT0Runner({ resolveModel: tier => resolveModel(defaultTierModelId(tier)) });

  // Headless runs go through the stock mastracode CLI with the t0 extras
  // passed as config overrides, so `t0-code -p` gets the same harness, tools,
  // token-opt processor, and T0_TOKEN_OPT env seeding as the TUI.
  if (hasHeadlessFlag(process.argv)) {
    return runMCCli(undefined, buildT0CreateOptions());
  }

  // When stdin is piped (e.g. `cat foo | t0-code`), drain the pipe fully
  // before starting the TUI.
  let pipedInput: string | null = null;
  if (!process.stdin.isTTY) {
    process.stderr.write('Reading piped input...\n');
    pipedInput = await drainPipedStdin();

    // Always reopen a real TTY — even if the pipe was empty, the original
    // stdin is consumed/closed and the TUI needs a live TTY for keyboard input.
    const reopenedStdin = reopenStdinFromTTY();
    if (!reopenedStdin) {
      process.stderr.write('No TTY available — falling back to headless mode.\n');
      return runMCCli(pipedInput, buildT0CreateOptions());
    }
  }

  return tuiMain(pipedInput);
}

main().catch(error => {
  handleFatalError(error);
});
