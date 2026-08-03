import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthStorage } from '@mastra/code-sdk/auth/storage';

import { mountApiRoutes } from './test-utils.js';

const loginAnthropicMock = vi.hoisted(() => vi.fn());
vi.mock('@mastra/code-sdk/auth/providers/anthropic', () => ({
  loginAnthropic: loginAnthropicMock,
}));

// Imported AFTER the mock is registered.
const { buildOnboardingRoutes, __resetOnboardingState } = await import('./onboarding-routes.js');

function makeAuthStorage(): AuthStorage & { sets: Array<[string, unknown]> } {
  const sets: Array<[string, unknown]> = [];
  return {
    sets,
    set: (provider: string, credential: unknown) => {
      sets.push([provider, credential]);
    },
  } as unknown as AuthStorage & { sets: Array<[string, unknown]> };
}

function buildApp(authStorage: AuthStorage, exec?: Parameters<typeof buildOnboardingRoutes>[1]) {
  const app = new Hono();
  mountApiRoutes(app as any, buildOnboardingRoutes({ authStorage }, exec));
  return app;
}

let workDir: string;
let configPath: string;
const prevConfigPath = process.env.PDLC_STUDIO_CONFIG;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'onboarding-routes-'));
  configPath = join(workDir, 'studio.json');
  process.env.PDLC_STUDIO_CONFIG = configPath;
  loginAnthropicMock.mockReset();
  __resetOnboardingState();
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
  if (prevConfigPath === undefined) delete process.env.PDLC_STUDIO_CONFIG;
  else process.env.PDLC_STUDIO_CONFIG = prevConfigPath;
  __resetOnboardingState();
});

describe('POST /web/pdlc/onboarding/anthropic/start + complete', () => {
  it('happy path: start returns authUrl, complete resolves and stores oauth credentials', async () => {
    let capturedOnPromptCode: (() => Promise<string>) | undefined;
    loginAnthropicMock.mockImplementation(async (onAuthUrl: (url: string) => void, onPromptCode: () => Promise<string>) => {
      onAuthUrl('https://claude.ai/oauth/authorize?foo=bar');
      capturedOnPromptCode = onPromptCode;
      const code = await onPromptCode();
      expect(code).toBe('the-code#the-state');
      return { refresh: 'r1', access: 'a1', expires: 12345 };
    });

    const authStorage = makeAuthStorage();
    const app = buildApp(authStorage);

    const startRes = await app.request('/web/pdlc/onboarding/anthropic/start', { method: 'POST' });
    expect(startRes.status).toBe(200);
    const startBody = await startRes.json();
    expect(startBody.authUrl).toBe('https://claude.ai/oauth/authorize?foo=bar');
    expect(capturedOnPromptCode).toBeDefined();

    const completeRes = await app.request('/web/pdlc/onboarding/anthropic/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'the-code#the-state' }),
    });
    expect(completeRes.status).toBe(200);
    const completeBody = await completeRes.json();
    expect(completeBody.ok).toBe(true);

    expect(authStorage.sets).toEqual([['anthropic', { type: 'oauth', refresh: 'r1', access: 'a1', expires: 12345 }]]);
  });

  it('complete without a prior start returns 409', async () => {
    const app = buildApp(makeAuthStorage());
    const res = await app.request('/web/pdlc/onboarding/anthropic/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'x#y' }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/no pending anthropic login/i);
  });

  it('a token-exchange failure surfaces as a JSON error, not a crash', async () => {
    loginAnthropicMock.mockImplementation(async (onAuthUrl: (url: string) => void, onPromptCode: () => Promise<string>) => {
      onAuthUrl('https://claude.ai/oauth/authorize');
      await onPromptCode();
      throw new Error('Token exchange failed: bad code');
    });

    const authStorage = makeAuthStorage();
    const app = buildApp(authStorage);
    await app.request('/web/pdlc/onboarding/anthropic/start', { method: 'POST' });

    const res = await app.request('/web/pdlc/onboarding/anthropic/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'bad#code' }),
    });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toMatch(/token exchange failed/i);
    expect(authStorage.sets).toEqual([]);
  });

  it('a new start supersedes a pending flow instead of leaking its resolver', async () => {
    let firstRejected = false;
    loginAnthropicMock.mockImplementationOnce(async (onAuthUrl: (url: string) => void, onPromptCode: () => Promise<string>) => {
      onAuthUrl('https://claude.ai/oauth/authorize?flow=1');
      try {
        await onPromptCode();
      } catch (err) {
        firstRejected = true;
        throw err;
      }
      return { refresh: 'r1', access: 'a1', expires: 1 };
    });
    loginAnthropicMock.mockImplementationOnce(async (onAuthUrl: (url: string) => void, onPromptCode: () => Promise<string>) => {
      onAuthUrl('https://claude.ai/oauth/authorize?flow=2');
      await onPromptCode();
      return { refresh: 'r2', access: 'a2', expires: 2 };
    });

    const authStorage = makeAuthStorage();
    const app = buildApp(authStorage);

    const first = await (await app.request('/web/pdlc/onboarding/anthropic/start', { method: 'POST' })).json();
    expect(first.authUrl).toContain('flow=1');

    const second = await (await app.request('/web/pdlc/onboarding/anthropic/start', { method: 'POST' })).json();
    expect(second.authUrl).toContain('flow=2');

    const completeRes = await app.request('/web/pdlc/onboarding/anthropic/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'code2#state2' }),
    });
    expect(completeRes.status).toBe(200);
    expect(authStorage.sets).toEqual([['anthropic', { type: 'oauth', refresh: 'r2', access: 'a2', expires: 2 }]]);
    await Promise.resolve();
    expect(firstRejected).toBe(true);
  });
});

