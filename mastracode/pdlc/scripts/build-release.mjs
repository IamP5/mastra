#!/usr/bin/env node
/**
 * Produces the GitHub Release tarball for pdlc-studio (ticket 18 §A) — the
 * chosen publish channel, NOT npm. `mastracode/pdlc/package.json` is
 * `private: true` with `workspace:^` deps on `@mastra/code-sdk`/`mastracode`;
 * `tsup` does not bundle deps (see tsup.config.ts's `external`, ticket 17's
 * KNOWN GAP), so a bare `npm pack` of this package is uninstallable outside
 * the monorepo. This script builds a release directory that IS installable
 * anywhere:
 *
 *   1. Build `dist/` (tsup) and the prebuilt `server/` (delegates to
 *      `build-server.mjs`, run IN PLACE — never copied elsewhere first, see
 *      that script's own docs on why).
 *   2. Stage the package dir contents `install.sh` needs: `dist/`, `harness/`,
 *      `repo-template/`, `migrations/`, `demo-stream/`, `server/`.
 *   3. Vendor the unpublished workspace closure: starting from this
 *      package's own `dependencies`, walk `workspace:*`/`catalog:` specs
 *      recursively (mirrors `build-server.mjs`'s
 *      `resolveTransitiveWorkspaceOverrides`, reimplemented here rather than
 *      importing that file's internals — it has no exports). Each resolved
 *      package is `pnpm pack`ed FROM WITHIN THE AMBIENT MONOREPO WORKSPACE
 *      (cwd = the package's own dir under this checkout) — pnpm only
 *      rewrites `workspace:`/`catalog:` specifiers to real ones at pack time
 *      when packing from inside a workspace (the documented fix in
 *      build-server.mjs's KNOWN GAP docstring; packing an isolated/copied dir
 *      reproduces that exact failure). Tarballs land in `vendor/*.tgz`.
 *   4. Rewrite `package.json`: every vendored dep gets an npm `overrides`
 *      entry pointing at its `file:./vendor/<name>.tgz` — `overrides` apply
 *      transitively, closing the closure so nothing needs the private
 *      registry the monorepo lives in. Public deps (`zod`, etc.) are left
 *      alone; `npm install --omit=dev` in `install.sh` fetches those +
 *      platform-native optionals (libsql) from the public registry.
 *   5. Pack the staged dir into `release/pdlc-studio-<version>.tar.gz`.
 *
 * `--skip-build` reuses an existing `dist/`/`server/` (dev convenience,
 * mirrors `build-server.mjs`'s own flag).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pdlcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(pdlcRoot, '../..');
const releaseDir = path.join(pdlcRoot, 'release');
const stageDir = path.join(releaseDir, 'stage');
const vendorDir = path.join(stageDir, 'vendor');

const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');

function log(msg) {
  console.log(`[build-release] ${msg}`);
}

function run(command, cmdArgs, opts = {}) {
  log(`$ ${command} ${cmdArgs.join(' ')}`);
  const result = spawnSync(command, cmdArgs, { stdio: 'inherit', ...opts });
  if (result.status !== 0) {
    throw new Error(`${command} ${cmdArgs.join(' ')} exited with code ${result.status}`);
  }
}

function runCapture(command, cmdArgs, opts = {}) {
  const result = spawnSync(command, cmdArgs, { encoding: 'utf8', ...opts });
  if (result.status !== 0) {
    throw new Error(`${command} ${cmdArgs.join(' ')} exited with code ${result.status}:\n${result.stderr}`);
  }
  return result.stdout;
}

function buildDistAndServer() {
  if (skipBuild) {
    log('--skip-build set — reusing existing dist/ and server/');
    if (!existsSync(path.join(pdlcRoot, 'dist', 'cli.js'))) {
      throw new Error('--skip-build set but dist/cli.js does not exist — run without --skip-build first');
    }
    if (!existsSync(path.join(pdlcRoot, 'server', 'index.mjs'))) {
      throw new Error('--skip-build set but server/index.mjs does not exist — run without --skip-build first');
    }
    return;
  }
  run('pnpm', ['run', 'build'], { cwd: pdlcRoot });
  // Non-self-contained, run IN PLACE — build-server.mjs's own docs explain
  // why the prebuilt server must never be copied before this point.
  run('node', ['scripts/build-server.mjs'], { cwd: pdlcRoot });
}

// ---------------------------------------------------------------------------
// Workspace closure (mirrors build-server.mjs's resolveTransitiveWorkspaceOverrides)
// ---------------------------------------------------------------------------

function readRootWorkspacePatterns() {
  const yaml = readFileSync(path.join(monorepoRoot, 'pnpm-workspace.yaml'), 'utf8');
  const lines = yaml.split('\n');
  const patterns = [];
  let inPackages = false;
  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = line.match(/^\s*-\s*(.+?)\s*$/);
    if (item) {
      patterns.push(item[1].replace(/^['"]|['"]$/g, ''));
      continue;
    }
    if (line.trim() !== '') break;
  }
  return patterns;
}

function buildWorkspacePackageIndex() {
  const index = new Map();
  const addIfPackage = dir => {
    const pkgJsonPath = path.join(dir, 'package.json');
    if (!existsSync(pkgJsonPath)) return;
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      if (pkg.name) index.set(pkg.name, dir);
    } catch {
      // Malformed/unreadable package.json — not a resolvable workspace member.
    }
  };
  for (const pattern of readRootWorkspacePatterns()) {
    if (pattern.endsWith('/*')) {
      const base = path.join(monorepoRoot, pattern.slice(0, -2));
      if (!existsSync(base)) continue;
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (entry.isDirectory()) addIfPackage(path.join(base, entry.name));
      }
    } else {
      addIfPackage(path.join(monorepoRoot, pattern));
    }
  }
  return index;
}

/** Starting from pdlc's own package.json deps, walks workspace:* specs to the full transitive closure. Returns `{ name: absoluteDir }`. */
function resolveWorkspaceClosure() {
  const index = buildWorkspacePackageIndex();
  const rootPkg = JSON.parse(readFileSync(path.join(pdlcRoot, 'package.json'), 'utf8'));
  const resolved = {};
  const seen = new Set();
  const queue = [];
  for (const [depName, spec] of Object.entries(rootPkg.dependencies ?? {})) {
    if (!String(spec).startsWith('workspace:')) continue;
    const dir = index.get(depName);
    if (!dir) {
      log(`WARNING: pdlc-studio depends on ${depName}@${spec} but it wasn't found in the workspace index`);
      continue;
    }
    queue.push([depName, dir]);
  }
  while (queue.length) {
    const [name, dir] = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    resolved[name] = dir;

    const pkgJsonPath = path.join(dir, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) };
    for (const [depName, spec] of Object.entries(deps)) {
      if (!String(spec).startsWith('workspace:') || seen.has(depName)) continue;
      const depDir = index.get(depName);
      if (!depDir) {
        log(`WARNING: ${name} depends on ${depName}@${spec} but it wasn't found in the workspace index`);
        continue;
      }
      queue.push([depName, depDir]);
    }
  }
  return resolved;
}

