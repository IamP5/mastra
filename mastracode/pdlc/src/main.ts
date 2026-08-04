#!/usr/bin/env node
/**
 * Main entry point for pdlc-studio — dispatches either to the browser studio
 * (default, ticket 17) or the TUI (`--tui`, or as a fallback when no
 * prebuilt server is shipped/found), a custom coding-agent distribution
 * built on the Mastra Code SDK (`createMastraCode`) and TUI (`MastraTUI`),
 * mounted on a value-stream repo's OKF bundle.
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
 * - extraTools (kb_status/kb_commit) and extraInputProcessors (the dirty-tree
 *   reminder) wired via buildPdlcCreateOptions (see src/create-options.ts)
 * - on the interactive-TTY path, boots the CI-prebuilt server+SPA (ticket 17,
 *   see src/serve.ts) instead of the TUI by default
 *
 * No token-opt or workflows — those are t0-only.
 *
 * `./app-data.js` MUST stay the first import — it sets `MASTRA_APP_DATA_DIR`
 * (only if unset) as a module-import side effect, and ESM executes imports in
 * declaration order, so this runs before `@mastra/code-sdk` (or anything
 * transitively importing it) ever reads `getAppDataDir()`. See app-data.ts.
 */
import './app-data.js';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

import { createMastraCode } from '@mastra/code-sdk';
import { isStreamDestroyedError } from '@mastra/code-sdk/error-classification';
import { hasHeadlessFlag, runMCCli } from '@mastra/code-sdk/headless/index';
import { createBrowserFromSettings, loadSettings } from '@mastra/code-sdk/onboarding/settings';
import { setupDebugLogging } from '@mastra/code-sdk/utils/debug-log';
import { drainPipedStdin, reopenStdinFromTTY } from '@mastra/code-sdk/utils/stdin-pipe';
import { releaseAllThreadLocks } from '@mastra/code-sdk/utils/thread-lock';
import { applyThemeMode, MastraTUI } from 'mastracode/tui';
import { resolveNoRepoBoot } from './boot-repo.js';
import { buildPdlcCreateOptions } from './create-options.js';
import { provisionDemoStream } from './demo.js';
import { runDoctor } from './doctor.js';
import { renderApproveResult, runApproveReady } from './approve.js';
import { buildInitGreeting, InitInputError, runInitCommand, selectInitMode, type AskFn } from './init.js';
import { JoinInputError, runJoinCommand } from './join.js';
import { runMigrate } from './migrate.js';
import { findRepoRoot, resolveMounts, selectMount, stripBooleanFlag, stripMountFlag, stripValueFlag } from './mount.js';
import { resolveServerDir, runStudio } from './serve.js';
import { readStudioConfig, recordRepoUsed } from './studio-config.js';
import { getCurrentVersion } from './version.js';

/** Absolute pdlc package root — `harness/` and (when shipped) `server/` live here. */
const pkgRoot = fileURLToPath(new URL('..', import.meta.url));

