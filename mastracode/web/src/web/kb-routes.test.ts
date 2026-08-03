import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildKbRoutes } from './kb-routes';
import { mountApiRoutes } from './test-utils';

let root: string;
let outsideDir: string;
let productMount: string;

function buildApp(kbRoot: string, extra?: { mounts?: { path: string; kind: 'stream' | 'product' }[] }) {
  const app = new Hono();
  mountApiRoutes(
    app as any,
    buildKbRoutes({ repoRoot: kbRoot, mounts: extra?.mounts ?? [], defaultMount: kbRoot }),
  );
  return app;
}

beforeEach(async () => {
  // Deliberately NOT realpath'd: macOS's tmpdir() is under a symlink
  // (`/var` -> `/private/var`), and `buildKbRoutes` is responsible for
  // realpath'ing the configured root itself before any confinement check
  // runs. Keeping the raw mkdtemp path here exercises that regression —
  // pre-normalizing it in the fixture would mask a root that isn't realpath'd
  // internally.
  root = await mkdtemp(join(tmpdir(), 'kb-routes-'));
  outsideDir = await mkdtemp(join(tmpdir(), 'kb-routes-outside-'));

  // Fixture layout:
  //   root/
  //     index.md
  //     notes.txt              (non-md, excluded)
  //     .hidden/child.md       (dotdir, hidden even though it has md)
  //     discovery/
  //       a.md
  //       assets/only.png      (no md descendants -> pruned)
  //     empty-dir/              (no md descendants -> pruned)
  //     escape -> ../outside symlink escaping the root
  await writeFile(join(root, 'index.md'), '# Index');
  await writeFile(join(root, 'notes.txt'), 'not markdown');
  await mkdir(join(root, '.hidden'));
  await writeFile(join(root, '.hidden', 'child.md'), '# Hidden');
  await mkdir(join(root, 'discovery'));
  await writeFile(join(root, 'discovery', 'a.md'), '# Discovery A');
  await mkdir(join(root, 'discovery', 'assets'));
  await writeFile(join(root, 'discovery', 'assets', 'only.png'), 'binary');
  await mkdir(join(root, 'empty-dir'));
  await writeFile(join(outsideDir, 'secret.md'), '# Secret');
  await symlink(outsideDir, join(root, 'escape'));

  // A second mount (e.g. a product bundle) with its own, distinct doc tree —
  // exercises `mount` query-param scoping without reusing `root`'s fixtures.
  productMount = await mkdtemp(join(tmpdir(), 'kb-routes-product-'));
  await writeFile(join(productMount, 'product.md'), '# Product');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outsideDir, { recursive: true, force: true });
  await rm(productMount, { recursive: true, force: true });
});

describe('GET /web/kb/tree', () => {
  it('filters to markdown files, prunes md-less dirs, and hides dot-entries', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/tree');
    expect(res.status).toBe(200);
    const body = await res.json();

    // The route realpaths the configured root before use (regression guard:
    // `root` here is deliberately the raw, potentially-symlinked mkdtemp
    // path — see the beforeEach comment), so compare against the real path.
    expect(body.root).toBe(await realpath(root));
    const names = body.entries.map((e: any) => e.name);
    expect(names).not.toContain('notes.txt');
    expect(names).not.toContain('.hidden');
    expect(names).not.toContain('empty-dir');
    // The symlink escapes the root; its (pruned or not) presence must not
    // leak anything from outside the root regardless of what the OS reports.
    if (names.includes('escape')) {
      const escapeEntry = body.entries.find((e: any) => e.name === 'escape');
      expect(escapeEntry.children ?? []).toEqual([]);
    }

    // dirs-first, then localeCompare
    expect(names[0]).toBe('discovery');

    const discovery = body.entries.find((e: any) => e.name === 'discovery');
    expect(discovery.type).toBe('dir');
    expect(discovery.path).toBe('discovery');
    expect(discovery.children.map((c: any) => c.name)).toEqual(['a.md']);
    expect(discovery.children[0].path).toBe('discovery/a.md');
    expect(discovery.children[0].type).toBe('file');

    const index = body.entries.find((e: any) => e.name === 'index.md');
    expect(index.type).toBe('file');
    expect(index.path).toBe('index.md');
  });
});