/** Filesystem-safe vendor tarball name for a (possibly scoped) package name. */
function vendorFileName(name) {
  return `${name.replace(/^@/, '').replace(/\//g, '-')}.tgz`;
}

/**
 * `pnpm pack` each resolved workspace package FROM WITHIN THE MONOREPO
 * (cwd = the package's own dir under this checkout — never a copy), landing
 * the tarball in `vendor/` under its predictable `vendorFileName`.
 */
function vendorWorkspaceClosure(closure) {
  mkdirSync(vendorDir, { recursive: true });
  for (const [name, dir] of Object.entries(closure)) {
    log(`pnpm pack ${name} (from ${dir})`);
    const stdout = runCapture('pnpm', ['pack', '--pack-destination', vendorDir], { cwd: dir });
    const producedPath = stdout.trim().split('\n').pop().trim();
    const producedName = path.basename(producedPath);
    const targetName = vendorFileName(name);
    if (producedName !== targetName) {
      renameSync(path.join(vendorDir, producedName), path.join(vendorDir, targetName));
    }
  }
}

/** Asserts no `.tgz` in `vendor/` still references `workspace:`/`catalog:` in its packed package.json (build-release's own conformance gate — ticket 18 §D case 6). */
function assertVendorClosureIsClean() {
  for (const file of readdirSync(vendorDir)) {
    if (!file.endsWith('.tgz')) continue;
    const listing = runCapture('tar', ['-tzf', path.join(vendorDir, file)]);
    const pkgJsonEntry = listing.split('\n').find(l => l.endsWith('package.json'));
    if (!pkgJsonEntry) continue;
    const contents = runCapture('tar', ['-xzOf', path.join(vendorDir, file), pkgJsonEntry.trim()]);
    if (/workspace:|catalog:/.test(contents)) {
      throw new Error(`vendored tarball ${file} still has an unrewritten workspace:/catalog: specifier — pnpm pack must run from inside the ambient workspace`);
    }
  }
  log(`vendor closure clean: ${readdirSync(vendorDir).filter(f => f.endsWith('.tgz')).length} tarball(s), no workspace:/catalog: specifiers`);
}

