import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildKbRoutes } from './kb-routes';
import { mountApiRoutes } from './test-utils';

let root: string;
let outsideDir: string;

function buildApp(kbRoot: string) {
  const app = new Hono();
  mountApiRoutes(app as any, buildKbRoutes({ root: kbRoot }));
  return app;
}

beforeEach(async () => {
  // realpath: macOS's tmpdir() is under a symlink (`/var` -> `/private/var`),
  // and the confinement checks compare *real* paths — resolve once up front
  // so `root` matches what `realPathWithinRoot` returns for paths under it.
  root = await realpath(await mkdtemp(join(tmpdir(), 'kb-routes-')));
  outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'kb-routes-outside-')));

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
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outsideDir, { recursive: true, force: true });
});

describe('GET /web/kb/tree', () => {
  it('filters to markdown files, prunes md-less dirs, and hides dot-entries', async () => {
    const app = buildApp(root);
    const res = await app.request('/web/kb/tree');
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.root).toBe(root);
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
