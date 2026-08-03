/**
 * pdlc-studio onboarding wizard routes (ticket 18 §C): four-screen browser
 * flow — Claude OAuth, API-key fallback (reuses the existing
 * `PUT /web/config/providers/:provider/key`, config-routes.ts:358), GitHub
 * (skippable), demo-stream offer — landing on `studio.json.onboarded = true`.
 *
 * All routes here are `requiresAuth: false` at the Mastra layer for the same
 * reason every other `/web/*` route is (see config-routes.ts): the boot-token
 * gate (`mastra.setServerMiddleware`, no exempt paths) already covers the
 * browser via the launch-URL cookie exchange before any of these are ever
 * reachable. Nothing here is added as a gate-exempt path.
 *
 * GitHub: mirrors `mastracode/pdlc/src/share.ts`'s established pattern (ticket
 * 06/16) rather than the brief's literal "spawn `gh auth login`" — that file
 * documents explicitly why the tool never attempts the device flow itself:
 * `gh auth login` IS the device flow, and it needs a real interactive
 * terminal this server's non-TTY process doesn't have. So `github/start` only
 * probes `gh auth status` and reports a `Run: gh auth login` remedy when it
 * isn't already authenticated (same string share.ts's own `needs-you` state
 * uses) — it never spawns the login flow. `github/status` re-probes for the
 * wizard to poll after the PM runs that command themselves. Skipping (or `gh`
 * being absent entirely) writes zero state: local-only mode is just the
 * absence of a token, which the sync layer already renders as needs-you.
 */
import { execFile } from 'node:child_process';

import { registerApiRoute } from '@mastra/core/server';
import type { ApiRoute } from '@mastra/core/server';

import type { AuthStorage } from '@mastra/code-sdk/auth/storage';
import { loginAnthropic } from '@mastra/code-sdk/auth/providers/anthropic';

import { markOnboarded, readStudioConfig } from '../../../pdlc/src/studio-config.js';

export interface OnboardingRoutesDeps {
  authStorage: AuthStorage;
}

// ── Wire contracts (re-exported by shared/api/types.ts) ─────────────────────

export interface AnthropicStartResponse {
  authUrl: string;
}

export interface OnboardingOkResponse {
  ok: true;
}

export interface OnboardingErrorResponse {
  error: string;
}

export interface GithubStartResponse {
  available: boolean;
  authenticated: boolean;
  hint?: string;
}

export interface GithubStatusResponse {
  authenticated: boolean;
}

export interface OnboardingStatusResponse {
  onboarded: boolean;
}

/**
 * Injectable for tests — real implementation shells out via `execFile` and
 * throws on a nonzero exit code (mirrors `execFileSync`'s own contract, and
 * `mastracode/pdlc/src/share.ts`'s `exec` wrapper).
 */
export type ExecFn = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