// `--version`/`-v`: the ONLY self-check install.sh performs on a fresh
// install (step 8). Must short-circuit here, at module top level — before
// mount resolution, before `main()` is ever invoked, and crucially before the
// `process.on('exit', ...)` terminal-reset handler below is registered — so
// stdout carries nothing but the bare version string, never escape codes.
if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log(getCurrentVersion());
  process.exit(0);
}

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
 * Blocking yes/no prompt read straight from `/dev/tty` (ticket 18 review
 * finding: consent for demo-stream provisioning). `resolveNoRepoBoot` is a
 * pure, synchronously-dispatching function (see boot-repo.ts's own doc
 * comment on why) — its injected `provisionDemoStream` dep must stay sync,
 * so the consent prompt can't be threaded through as an ordinary `await
 * rl.question(...)` the way `runInitDispatch`/`runJoinCommand` do it. Only
 * ever called when `deps.isTTY` is already true (the only branch that
 * reaches the demo path), so `/dev/tty` is guaranteed to exist.
 */
function promptYesNoSync(question: string, defaultYes: boolean): boolean {
  process.stdout.write(question);
  let answer = '';
  try {
    answer = execFileSync('/bin/sh', ['-c', 'read -r line < /dev/tty; printf "%s" "$line"'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    // No usable /dev/tty (e.g. detached from a controlling terminal despite
    // stdin.isTTY reporting true) — fail open to the default rather than
    // hanging or crashing the boot.
    return defaultYes;
  }
  process.stdout.write('\n');
  if (answer === '') return defaultYes;
  return /^y(es)?$/i.test(answer);
}

/**
 * Wraps `provisionDemoStream` with the consent prompt (ticket 18 review
 * finding: the demo stream must be OFFERED, not silently created). Exits
 * with the existing no-repo hint on decline — never falls through to
 * `resolveNoRepoBoot`'s demo dispatch without either consent or an exit.
 */
function provisionDemoStreamWithConsent(...args: Parameters<typeof provisionDemoStream>): ReturnType<typeof provisionDemoStream> {
  const consented = promptYesNoSync('No value stream found. Create a demo stream at ~/PDLC/demo? [Y/n] ', true);
  if (!consented) {
    process.stderr.write('pdlc: run inside a value-stream repo, or pdlc init to create one.\n');
    return process.exit(1);
  }
  return provisionDemoStream(...args);
}

/**
 * Resolves the repo root and mount before any SDK boot work. Exits with a
 * one-line hint when run outside a value-stream repo — `pdlc init` (ticket
 * 10) is not implemented yet.
 */
async function resolveMountOrExit(
  mountArg: string | undefined,
  isHeadless: boolean,
): Promise<{ repoRoot: string; mount: string }> {
  const cwd = process.cwd();
  const dispatch = resolveNoRepoBoot({
    cwd,
    pkgRoot,
    isTTY: Boolean(process.stdin.isTTY),
    isHeadless,
    findRepoRoot,
    resolveServerDir,
    readStudioConfig,
    recordRepoUsed,
    provisionDemoStream: provisionDemoStreamWithConsent,
  });

  let repoRoot: string;
  switch (dispatch.kind) {
    case 'found':
    case 'last-repo':
      repoRoot = dispatch.repoRoot;
      break;
    case 'demo':
      if (dispatch.created) {
        process.stderr.write(`pdlc: no value-stream repo found — provisioned a demo stream at ${dispatch.repoRoot}\n`);
      }
      repoRoot = dispatch.repoRoot;
      break;
    case 'no-repo-exit':
    default:
      process.stderr.write('pdlc: run inside a value-stream repo, or pdlc init to create one.\n');
      return process.exit(1);
  }

  const bundles = await resolveMounts(repoRoot);
  try {
    const mount = selectMount({ repoRoot, bundles, cwd, mountArg });
    // Best-effort — a failed studio.json write must never block boot.
    try {
      recordRepoUsed(repoRoot);
    } catch {
      // ignored
    }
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

/**
 * `pdlc init` — dispatched from `main()` before any mount resolution (see
 * the risk note there). Prompts via a real readline interface, scaffolds the
 * new value stream, then boots the TUI mounted explicitly at the new
 * repoRoot with the pdlc-init greeting as the first message — never through
 * `selectMount`'s default precedence, which would auto-mount the sole
 * product bundle instead of root (mount-trap risk, ticket 10).
 */
async function runInitDispatch(): Promise<void> {
  const argvAfterInit = process.argv.slice(3);
  const mode = selectInitMode(argvAfterInit);

  // Headless (`pdlc init -p ...`) or no TTY: there is no terminal to prompt
  // in, so every answer runInitCommand needs must already be on the command
  // line. A readline `ask` here would hang forever on a non-TTY stdin (or
  // silently read EOF as ''), so `pdlc init -p ...` with missing flags used
  // to fall through to a headless boot with garbage answers instead of
  // failing loudly. Fail fast instead: `ask` immediately throws, naming the
  // missing flag, so runInitCommand's InitInputError path below always fires
  // when a required answer isn't already on the command line. Only the TUI
  // (real-TTY) path builds a real readline `ask`.
  let rl: ReturnType<typeof createInterface> | undefined;
  const ask: AskFn =
    mode === 'headless'
      ? async question => {
          throw new InitInputError(`non-interactive init needs an answer for "${question.trim()}" — pass it as a flag (e.g. --stream-desc)`);
        }
      : (() => {
          rl = createInterface({ input: process.stdin, output: process.stdout });
          const interactiveRl = rl;
          return question => interactiveRl.question(question);
        })();

  let result: { repoRoot: string };
  try {
    result = await runInitCommand(argvAfterInit, { ask });
  } catch (error) {
    rl?.close();
    if (error instanceof InitInputError) {
      process.stderr.write(`pdlc: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  rl?.close();

  const { repoRoot } = result;
  const greeting = buildInitGreeting();

  if (mode === 'headless') {
    return runMCCli(greeting, buildPdlcCreateOptions({ repoRoot, mount: repoRoot }));
  }

  // Mirror main()'s own TUI path (see below): tuiMain() resolves before the
  // un-awaited tui.run() loop actually starts, so exiting here would
  // flash-kill the TUI. Return and let the TUI's stdin listeners keep the
  // process alive; exit stays owned by the SIGINT/SIGTERM handlers.
  await tuiMain(repoRoot, repoRoot, null, greeting);
  return;
}