// ---------------------------------------------------------------------------
// staging
// ---------------------------------------------------------------------------

function stagePackageContents() {
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  for (const dir of ['dist', 'harness', 'repo-template', 'migrations', 'demo-stream', 'server']) {
    const src = path.join(pdlcRoot, dir);
    if (!existsSync(src)) throw new Error(`staging: missing "${dir}" — build it first`);
    cpSync(src, path.join(stageDir, dir), { recursive: true });
  }
}

function writeReleasePackageJson(closure) {
  const pkg = JSON.parse(readFileSync(path.join(pdlcRoot, 'package.json'), 'utf8'));
  const dependencies = { ...pkg.dependencies };
  const overrides = {};
  for (const name of Object.keys(closure)) {
    // Rewrite the declared range from `workspace:^` (which npm's parser
    // rejects outright) to a syntactically valid placeholder — the
    // top-level `overrides` entry below wins regardless of the declared
    // range, per npm's override semantics.
    if (dependencies[name]) dependencies[name] = pkg.version;
    overrides[name] = `file:./vendor/${vendorFileName(name)}`;
  }

  const releasePkg = {
    name: pkg.name,
    version: pkg.version,
    private: true,
    type: pkg.type,
    bin: pkg.bin,
    engines: pkg.engines,
    dependencies,
    overrides,
  };
  writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(releasePkg, null, 2)}\n`);
  log(`wrote release package.json with ${Object.keys(overrides).length} vendored override(s)`);
}

function packRelease(version) {
  mkdirSync(releaseDir, { recursive: true });
  const tarballName = `pdlc-studio-${version}.tar.gz`;
  const tarballPath = path.join(releaseDir, tarballName);
  rmSync(tarballPath, { force: true });
  // `-C stage .` so the tarball's top level is the package contents
  // themselves (install.sh unpacks straight into `~/.pdlc-studio/app/`),
  // not a `stage/` wrapper directory.
  run('tar', ['-czf', tarballPath, '-C', stageDir, '.']);
  log(`packed ${tarballPath}`);
  return tarballPath;
}

function main() {
  buildDistAndServer();

  const pkg = JSON.parse(readFileSync(path.join(pdlcRoot, 'package.json'), 'utf8'));

  stagePackageContents();
  const closure = resolveWorkspaceClosure();
  vendorWorkspaceClosure(closure);
  assertVendorClosureIsClean();
  writeReleasePackageJson(closure);
  const tarballPath = packRelease(pkg.version);

  log(`done — release ready at ${tarballPath}`);
}

main();
