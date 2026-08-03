/**
 * Per-boot token gate for the pdlc-studio prebuilt server (ticket 17).
 *
 * The pdlc CLI spawns the server loopback-only and mints a random token per
 * boot (`PDLC_BOOT_TOKEN`); this middleware is the only thing standing
 * between "server bound to 127.0.0.1" and "any local process/tab can drive
 * the agent over the mounted repo". There are deliberately no exempt paths —
 * unlike the WorkOS gate (which must leave `/auth/*` and the sign-in page
 * public), the boot token has no login flow to bootstrap: the browser is
 * handed a URL carrying the token in `?pdlc_token=`, exchanges it for a
 * cookie on first load, and every subsequent request (including `/auth/*`
 * were WorkOS ever layered on top, and `/assets/*`) must carry it too.
 *
 * Wiring: `createBootTokenGate` returns a bare Hono middleware handler, the
 * same shape as `createWebAuthGate` (see auth.ts) — but it is NOT wired
 * through `server.middleware` in `buildServerConfig` (`src/mastra/index.ts`).
 * The deployer (packages/deployer/src/server/index.ts) applies
 * `mastra.getServerMiddleware()` immediately after its context middleware —
 * before it registers `/health` and the `/browser/:agentId/stream`
 * WebSocket-upgrade route — while `server.middleware` is applied much later,
 * after both are already live. A gate wired only through `server.middleware`
 * would never see requests to those two paths. So the entry instead calls
 * `mastra.setServerMiddleware([{ path: '*', handler: createBootTokenGate(...) }])`
 * on the constructed `Mastra` instance right after `new Mastra(...)`, ahead
 * of the WorkOS gate and the SPA static middleware (which answers `/`), so
 * nothing downstream — including `/health` and the browser-stream upgrade —
 * ever sees an unauthenticated request.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import type { Context } from 'hono';

/** Cookie the browser is handed after a successful `?pdlc_token=` exchange. */
const COOKIE_NAME = 'pdlc_boot';

/** Header alternative to the cookie — used by the CLI's own health-check poll. */
const HEADER_NAME = 'x-pdlc-boot-token';

/** Query param carrying the token on the CLI-minted launch URL. */
const QUERY_PARAM = 'pdlc_token';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time string comparison, robust to length mismatches (which
 * `timingSafeEqual` itself throws on). Hashing both sides to a fixed-length
 * digest first means the actual `timingSafeEqual` call always compares
 * equal-length buffers regardless of the candidate's length.
 */
function safeEquals(expected: string, candidate: string | undefined | null): boolean {
  if (!candidate) return false;
  return timingSafeEqual(sha256(expected), sha256(candidate));
}

/** Parse a `Cookie` header into a name -> value map (no decoding beyond trim). */
function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

/**
 * Build the `Set-Cookie` value for the boot-token cookie. `HttpOnly` (never
 * readable from page JS), `SameSite=Lax` (survives the top-level redirect
 * that mints it), `Path=/` (covers the whole app), no `Max-Age` — the cookie
 * lives for the browser session, matching the server's own per-boot lifetime.
 */
function bootCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax`;
}

/**
 * Hono middleware gating every request behind a per-boot token. Enabled by
 * the caller solely when `PDLC_BOOT_TOKEN` is a non-empty env var (see the
 * `buildServerConfig` wiring in `src/mastra/index.ts`) — absent that, this
 * middleware is never constructed, so stock/platform builds are unaffected.
 *
 * Contract:
 *   - GET/HEAD with a matching `?pdlc_token=` → set the `pdlc_boot` cookie
 *     and 302 to the same URL with the param stripped (never leave the token
 *     sitting in browser history / referrers longer than the one redirect).
 *   - Otherwise: a matching `pdlc_boot` cookie or `x-pdlc-boot-token` header
 *     → pass through.
 *   - Anything else → 401 JSON. No exempt paths.
 */
export function createBootTokenGate(token: string) {
  return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    const method = c.req.method;

    if (method === 'GET' || method === 'HEAD') {
      const url = new URL(c.req.url);
      const queryToken = url.searchParams.get(QUERY_PARAM);
      if (queryToken !== null && safeEquals(token, queryToken)) {
        url.searchParams.delete(QUERY_PARAM);
        const redirectTo = `${url.pathname}${url.search}`;
        c.header('Set-Cookie', bootCookie(token));
        return c.redirect(redirectTo, 302);
      }
    }

    const cookies = parseCookies(c.req.header('Cookie'));
    if (safeEquals(token, cookies[COOKIE_NAME])) {
      return next();
    }

    if (safeEquals(token, c.req.header(HEADER_NAME))) {
      return next();
    }

    return c.json({ error: 'unauthorized' }, 401);
  };
}
