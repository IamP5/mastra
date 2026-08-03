/**
 * Integration test for the boot-token gate's wiring path (ticket 17 fix
 * directive 1 / findings 1+4): the gate must be applied via
 * `mastra.setServerMiddleware(...)` on the constructed `Mastra` instance —
 * NOT via `server.middleware` — because the deployer's `createHonoServer`
 * applies `mastra.getServerMiddleware()` immediately after its context
 * middleware, BEFORE it registers `/health` and the `/browser/:agentId/stream`
 * WebSocket-upgrade route (see `setupBrowserStream`), while `server.middleware`
 * is applied much later — after both are already live. This test builds the
 * REAL server via the deployer's `createHonoServer` (not a bare Hono app) so
 * it exercises the actual registration order, and would have caught findings
 * 1 and 4 (the gate bypass on those two routes) had it existed before them.
 */
import { Mastra } from '@mastra/core/mastra';
import { createHonoServer } from '@mastra/deployer/server';
import { describe, expect, it } from 'vitest';
import { createBootTokenGate } from './boot-token.js';

const TOKEN = 'a'.repeat(64);

async function buildGatedServer() {
  const mastra = new Mastra({});
  mastra.setServerMiddleware([{ path: '*', handler: createBootTokenGate(TOKEN) }]);
  return createHonoServer(mastra, { tools: {} });
}

describe('boot-token gate wired via mastra.setServerMiddleware (real deployer server)', () => {
  it('401s GET / without a token', async () => {
    const app = await buildGatedServer();
    const res = await app.request('/');
    expect(res.status).toBe(401);
  });

  it('401s GET /health without a token — the deployer registers this before server.middleware', async () => {
    const app = await buildGatedServer();
    const res = await app.request('/health');
    expect(res.status).toBe(401);
  });

  it('401s a plain GET (no upgrade headers) to /browser/:agentId/stream without a token — the deployer registers the WS-upgrade route before server.middleware', async () => {
    const app = await buildGatedServer();
    const res = await app.request('/browser/some-agent/stream');
    expect(res.status).toBe(401);
  });

  it('200s GET /health with the x-pdlc-boot-token header — the CLI poll must keep working', async () => {
    const app = await buildGatedServer();
    const res = await app.request('/health', { headers: { 'x-pdlc-boot-token': TOKEN } });
    expect(res.status).toBe(200);
  });
});
