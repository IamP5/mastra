/**
 * Platform-deployable Mastra entry for MastraCode.
 *
 * `mastra build` requires the entry to export a `Mastra` instance named
 * `mastra` (validated by the `checkConfigExport` Babel plugin). Everything
 * outside that instance is discarded — the deployer generates its own Hono
 * server via `createHonoServer(mastra, ...)`. So this entry folds the ENTIRE
 * web surface onto the instance the deployer builds from:
 *
 *   - `server.apiRoutes`   — the custom `/web/*` routes (fs / config / github),
 *                            already migrated off `/api`, `requiresAuth: false`.
 *   - `server.middleware`  — the WorkOS auth gate (bare handler, runs first) and
 *                            the same-origin SPA static middleware.
 *   - `server.cors`        — the SPA is hosted separately (static host / CDN),
 *                            so cross-origin credentialed requests are allowed
 *                            for the configured origin(s).
 *
 * This entry is the single web surface. The Mastra CLI consumes it everywhere:
 * `mastra dev` (local), `mastra build`, and `mastra deploy` all bundle this
 * module and let the deployer generate the server — there is no separate
 * hand-wired dev bootstrap.
 *
 * NOTE: the deployer's own static serving is Studio-only. The SPA (vite build
 * output) is served same-origin at `/` by the SPA middleware below when a
 * build is found (`web:build` produces one); `server.cors` remains only for
 * the optional separately-hosted-SPA setup. In dev, Vite serves the SPA and
 * proxies API paths here instead.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Mastra } from '@mastra/core/mastra';
import type { RequestContext } from '@mastra/core/request-context';
import type { Middleware } from '@mastra/core/server';
import { prepareAgentControllerMount } from '@mastra/code-sdk';
import { resolveModel } from '@mastra/code-sdk/agents/model';
import { TokenOptProcessor } from '../../../t0/src/token-opt/processor.js';
import { tokenModeTool } from '../../../t0/src/tools/token-mode-tool.js';
import { t0WorkflowTool } from '../../../t0/src/tools/workflow-tool.js';
import { configureT0Runner, defaultTierModelId } from '../../../t0/src/workflows/runner.js';
import { RedisStreamsPubSub } from '@mastra/redis-streams';
import { buildAuthRoutes, createWebAuthGate, createWebAuthProvider, isWebAuthEnabled } from '../web/auth.js';
import { buildLinearAgentTools } from '../web/linear/agent-tools.js';
import { handleServerError } from '../web/server-error.js';
import {
  createGithubSubscriptionTools,
  parseCreatedPullRequest,
  subscribeCurrentSessionToPullRequest,
} from '../web/github/session-subscriptions.js';
import { createBootTokenGate } from '../web/boot-token.js';
import { resolvePdlcFold } from '../web/pdlc-fold.js';
import { createSpaStaticMiddleware, resolveUiDistDir } from '../web/spa-static.js';
import {
  assembleWebApiRoutes,
  resolveFactoryReady,
  resolveGithubReady,
  resolveIntakeReady,
  resolveLinearReady,
} from '../web/web-surface.js';
import type { WebApiRoutesDeps } from '../web/web-surface.js';

type BuildApiRoutesDeps = Pick<WebApiRoutesDeps, 'controller' | 'authStorage'>;

const CONTROLLER_ID = 'code';

/**
 * Browser-facing origin used to build GitHub OAuth/install callback URLs and to
 * derive the WorkOS redirect URI. On the platform the SPA is hosted separately,
 * so this MUST be set to the public API origin via `MASTRACODE_PUBLIC_URL`.
 */
const publicOrigin = (process.env.MASTRACODE_PUBLIC_URL ?? 'http://localhost:4111').replace(/\/+$/, '');

/**
 * Allowed cross-origin SPA origins (comma-separated). The SPA is served from a
 * separate static host, so credentialed requests must be explicitly allowed.
 */