/**
 * `pdlc join <url> [--dir <path>]` — dispatched from `main()` before mount
 * resolution, right alongside `pdlc init` (ticket 16). Clones, verifies, and
 * boots the TUI mounted explicitly at the new repoRoot — never through
 * `selectMount`, whose default precedence would auto-mount a sole product
 * bundle instead of root (the same mount-trap risk `runInitDispatch` avoids).
 */
async function runJoinDispatch(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string): Promise<string> => rl.question(question);

  let result: { repoRoot: string };
  try {
    result = await runJoinCommand(process.argv.slice(3), { ask });
  } catch (error) {
    rl.close();
    if (error instanceof JoinInputError) {
      process.stderr.write(`pdlc: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  rl.close();

  const { repoRoot } = result;
  await tuiMain(repoRoot, repoRoot);
  return;
}

/**
 * `pdlc doctor` — dispatched from `main()` alongside `init`/`join`, before
 * mount resolution and `hasHeadlessFlag`/`runMCCli`'s strict:false parser
 * (same bug class those two already document: a bare positional would
 * otherwise be swallowed as a headless prompt). Unlike `init`/`join`, doctor
 * needs an EXISTING repo — `findRepoRoot` from the cwd, never `selectMount`
 * (report-only by default, so there is no mount-confinement concern here).
 */
async function runDoctorDispatch(): Promise<void> {
  const repoRoot = findRepoRoot(process.cwd());
  if (!repoRoot) {
    process.stderr.write('pdlc: run pdlc doctor inside a value-stream repo.\n');
    process.exit(1);
  }

  const fixIndexes = stripValueFlag('--fix-indexes');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string): Promise<string> => rl.question(question);
  try {
    const report = await runDoctor({ repoRoot, fixIndexesDir: fixIndexes.present ? (fixIndexes.value ?? '.') : undefined }, { ask });
    if (report.stopped) process.exitCode = 1;
  } finally {
    rl.close();
  }
}

/**
 * `pdlc migrate` — same pre-mount dispatch shape as `doctor`. Refuses
 * outside an interactive terminal (`runMigrate`'s own TTY gate) — this
 * dispatch only ever runs on the real interactive-TTY path, so it always
 * passes a live `ask`.
 */
async function runMigrateDispatch(): Promise<void> {
  const repoRoot = findRepoRoot(process.cwd());
  if (!repoRoot) {
    process.stderr.write('pdlc: run pdlc migrate inside a value-stream repo.\n');
    process.exit(1);
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string): Promise<string> => rl.question(question);
  try {
    const result = await runMigrate({ repoRoot }, { ask });
    if (!result.ok) {
      process.stderr.write(`pdlc: ${result.reason ?? 'migration did not complete'}\n`);
      process.exitCode = 1;
    }
  } finally {
    rl.close();
  }
}

/**
 * `pdlc approve <spec-id>` — same pre-mount, interactive-TTY-only dispatch
 * shape as `doctor`/`migrate` above. This is the PM-facing wrapper for the
 * single human-only edge in the system (a Spec's `grilled -> ready` flip):
 * it must never be reachable except from a live interactive terminal, so it
 * refuses cleanly here before ever touching `.pdlc/pdlc-sync.mjs` — both when
 * there is no real TTY (agent automation, CI, piped input) and when no
 * spec-id was given. See src/approve.ts for the subprocess/render split.
 */
async function runApproveDispatch(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(
      'pdlc: marking a Spec "ready" is your call — run `pdlc approve <spec-id>` yourself, from your own terminal.\n',
    );
    process.exit(1);
  }

  const specId = process.argv[3];
  if (!specId) {
    process.stderr.write('pdlc: `pdlc approve` needs a spec id — run `pdlc approve <spec-id>`.\n');
    process.exit(1);
  }

  const repoRoot = findRepoRoot(process.cwd());
  if (!repoRoot) {
    process.stderr.write('pdlc: run pdlc approve inside a value-stream repo.\n');
    process.exit(1);
  }

  const result = runApproveReady(repoRoot, specId);
  const report = renderApproveResult(specId, result);
  for (const line of report.lines) process.stdout.write(`${line}\n`);
  if (!report.ok) process.exitCode = 1;
}

async function tuiMain(repoRoot: string, mount: string, pipedInput?: string | null, initialMessage?: string) {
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
    ...(initialMessage
      ? { initialMessage }
      : pipedInput
        ? { initialMessage: `The following was piped via stdin:\n\n${pipedInput}` }
        : {}),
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

  // `pdlc init` is a pre-mount, pre-repo command — it must never reach mount
  // resolution or `hasHeadlessFlag`/`runMCCli`'s strict:false parser, which
  // would otherwise swallow "init" as a headless prompt (ticket 10 risk).
  if (process.argv[2] === 'init') {
    return runInitDispatch();
  }

  // `pdlc join` is the same pre-mount, pre-repo shape as `pdlc init` — it
  // must dispatch here too, before `hasHeadlessFlag`/`runMCCli`'s
  // strict:false parser would otherwise swallow the bare "join" positional
  // as a headless prompt (ticket 10's risk note, same bug class).
  if (process.argv[2] === 'join') {
    return runJoinDispatch();
  }

  // `pdlc doctor`/`pdlc migrate` (ticket 19) are the same pre-mount,
  // pre-repo-selection dispatch shape as `init`/`join` — they must dispatch
  // here too, before `hasHeadlessFlag`/`runMCCli`'s strict:false parser would
  // otherwise swallow the bare positional as a headless prompt (the same
  // bug class documented above for `init`/`join`).
  if (process.argv[2] === 'doctor') {
    return runDoctorDispatch();
  }
  if (process.argv[2] === 'migrate') {
    return runMigrateDispatch();
  }
  if (process.argv[2] === 'approve') {
    return runApproveDispatch();
  }

  // Strip pdlc-specific flags out of argv before anything reads it — the
  // SDK's headless arg parser is strict:false, so a stray flag would
  // otherwise be swallowed as a positional prompt.
  const hadMountFlag = process.argv.includes('--mount');
  const mountArg = stripMountFlag();
  if (hadMountFlag && mountArg === undefined) {
    process.stderr.write('pdlc: --mount requires a path (e.g. --mount products/<name> or --mount .)\n');
    process.exit(1);
  }

  // Studio-boot flags (ticket 17): --tui keeps the terminal UI instead of
  // booting the browser studio; --no-open/--port tune the studio boot.
  // Stripped here — before hasHeadlessFlag/runMCCli's strict:false parser —
  // for the exact same reason --mount is (see stripMountFlag's doc comment).
  const tuiRequested = stripBooleanFlag('--tui');
  const noOpen = stripBooleanFlag('--no-open');
  const hadPortFlag = process.argv.includes('--port');
  const portFlag = stripValueFlag('--port');
  let studioPort: number | undefined;
  if (hadPortFlag) {
    const parsed = portFlag.value !== undefined ? Number(portFlag.value) : NaN;
    if (!Number.isInteger(parsed) || parsed <= 0) {
      process.stderr.write('pdlc: --port requires a positive integer (e.g. --port 4711)\n');
      process.exit(1);
    }
    studioPort = parsed;
  }

  // Computed once, before mount resolution, so resolveMountOrExit's no-repo
  // dispatch can treat a headless invocation the same as a non-TTY one — a
  // headless run has no browser/terminal to run the wizard's demo-stream
  // consent prompt in, so it must never provision anything on its own
  // (ticket 18 review finding: silently writing to disk for `pdlc -p ...`
  // in CI/scripts is undisclosed side effects, not a courtesy).
  const isHeadless = hasHeadlessFlag(process.argv);

  const { repoRoot, mount } = await resolveMountOrExit(mountArg, isHeadless);

  // Headless runs go through the stock mastracode CLI with the pdlc extras
  // passed as config overrides, so `pdlc -p` gets the same harness, mount,
  // and write confinement as the TUI. Headless never boots the studio.
  if (isHeadless) {
    return runMCCli(undefined, buildPdlcCreateOptions({ repoRoot, mount }));
  }

  // When stdin is piped (e.g. `cat foo | pdlc`), drain the pipe fully before
  // starting the TUI. Piped input never boots the studio either.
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

  // Interactive TTY: boot the CI-prebuilt server+SPA studio by default.
  // `--tui` always keeps the terminal UI; otherwise fall back to the TUI
  // (with a one-time warning) only when no prebuilt server is shipped/found —
  // a dev convenience for the monorepo before `web:build` has ever run.
  if (!tuiRequested) {
    const serverDir = resolveServerDir(pkgRoot);
    if (serverDir) {
      const exitCode = await runStudio({ repoRoot, mount, serverDir, pkgRoot, noOpen, port: studioPort });
      process.exit(exitCode);
    }
    process.stderr.write(
      'pdlc: no prebuilt server found (set PDLC_SERVER_DIR, or run `pnpm web:build` in mastracode/web for local dev) — falling back to the TUI.\n',
    );
  }

  return tuiMain(repoRoot, mount, pipedInput);
}

main().catch(error => {
  handleFatalError(error);
});