describe('GET /web/kb/file', () => {
  it('returns content and mtime for a mount-relative path', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/file?path=discovery/a.md');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.path).toBe('discovery/a.md');
    expect(body.content).toBe('# Discovery A');
    expect(typeof body.mtime).toBe('string');
    expect(new Date(body.mtime).toString()).not.toBe('Invalid Date');
  });

  it('400s when path is missing', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/file');
    expect(res.status).toBe(400);
  });

  it('403s on a `..` traversal attempt', async () => {
    const app = buildApp(root);
    const res = await app.request(`/web/kb/file?path=${encodeURIComponent('../outside/secret.md')}`);
    expect(res.status).toBe(403);
  });

  it('403s on an absolute path', async () => {
    const app = buildApp(root);
    const res = await app.request(`/web/kb/file?path=${encodeURIComponent(join(root, 'index.md'))}`);
    expect(res.status).toBe(403);
  });

  it('403s when a symlink escapes the root', async () => {
    const app = buildApp(root);
    const res = await app.request(`/web/kb/file?path=${encodeURIComponent('escape/secret.md')}`);
    expect(res.status).toBe(403);
  });

  it('404s on a missing file', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/file?path=does-not-exist.md');
    expect(res.status).toBe(404);
  });

  // Findings 1 & 4 (same defect): the file endpoint must refuse anything the
  // tree endpoint would never list — dot-segments and non-.md files — with
  // 404, not 403, so the response reveals nothing about hidden entries that
  // wouldn't already be revealed by /web/kb/tree.
  describe('visibility parity with /web/kb/tree', () => {
    it.each([
      ['a dotfile at the root', '.env'],
      ['a nested path under a dot-directory', '.pdlc/local/x.md'],
      ['a dotfile inside another dot-directory', '.git/config'],
      ['a non-markdown file', 'notes.txt'],
    ])('404s on %s (%s)', async (_label, path) => {
      const app = buildApp(root);
      const res = await app.request(`/web/kb/file?path=${encodeURIComponent(path)}`);
      expect(res.status).toBe(404);
    });

    it('still 200s on a listed markdown file', async () => {
      const app = buildApp(root);
      const res = await app.request('/web/kb/file?path=discovery/a.md');
      expect(res.status).toBe(200);
    });
  });
});

// Ticket 15 (product switcher): `mount` scopes tree/file to whichever mount
// the client is currently viewing, validated strictly against the allowlist
// (`repoRoot` + `mounts[].path`) before the filesystem is touched.
describe('mount selection', () => {
  it('scopes /web/kb/tree to a valid `mount` param', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request(`/web/kb/tree?mount=${encodeURIComponent(productMount)}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe(await realpath(productMount));
    expect(body.entries.map((e: any) => e.name)).toEqual(['product.md']);
  });

  it('scopes /web/kb/file to a valid `mount` param', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request(
      `/web/kb/file?mount=${encodeURIComponent(productMount)}&path=${encodeURIComponent('product.md')}`,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.content).toBe('# Product');
  });

  it('403s /web/kb/tree on a `mount` not in the allowlist', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request(`/web/kb/tree?mount=${encodeURIComponent(outsideDir)}`);
    expect(res.status).toBe(403);
  });

  it('403s /web/kb/file on a `mount` not in the allowlist', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request(
      `/web/kb/file?mount=${encodeURIComponent(outsideDir)}&path=${encodeURIComponent('secret.md')}`,
    );
    expect(res.status).toBe(403);
  });

  it('falls back to the boot default when `mount` is absent', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request('/web/kb/tree');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe(await realpath(root));
  });

  it('accepts `repoRoot` itself as an explicit `mount` value', async () => {
    const app = buildApp(root, { mounts: [{ path: productMount, kind: 'product' }] });
    const res = await app.request(`/web/kb/tree?mount=${encodeURIComponent(root)}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.root).toBe(await realpath(root));
  });
});

// Path separator sanity: `toPosixRelative` must not leak the platform's
// separator into API paths (mostly a documentation guard on POSIX CI, but
// keeps the invariant explicit).
describe('KB path shape', () => {
  it('never contains a backslash', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/tree');
    const body = await res.json();
    const walk = (entries: any[]): string[] =>
      entries.flatMap(e => [e.path, ...(e.children ? walk(e.children) : [])]);
    for (const p of walk(body.entries)) {
      expect(p.includes(sep === '\\' ? '\\' : '§never§')).toBe(false);
    }
  });
});

// Ticket 14: /web/kb/discoveries and /web/kb/sync shell the repo's own
// committed `.pdlc` scripts (never a bundled copy). These tests only cover
// the wiring — scope-arg mapping, mount validation, missing-script and
// crashed-script degradation — not the frontier/status logic itself, which
// is already covered by pdlc's own test suite.
async function writeStubScript(relPath: string, body: string): Promise<void> {
  const abs = join(root, relPath);
  await mkdir(join(abs, '..'), { recursive: true });
  await writeFile(abs, body);
}