const allowedOrigins = (process.env.MASTRACODE_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map(o => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

// GitHub App + cloud-sandbox readiness, resolved BEFORE constructing Mastra so
// the github routes are simply omitted from `apiRoutes` when unavailable. Fails
// soft (see resolveGithubReady).
const githubReady = await resolveGithubReady();

// Linear intake readiness, same fail-soft pattern as GitHub.
const linearReady = await resolveLinearReady();

// Intake source configuration (Settings › Intake) — needs at least one source.
const intakeReady = await resolveIntakeReady(githubReady || linearReady);

// Factory work-item board — hangs off GitHub projects, same fail-soft pattern.
const factoryReady = await resolveFactoryReady(githubReady);

// Distributed pub/sub: when `REDIS_URL` is set, events (streams, workflows,
// signals) ride Redis Streams so multiple web server processes can share one
// event bus. RedisStreamsPubSub also implements LeaseProvider, so passing
// `crossProcessPubSub` lets the controller drop its file-based thread locks in
// favor of pubsub-coordinated leases. Without `REDIS_URL` (bare local dev) the
// in-process default applies.
const redisUrl = process.env.REDIS_URL;
const pubsub = redisUrl ? new RedisStreamsPubSub({ url: redisUrl }) : undefined;
if (redisUrl) {
  // Redact credentials before logging (REDIS_URL may embed a password).
  let redisTarget = 'redis';
  try {
    const parsed = new URL(redisUrl);
    redisTarget = `${parsed.protocol}//${parsed.host}`;
  } catch {
    // Unparseable URL — RedisStreamsPubSub will surface the real error; keep the log generic.
  }
  console.log(`[PubSub] REDIS_URL set — event bus on Redis Streams (${redisTarget}), cross-process leases enabled.`);
}

// t0-code distribution folding: with T0_CODE truthy, run the web surface as
// t0-code — `.t0-code` config dir, the bundled harness (skills, slash
// commands, harness instructions), the t0_workflow / t0_token_mode tools, and
// the token-opt input processor — mirroring mastracode/t0/src/main.ts. The
// harness dir is resolved from T0_HARNESS_DIR or the monorepo layout
// (web dev/build runs with cwd = mastracode/web).
const t0Enabled = ['1', 'true', 'yes', 'on'].includes((process.env.T0_CODE ?? '').trim().toLowerCase());
// Candidates cover both cwds the entry runs under: mastracode/web (vite/tsc)
// and mastracode/web/src/mastra (`mastra dev --dir src/mastra`).
const t0HarnessDir =
  process.env.T0_HARNESS_DIR ??
  [resolve(process.cwd(), '../t0/harness'), resolve(process.cwd(), '../../../t0/harness')].find(existsSync) ??
  resolve(process.cwd(), '../t0/harness');

function buildT0MountExtras() {
  if (!t0Enabled) return {};
  if (!existsSync(t0HarnessDir)) {
    console.warn(`[t0-code] harness dir not found at ${t0HarnessDir} — set T0_HARNESS_DIR. Running without harness.`);
  }
  const skillsDir = join(t0HarnessDir, 'skills');
  const commandsDir = join(t0HarnessDir, 'commands');
  const instructionsFile = join(t0HarnessDir, 'instructions.md');
  const extraInstructions: string[] = [];
  if (existsSync(instructionsFile)) {
    const instructions = readFileSync(instructionsFile, 'utf8').trim();
    if (instructions.length > 0) extraInstructions.push(instructions);
  }
  // Workflow subagent model tiers resolve through the SDK's auth-aware model
  // resolution (lazy — invoked when a workflow subagent starts).
  configureT0Runner({ resolveModel: tier => resolveModel(defaultTierModelId(tier)) });
  console.log(`[t0-code] T0_CODE set — mounting the t0 harness from ${t0HarnessDir} (config dir .t0-code).`);
  return {
    configDir: '.t0-code',
    extraSkillPaths: existsSync(skillsDir) ? [skillsDir] : [],
    extraCommandPaths: existsSync(commandsDir) ? [commandsDir] : [],
    extraInstructions,
    extraInputProcessors: [new TokenOptProcessor()],
  };
}

// pdlc-studio distribution folding: with PDLC_STUDIO truthy, run the web
// surface as pdlc-studio — `.pdlc` config dir, its harness, kb_status /
// kb_commit / kb_add_product tools, the dirty-tree reminder, and a
// distribution-scoped runtime-config block for the SPA (repo root, mounts,
// active mount, branding). See src/web/pdlc-fold.ts for the whole fold.
const pdlcFold = await resolvePdlcFold();
// Both folds mount their own configDir/harness — running both at once would
// silently merge two distributions into one config dir. Fail fast instead.
if (t0Enabled && pdlcFold) {
  throw new Error('T0_CODE and PDLC_STUDIO cannot both be enabled — they mount conflicting config dirs.');
}

const webAuthEnabled = isWebAuthEnabled();

const redirectUri = process.env.WORKOS_REDIRECT_URI ?? `${publicOrigin}/auth/callback`;

// One WorkOS provider for the process, shared by the gate middleware and the
// public `/auth/*` routes so session encryption/validation stays consistent.
const authProvider = webAuthEnabled ? createWebAuthProvider(redirectUri) : undefined;

// Build the real production controller (agents, modes, tools, memory, OM, MCP,
// providers) — identical to the terminal app — and register it on a Mastra whose
// `server` config owns the whole web surface. The deployer generates its Hono
// server from THIS instance, so the gate, custom routes, and CORS all ride along.
//
// Agent state (threads, messages, memory, OM, recall vectors) lives in the
// single app Postgres (`APP_DATABASE_URL`) alongside the github/app tables —
// one shared DB for all users, separated by `resourceId` scoping. Without
// `APP_DATABASE_URL` (bare local dev) the default storage resolution applies
// (local libSQL file).
const prepared = await prepareAgentControllerMount({
  controllerId: CONTROLLER_ID,
  disableGithubSignals: true,
  ...(process.env.APP_DATABASE_URL
    ? { storage: { backend: 'pg', connectionString: process.env.APP_DATABASE_URL } }
    : {}),
  ...buildT0MountExtras(),
  ...(pdlcFold?.mountExtras ?? {}),
  ...(githubReady || linearReady || t0Enabled || pdlcFold
    ? {
        extraTools: async ({ requestContext }: { requestContext: RequestContext }) => ({
          ...(t0Enabled ? { [t0WorkflowTool.id]: t0WorkflowTool, [tokenModeTool.id]: tokenModeTool } : {}),
          ...(pdlcFold ? pdlcFold.kbTools : {}),
          ...(linearReady ? await buildLinearAgentTools({ requestContext }) : {}),
          ...(githubReady ? createGithubSubscriptionTools(requestContext) : {}),
        }),
      }
    : {}),
  ...(githubReady
    ? {
        postToolObserver: async (context: {
          toolName: string;
          input: unknown;
          output?: unknown;
          error?: unknown;
          context: unknown;
        }) => {
          const pullRequestUrl = parseCreatedPullRequest(context);
          const requestContext = (context.context as { requestContext?: RequestContext } | undefined)?.requestContext;
          if (pullRequestUrl && requestContext) {
            await subscribeCurrentSessionToPullRequest(requestContext, pullRequestUrl, 'auto-gh-pr-create');
          }
        },
      }
    : {}),
  ...(pubsub ? { pubsub, crossProcessPubSub: true } : {}),
  buildApiRoutes: ({ controller, authStorage }: BuildApiRoutesDeps) => [
    // Public WorkOS `/auth/*` routes (login/callback/logout/me). Folded in as
    // `apiRoutes` (not plain Hono routes) because the entry can't touch the Hono
    // app the deployer generates. `requiresAuth: false`; the gate skips `/auth/*`.
    ...(authProvider ? buildAuthRoutes(authProvider, redirectUri) : []),
    // Custom `/web/*` routes (fs / config / github).
    ...assembleWebApiRoutes({
      controller,
      authStorage,
      publicOrigin,
      githubReady,
      linearReady,
      intakeReady,
      factoryReady,
      kbMounts: pdlcFold
        ? {
            repoRoot: pdlcFold.runtimeConfig.pdlc.repoRoot,
            mounts: pdlcFold.runtimeConfig.pdlc.mounts,
            defaultMount: pdlcFold.runtimeConfig.pdlc.activeMount,
          }
        : undefined,
    }),
  ],
  buildServerConfig: () => {
    const cors = allowedOrigins.length ? { cors: { origin: allowedOrigins, credentials: true } } : {};
    // Log route errors with method/path/stack and answer with structured JSON
    // instead of an opaque `Internal Server Error`. Applied by the deployer to
    // both the top-level app and the custom-route sub-app.
    const onError = { onError: handleServerError };
    // Same-origin SPA: when a vite build is present (see resolveUiDistDir),
    // serve it at `/` from this server. Mounted last so the auth gate (when
    // enabled) covers it; it always passes `/api`, `/web`, `/auth` through.
    const uiDist = resolveUiDistDir();
    const spa = uiDist ? [createSpaStaticMiddleware(uiDist, { runtimeConfig: pdlcFold?.runtimeConfig })] : [];
    // Loopback binding for the pdlc-studio prebuilt server: serverOptions.host
    // takes precedence over MASTRA_HOST in the deployer, so the fold returns
    // it explicitly rather than relying on the env var alone (an omitted
    // hostname binds all interfaces). Only set when pdlcFold is truthy — this
    // must never affect the platform/stock server's bind address.
    const host = pdlcFold ? { host: process.env.MASTRA_HOST ?? '127.0.0.1' } : {};
    if (!webAuthEnabled || !authProvider) {
      // Auth disabled: SPA + CORS only. The boot gate (if any) is wired
      // separately via `mastra.setServerMiddleware` below — see the comment
      // there for why `server.middleware` can't carry it.
      return { ...(spa.length ? { middleware: spa } : {}), ...cors, ...onError, ...host };
    }

    // Ordered middleware. The deployer applies these AFTER its context
    // middleware sets `c.set('mastra', mastra)` and BEFORE routes, so:
    //   1. gate  — validates the WorkOS session, stashes the user, and 401s /
    //              redirects unauthenticated requests. Skips public `/auth/*`.
    //   2. spa   — serves the built UI for everything the server doesn't own.
    return {
      middleware: [createWebAuthGate(authProvider), ...spa],
      ...cors,
      ...onError,
      ...host,
    };
  },
});

// Construct the server-owned Mastra HERE so the `new Mastra(...)` literal lives
// in the entry file. The deployer's `checkConfigExport` Babel plugin only marks
// the config valid when it finds `export const mastra = new Mastra(...)` (or an
// `export { x as mastra }` where `x = new Mastra(...)`) in the entry source AST.
// `prepared.mastraArgs` already carries the controller (via `agentControllers`),
// storage, and the assembled `server` config (middleware + apiRoutes + cors).
export const mastra = new Mastra(prepared.mastraArgs);

// pdlc-studio per-boot token gate (ticket 17): enabled solely by
// PDLC_BOOT_TOKEN being a non-empty env var, independent of the pdlc fold
// itself — keyed on the token alone so stock/platform builds (no
// PDLC_BOOT_TOKEN) are byte-unaffected.
//
// Wired via `mastra.setServerMiddleware` (core API, NOT `server.middleware`
// in `buildServerConfig` above) because the deployer applies these two paths
// at very different points in Hono's registration-order dispatch
// (packages/deployer/src/server/index.ts): `mastra.getServerMiddleware()` is
// applied immediately after the context middleware — BEFORE
// `setupBrowserStream` registers the `/browser/:agentId/stream` WS-upgrade
// route and BEFORE the `/health` endpoint — while `server.middleware` is
// applied much later, after CORS, `/health`, and the browser-stream route are
// already live. A gate wired through `server.middleware` alone never sees
// requests to those two paths, letting them bypass the boot token entirely.
// `setServerMiddleware([{ path: '*', handler: ... }])` closes that gap by
// running before everything the deployer registers.
const bootToken = process.env.PDLC_BOOT_TOKEN;
if (bootToken) {
  // Cast needed for the same reason the deployer itself casts middleware
  // handlers when dispatching `{ path, handler }` entries (see
  // `app.use(middleware.path, middleware.handler as unknown as
  // HonoMiddlewareHandler)` in `packages/deployer/src/server/index.ts`):
  // `@mastra/core`'s bundled `hono` types (from its own `dist/_types`) are a
  // structurally-identical but nominally distinct instantiation from the
  // `hono` this package imports its own `Context`/`MiddlewareHandler` types
  // from, so `Context`'s `[GET_MATCH_RESULT]` brand fails identity even
  // though both resolve to the same `hono@^4.12` shape at runtime. `as any`
  // sidesteps the type-identity mismatch; the runtime value is unchanged —
  // still the exact function `createBootTokenGate` returns.
  const bootGateMiddleware: Middleware[] = [{ path: '*', handler: createBootTokenGate(bootToken) as any }];
  mastra.setServerMiddleware(bootGateMiddleware);
}

// Post-construct boot: initialize the controller (which now inherits this
// instance's storage) and start its workers. Runs at module load via top-level
// await, so the deployer imports a fully-booted instance.
await prepared.finalize();