function defaultExec(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolvePromise({ stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

// ---------------------------------------------------------------------------
// Anthropic OAuth pending-flow map
// ---------------------------------------------------------------------------

interface PendingAnthropicFlow {
  id: number;
  resolveCode: (code: string) => void;
  rejectCode: (err: Error) => void;
  /** Resolves once `complete` has handed a code to `loginAnthropic` and the token exchange finishes. */
  credentials: Promise<{ refresh: string; access: string; expires: number }>;
}

// Module-level: a server restart between start/complete clears this map by
// construction (fresh module load), which is exactly the "409 cleanly" ticket
// 18 asks for — there is nothing to persist across a restart, the PKCE
// verifier only ever lived in `loginAnthropic`'s closure.
let currentFlow: PendingAnthropicFlow | undefined;
let flowCounter = 0;

/** Exported for tests only — resets the module-level pending-flow state between cases. */
export function __resetOnboardingState(): void {
  currentFlow?.rejectCode(new Error('reset'));
  currentFlow?.credentials.catch(() => {});
  currentFlow = undefined;
  flowCounter = 0;
}

/**
 * Build the onboarding routes:
 *   - `POST /web/pdlc/onboarding/anthropic/start`     — begin OAuth, returns `{authUrl}`
 *   - `POST /web/pdlc/onboarding/anthropic/complete`  — `{code}` -> stores the credential
 *   - `POST /web/pdlc/onboarding/github/start`        — probes `gh auth status`, never spawns the login flow itself
 *   - `GET  /web/pdlc/onboarding/github/status`       — re-probes for the wizard to poll after the PM runs `gh auth login`
 *   - `POST /web/pdlc/onboarding/complete`             — writes `studio.json.onboarded = true`
 *   - `GET  /web/pdlc/onboarding/status`               — reads the live `studio.json.onboarded`
 *     (ticket 18 review finding: the baked `runtimeConfig.pdlc.onboarded` is a
 *     boot-time snapshot — a refresh/second tab after `complete` re-injects the
 *     stale `false` it had at server start, resurrecting the wizard. This
 *     route is the same `readStudioConfig()` `complete` writes through, so the
 *     client can treat the baked value as only an initial hint.)
 */
export function buildOnboardingRoutes(deps: OnboardingRoutesDeps, exec: ExecFn = defaultExec): ApiRoute[] {
  const { authStorage } = deps;

  return [
    registerApiRoute('/web/pdlc/onboarding/anthropic/start', {
      method: 'POST',
      requiresAuth: false,
      handler: async c => {
        // A new start supersedes any prior pending flow — never leak the old
        // flow's resolver, reject it so its credentials promise settles.
        if (currentFlow) {
          currentFlow.rejectCode(new Error('superseded by a new login attempt'));
          currentFlow.credentials.catch(() => {});
        }

        const id = ++flowCounter;
        let resolveCode!: (code: string) => void;
        let rejectCode!: (err: Error) => void;
        const codePromise = new Promise<string>((res, rej) => {
          resolveCode = res;
          rejectCode = rej;
        });

        let resolveAuthUrl!: (url: string) => void;
        const authUrlPromise = new Promise<string>(res => {
          resolveAuthUrl = res;
        });

        const credentials = loginAnthropic(
          url => resolveAuthUrl(url),
          () => codePromise,
        );
        // Never let a superseded/rejected flow's rejection surface as an
        // unhandled rejection — the caller of `complete` is the only
        // consumer that awaits this promise for real.
        credentials.catch(() => {});

        currentFlow = { id, resolveCode, rejectCode, credentials };

        try {
          const authUrl = await authUrlPromise;
          return c.json({ authUrl });
        } catch (error) {
          return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
        }
      },
    }),

    registerApiRoute('/web/pdlc/onboarding/anthropic/complete', {
      method: 'POST',
      requiresAuth: false,
      handler: async c => {
        const flow = currentFlow;
        if (!flow) {
          return c.json({ error: 'No pending Anthropic login — call start first' }, 409);
        }

        let body: { code?: unknown };
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: 'Invalid JSON body' }, 400);
        }
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!code) return c.json({ error: 'Missing required field: code' }, 400);

        flow.resolveCode(code);
        try {
          const credentials = await flow.credentials;
          // Only clear the module-level flow if it hasn't already been
          // superseded by a newer `start` call while this exchange was in flight.
          if (currentFlow === flow) currentFlow = undefined;
          authStorage.set('anthropic', { type: 'oauth', ...credentials });
          return c.json({ ok: true });
        } catch (error) {
          if (currentFlow === flow) currentFlow = undefined;
          // Token-exchange failure surfaces as a JSON error, never a crash.
          return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
        }
      },
    }),

    registerApiRoute('/web/pdlc/onboarding/github/start', {
      method: 'POST',
      requiresAuth: false,
      handler: async c => {
        try {
          await exec('gh', ['--version']);
        } catch {
          return c.json({ available: false, authenticated: false, hint: 'GitHub CLI (gh) is not installed — skip is fine, sync stays local-only.' });
        }
        try {
          await exec('gh', ['auth', 'status']);
          return c.json({ available: true, authenticated: true });
        } catch {
          // Never spawn `gh auth login` ourselves — see the file-level doc
          // comment. Hand the PM the exact remedy string share.ts's own
          // needs-you state uses.
          return c.json({ available: true, authenticated: false, hint: 'Run: gh auth login' });
        }
      },
    }),

    registerApiRoute('/web/pdlc/onboarding/github/status', {
      method: 'GET',
      requiresAuth: false,
      handler: async c => {
        try {
          await exec('gh', ['auth', 'status']);
          return c.json({ authenticated: true });
        } catch {
          return c.json({ authenticated: false });
        }
      },
    }),

    registerApiRoute('/web/pdlc/onboarding/status', {
      method: 'GET',
      requiresAuth: false,
      handler: c => {
        try {
          const { onboarded } = readStudioConfig();
          return c.json({ onboarded });
        } catch (error) {
          return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
        }
      },
    }),

    registerApiRoute('/web/pdlc/onboarding/complete', {
      method: 'POST',
      requiresAuth: false,
      handler: c => {
        try {
          markOnboarded();
          return c.json({ ok: true });
        } catch (error) {
          return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
        }
      },
    }),
  ];
}