const okfCheckStub = {
  ok: `
const argv = process.argv.slice(2);
const scopeIdx = argv.indexOf('--scope');
const scope = scopeIdx !== -1 ? argv[scopeIdx + 1] : null;
console.log(JSON.stringify([
  { path: 'discovery/discovery.md', status: 'active', phase: 'framing', frontier: [], frontier_exhausted: false, refresh: null, scopeSeen: scope },
]));
`,
  crash: `console.error('boom'); process.exit(1);`,
  garbage: `console.log('not json');`,
};

const pdlcSyncStub = {
  ok: `
const argv = process.argv.slice(2);
const scopeIdx = argv.indexOf('--scope');
const scope = scopeIdx !== -1 ? argv[scopeIdx + 1] : null;
console.log(JSON.stringify({ ok: true, dirty: false, check: 'green', findings: [], cached: null, unpushed: 0, scopeSeen: scope }));
`,
  crash: `console.error('boom'); process.exit(1);`,
  garbage: `console.log('not json');`,
};

describe('GET /web/kb/discoveries', () => {
  it('maps a non-repoRoot mount to a repoRoot-relative --scope', async () => {
    const productDir = join(root, 'products', 'checkout');
    await mkdir(productDir, { recursive: true });
    await writeStubScript('.pdlc/okf-check.mjs', okfCheckStub.ok);
    const app = buildApp(root, { mounts: [{ path: productDir, kind: 'product' }] });
    const res = await app.request(`/web/kb/discoveries?mount=${encodeURIComponent(productDir)}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body[0].scopeSeen).toBe('products/checkout');
  });

  it('omits --scope for repoRoot', async () => {
    await writeStubScript('.pdlc/okf-check.mjs', okfCheckStub.ok);
    const app = buildApp(root);
    const res = await app.request('/web/kb/discoveries');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body[0].scopeSeen).toBeNull();
  });

  it('403s on an unknown mount before touching the script', async () => {
    await writeStubScript('.pdlc/okf-check.mjs', okfCheckStub.ok);
    const app = buildApp(root);
    const res = await app.request(`/web/kb/discoveries?mount=${encodeURIComponent(outsideDir)}`);
    expect(res.status).toBe(403);
  });

  it('200s an empty array when the script is missing (repo not bootstrapped)', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/discoveries');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('fail-softs to 500 {error} on a nonzero exit', async () => {
    await writeStubScript('.pdlc/okf-check.mjs', okfCheckStub.crash);
    const app = buildApp(root);
    const res = await app.request('/web/kb/discoveries');
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error');
  });

  it('fail-softs to 500 {error} on garbage stdout', async () => {
    await writeStubScript('.pdlc/okf-check.mjs', okfCheckStub.garbage);
    const app = buildApp(root);
    const res = await app.request('/web/kb/discoveries');
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error');
  });
});

describe('GET /web/kb/sync', () => {
  it('maps a non-repoRoot mount to a repoRoot-relative --scope', async () => {
    const productDir = join(root, 'products', 'checkout');
    await mkdir(productDir, { recursive: true });
    await writeStubScript('.pdlc/pdlc-sync.mjs', pdlcSyncStub.ok);
    const app = buildApp(root, { mounts: [{ path: productDir, kind: 'product' }] });
    const res = await app.request(`/web/kb/sync?mount=${encodeURIComponent(productDir)}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scopeSeen).toBe('products/checkout');
  });

  it('omits --scope for repoRoot', async () => {
    await writeStubScript('.pdlc/pdlc-sync.mjs', pdlcSyncStub.ok);
    const app = buildApp(root);
    const res = await app.request('/web/kb/sync');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scopeSeen).toBeNull();
  });

  it('403s on an unknown mount before touching the script', async () => {
    await writeStubScript('.pdlc/pdlc-sync.mjs', pdlcSyncStub.ok);
    const app = buildApp(root);
    const res = await app.request(`/web/kb/sync?mount=${encodeURIComponent(outsideDir)}`);
    expect(res.status).toBe(403);
  });

  it('200s a null-ish payload when the script is missing (repo not bootstrapped)', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/sync');
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it('fail-softs to 500 {error} on a nonzero exit', async () => {
    await writeStubScript('.pdlc/pdlc-sync.mjs', pdlcSyncStub.crash);
    const app = buildApp(root);
    const res = await app.request('/web/kb/sync');
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error');
  });

  it('fail-softs to 500 {error} on garbage stdout', async () => {
    await writeStubScript('.pdlc/pdlc-sync.mjs', pdlcSyncStub.garbage);
    const app = buildApp(root);
    const res = await app.request('/web/kb/sync');
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error');
  });
});
