import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => true),
}));
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
  stat: vi.fn(),
}));

// Import after mocks are set up.
const { createSpaStaticMiddleware } = await import('./spa-static.js');
const { readFile, stat } = await import('node:fs/promises');

/** Minimal Hono-like context stub for middleware tests. */
function mockContext(method: string, path: string, accept = '*/*'): any {
  const headers: Record<string, string> = { Accept: accept };
  const resHeaders: Record<string, string> = {};
  let bodyData: Uint8Array | null = null;
  return {
    req: { method, path, header: (name: string) => headers[name] ?? null },
    header(name: string, value: string) {
      resHeaders[name] = value;
    },
    body(data: Uint8Array) {
      bodyData = data;
      return new Response(data, { headers: resHeaders });
    },
    _resHeaders: resHeaders,
    _body: () => bodyData,
  };
}

describe('createSpaStaticMiddleware – path traversal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks traversal attempts that would escape uiDist', async () => {
    // Even though normalize() collapses ".." at root, the startsWith guard
    // must be correct as defense-in-depth. A request for "../ui.key" should
    // never serve a sibling file outside the uiDist directory.
    vi.mocked(readFile).mockResolvedValue(Buffer.from('secret'));
    vi.mocked(stat).mockResolvedValue({ isFile: () => true } as any);

    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('GET', '/..%2fui.key');
    let calledNext = false;
    await middleware(c, async () => {
      calledNext = true;
    });

    // readFile must not be called with a path outside uiDist.
    const readPath = vi.mocked(readFile).mock.calls[0]?.[0] as string | undefined;
    expect(readPath?.startsWith('/app/ui.key')).not.toBe(true);
  });

  it('serves a legitimate file inside uiDist', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from('js'));
    vi.mocked(stat).mockResolvedValue({ isFile: () => true } as any);

    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('GET', '/assets/app.js');
    await middleware(c, async () => {});

    expect(readFile).toHaveBeenCalledWith('/app/ui/assets/app.js');
    expect(c._resHeaders['Content-Type']).toBe('text/javascript; charset=utf-8');
  });

  it('sets immutable cache for hashed assets', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from('js'));
    vi.mocked(stat).mockResolvedValue({ isFile: () => true } as any);

    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('GET', '/assets/app-abc123.js');
    await middleware(c, async () => {});

    expect(c._resHeaders['Cache-Control']).toBe('public, max-age=31536000, immutable');
  });

  it('sets no-cache for index.html', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from('<html>'));
    vi.mocked(stat).mockResolvedValue({ isFile: () => false } as any);

    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('GET', '/chat', 'text/html');
    await middleware(c, async () => {});

    expect(readFile).toHaveBeenCalledWith('/app/ui/index.html');
    expect(c._resHeaders['Cache-Control']).toBe('no-cache');
  });

  it('passes through server-owned prefixes', async () => {
    const middleware = createSpaStaticMiddleware('/app/ui');
    for (const prefix of ['/api/foo', '/web/bar', '/auth/callback']) {
      const c = mockContext('GET', prefix);
      let calledNext = false;
      await middleware(c, async () => {
        calledNext = true;
      });
      expect(calledNext).toBe(true);
    }
  });

  it('passes through non-GET methods', async () => {
    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('POST', '/assets/app.js');
    let calledNext = false;
    await middleware(c, async () => {
      calledNext = true;
    });
    expect(calledNext).toBe(true);
    expect(readFile).not.toHaveBeenCalled();
  });
});

describe('createSpaStaticMiddleware – runtime config injection', () => {
  const THEME_SCRIPT_MARKER = 'Apply the persisted/system theme class before paint';
  const html = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <script>\n      // ${THEME_SCRIPT_MARKER}\n      (function () {})();\n    </script>\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>\n`;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('leaves index.html byte-identical when no runtimeConfig option is passed', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from(html));
    vi.mocked(stat).mockResolvedValue({ isFile: () => false } as any);

    const middleware = createSpaStaticMiddleware('/app/ui');
    const c = mockContext('GET', '/', 'text/html');
    await middleware(c, async () => {});

    const body = c._body();
    expect(body).not.toBeNull();
    expect(new TextDecoder().decode(body as Uint8Array)).toBe(html);
  });

  it('injects config before the theme script on the SPA fallback ("/")', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from(html));
    vi.mocked(stat).mockResolvedValue({ isFile: () => false } as any);

    const middleware = createSpaStaticMiddleware('/app/ui', { runtimeConfig: { authEnabled: true } });
    const c = mockContext('GET', '/', 'text/html');
    await middleware(c, async () => {});

    const body = new TextDecoder().decode(c._body() as Uint8Array);
    const configIdx = body.indexOf('__MASTRACODE_CONFIG__');
    const themeIdx = body.indexOf(THEME_SCRIPT_MARKER);
    expect(configIdx).toBeGreaterThan(-1);
    expect(themeIdx).toBeGreaterThan(-1);
    expect(configIdx).toBeLessThan(themeIdx);
    expect(body.indexOf('<head>') + '<head>'.length).toBeLessThanOrEqual(configIdx);
    expect(body).toContain('"authEnabled":true');
  });

  it('injects config on a direct "/index.html" file hit too', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from(html));
    vi.mocked(stat).mockResolvedValue({ isFile: () => true } as any);

    const middleware = createSpaStaticMiddleware('/app/ui', { runtimeConfig: { authEnabled: false } });
    const c = mockContext('GET', '/index.html', 'text/html');
    await middleware(c, async () => {});

    const body = new TextDecoder().decode(c._body() as Uint8Array);
    expect(body.indexOf('__MASTRACODE_CONFIG__')).toBeLessThan(body.indexOf(THEME_SCRIPT_MARKER));
  });

  it('does not touch non-html assets even when runtimeConfig is set', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from('js'));
    vi.mocked(stat).mockResolvedValue({ isFile: () => true } as any);

    const middleware = createSpaStaticMiddleware('/app/ui', { runtimeConfig: { authEnabled: true } });
    const c = mockContext('GET', '/assets/app.js');
    await middleware(c, async () => {});

    const body = new TextDecoder().decode(c._body() as Uint8Array);
    expect(body).toBe('js');
  });

  it('escapes "<" in injected values to block </script> breakout', async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from(html));
    vi.mocked(stat).mockResolvedValue({ isFile: () => false } as any);

    const middleware = createSpaStaticMiddleware('/app/ui', {
      runtimeConfig: { pdlc: { repoRoot: '</script><script>alert(1)</script>' } },
    });
    const c = mockContext('GET', '/', 'text/html');
    await middleware(c, async () => {});

    const body = new TextDecoder().decode(c._body() as Uint8Array);
    expect(body).not.toContain('</script><script>alert(1)</script>');
    expect(body).toContain('\\u003c/script>');
  });
});
