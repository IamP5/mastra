import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBootTokenGate } from './boot-token.js';

const TOKEN = 'a'.repeat(64);

function buildApp(token: string) {
  const app = new Hono();
  app.use('*', createBootTokenGate(token));
  app.get('/', c => c.text('ok'));
  app.get('/chat', c => c.text('chat'));
  app.post('/web/thing', c => c.text('posted'));
  return app;
}

describe('createBootTokenGate', () => {
  let app: Hono;

  beforeEach(() => {
    app = buildApp(TOKEN);
  });

  it('rejects a GET with no token/cookie/header with 401 JSON', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const body = await res.json();
    expect(body).toEqual({ error: 'unauthorized' });
  });

  it('rejects a request with a wrong ?pdlc_token= query value', async () => {
    const res = await app.request('/?pdlc_token=wrong');
    expect(res.status).toBe(401);
  });

  it('accepts the correct ?pdlc_token= on GET, sets cookie, and 302s with the param stripped', async () => {
    const res = await app.request(`/chat?foo=bar&pdlc_token=${TOKEN}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const location = res.headers.get('location');
    expect(location).toBe('/chat?foo=bar');
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    expect(setCookie).toMatch(/^pdlc_boot=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//i);
  });

  it('accepts the correct ?pdlc_token= on HEAD too', async () => {
    const res = await app.request(`/?pdlc_token=${TOKEN}`, { method: 'HEAD', redirect: 'manual' });
    expect(res.status).toBe(302);
  });

  it('does not gate the query-param bypass on POST — token query param is ignored for non-GET/HEAD', async () => {
    const res = await app.request(`/web/thing?pdlc_token=${TOKEN}`, { method: 'POST' });
    // POST has no query-param exchange path; without cookie/header it's unauthorized.
    expect(res.status).toBe(401);
  });

  it('accepts a request carrying the matching pdlc_boot cookie', async () => {
    const res = await app.request('/', { headers: { Cookie: `pdlc_boot=${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('rejects a request carrying a wrong pdlc_boot cookie', async () => {
    const res = await app.request('/', { headers: { Cookie: 'pdlc_boot=wrong' } });
    expect(res.status).toBe(401);
  });

  it('accepts a request carrying the matching x-pdlc-boot-token header', async () => {
    const res = await app.request('/', { headers: { 'x-pdlc-boot-token': TOKEN } });
    expect(res.status).toBe(200);
  });

  it('rejects a request carrying a wrong x-pdlc-boot-token header', async () => {
    const res = await app.request('/', { headers: { 'x-pdlc-boot-token': 'wrong' } });
    expect(res.status).toBe(401);
  });

  it('has no exempt paths — even /auth/* and /assets/* are gated', async () => {
    const authApp = new Hono();
    authApp.use('*', createBootTokenGate(TOKEN));
    authApp.get('/auth/login', c => c.text('login'));
    authApp.get('/assets/app.js', c => c.text('js'));
    for (const path of ['/auth/login', '/assets/app.js']) {
      const res = await authApp.request(path);
      expect(res.status).toBe(401);
    }
  });

  it('gates POST requests requiring cookie/header (no bypass)', async () => {
    const res = await app.request('/web/thing', {
      method: 'POST',
      headers: { 'x-pdlc-boot-token': TOKEN },
    });
    expect(res.status).toBe(200);
  });

  it('handles a token value with a different length safely (no throw)', async () => {
    const res = await app.request('/', { headers: { 'x-pdlc-boot-token': 'short' } });
    expect(res.status).toBe(401);
  });
});