describe('GitHub screen routes', () => {
  it('start reports authenticated:true when gh auth status already succeeds', async () => {
    const exec = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === 'gh' && args[0] === '--version') return { stdout: 'gh version 2.0.0', stderr: '' };
      if (cmd === 'gh' && args.join(' ') === 'auth status') return { stdout: 'Logged in', stderr: '' };
      throw new Error('unexpected exec call');
    });
    const app = buildApp(makeAuthStorage(), exec);
    const res = await app.request('/web/pdlc/onboarding/github/start', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: true, authenticated: true });
  });

  it('start reports the Run: gh auth login remedy when gh is installed but not authenticated', async () => {
    const exec = vi.fn(async (cmd: string, args: string[]) => {
      if (args[0] === '--version') return { stdout: 'gh version 2.0.0', stderr: '' };
      throw new Error('not logged in');
    });
    const app = buildApp(makeAuthStorage(), exec);
    const res = await app.request('/web/pdlc/onboarding/github/start', { method: 'POST' });
    const body = await res.json();
    expect(body).toEqual({ available: true, authenticated: false, hint: 'Run: gh auth login' });
  });

  it('start reports gh missing entirely (skip-with-hint) when the binary is absent', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    });
    const app = buildApp(makeAuthStorage(), exec);
    const res = await app.request('/web/pdlc/onboarding/github/start', { method: 'POST' });
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.authenticated).toBe(false);
  });

  it('status re-probes gh auth status', async () => {
    const exec = vi.fn(async () => ({ stdout: 'Logged in', stderr: '' }));
    const app = buildApp(makeAuthStorage(), exec);
    const res = await app.request('/web/pdlc/onboarding/github/status');
    expect(await res.json()).toEqual({ authenticated: true });
  });
});

describe('POST /web/pdlc/onboarding/complete', () => {
  it('writes studio.json.onboarded = true', async () => {
    const app = buildApp(makeAuthStorage());
    const res = await app.request('/web/pdlc/onboarding/complete', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const onDisk = JSON.parse(readFileSync(configPath, 'utf8'));
    expect(onDisk.onboarded).toBe(true);
  });
});

describe('GET /web/pdlc/onboarding/status', () => {
  it('reports onboarded:false before complete has run (no studio.json yet)', async () => {
    const app = buildApp(makeAuthStorage());
    const res = await app.request('/web/pdlc/onboarding/status');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ onboarded: false });
  });

  it('reports the live value written by complete — the same file, not a boot-time snapshot', async () => {
    const app = buildApp(makeAuthStorage());
    await app.request('/web/pdlc/onboarding/complete', { method: 'POST' });

    const res = await app.request('/web/pdlc/onboarding/status');
    expect(await res.json()).toEqual({ onboarded: true });
  });
});
