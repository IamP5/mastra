#!/usr/bin/env node
/**
 * Produces the CI-prebuilt server+SPA `mastracode/pdlc/server/` (ticket 17
 * §C) from a fold-capable `mastracode/web` build:
 *
 *   1. `pnpm web:build` in mastracode/web — pins monorepo deps to exact
 *      versions (via `monorepo-deps.mjs run`), builds the SPA, and runs
 *      `mastra build` to produce `.mastra/output` (server + SPA, PDLC_STUDIO
 *      folding is a RUNTIME env check — see resolvePdlcFold — so no special
 *      build-time env is needed here).
 *   2. Validate the output with web's own `scripts/validate-output.mjs`
 *      (entry present, deploy manifest has no link:/workspace:/latest specs,
 *      SPA present).
 *   3. Copy `.mastra/output` -> `mastracode/pdlc/server/` (rm first).
 *   4. Self-containment (`--self-contained`, opt-in — see the flag note
 *      below): write `server/.npmrc` (`node-linker=hoisted`) and add
 *      `pnpm.overrides` pointing every unpublished monorepo-internal dep at
 *      `file:<abs package dir>` — the FULL transitive closure of
 *      `workspace:*` deps reachable from `LINKED_PACKAGES` (the set
 *      `monorepo-deps.mjs` uses), not just that direct set: `server/` copies
 *      web's own `pnpm-workspace.yaml` (`packages: - '.'`), so it's its own
 *      isolated pnpm root and never sees the ambient monorepo workspace —
 *      any transitive workspace-internal dep without its own override (e.g.
 *      `@mastra/core` -> `@mastra/schema-compat`) fails to resolve. See
 *      `resolveTransitiveWorkspaceOverrides`. Then `pnpm install --prod`
 *      inside `server/` so nothing needs a registry hit for private packages.
 *   5. Smoke-boot the result: spawn `node server/index.mjs` against a fixture
 *      repo + a fixed boot token, assert `GET /` is 200 with the header and
 *      401 without, then kill it.
 *
 * `--self-contained` is opt-in rather than the default: per ticket 17's risk
 * notes, the plain copy+validate+smoke-boot-from-web/.mastra/output path (run
 * IN PLACE inside the monorepo, see `resolveServerDir` in `../src/serve.ts`)
 * must not be held hostage to the self-contained install fighting back on
 * some CI runner's pnpm version. CI passes `--self-contained` explicitly once
 * that path is verified working end to end (see the workflow this script is
 * wired into).
 *
 * KNOWN GAP (as of the ticket-17 review-fix pass): `--self-contained` still
 * fails past `resolveTransitiveWorkspaceOverrides` and the carried-over
 * `catalog:` block, on any transitive dep using pnpm's `catalog:` protocol
 * (e.g. `@mastra/memory` -> `zod: catalog:`) — pnpm treats a package reached
 * via a `file:` override as OUTSIDE the workspace for catalog-resolution
 * purposes regardless of whether the local `pnpm-workspace.yaml` defines a
 * matching `catalog:` block (that only helps `workspace:*`, not `catalog:`);
 * see the error text: "Only packages within the pnpm workspace may use
 * catalogs. Usages of the catalog protocol are replaced with real specifiers
 * on 'pnpm publish'". The correct fix is to `pnpm pack` each resolved
 * package from WITHIN the ambient monorepo workspace (where `catalog:`/
 * `workspace:*` already resolve during packing) and override with the
 * resulting tarball (`file:<tarball>.tgz`) instead of the raw source dir —
 * out of scope for this pass; the default (non-self-contained) path this
 * script produces without the flag is unaffected and is what
 * `.github/workflows/pdlc-prebuilt.yml` runs by default.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LINKED_PACKAGES } from '../../web/scripts/monorepo-deps.mjs';

const pdlcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.resolve(pdlcRoot, '../web');
const outputDir = path.join(webRoot, '.mastra', 'output');
const serverDir = path.join(pdlcRoot, 'server');

const args = process.argv.slice(2);
const selfContained = args.includes('--self-contained');
const skipBuild = args.includes('--skip-build'); // dev convenience: reuse an existing .mastra/output

function log(msg) {
  console.log(`[build-server] ${msg}`);
}

function run(command, cmdArgs, opts = {}) {
  log(`$ ${command} ${cmdArgs.join(' ')}`);
  const result = spawnSync(command, cmdArgs, { stdio: 'inherit', ...opts });
  if (result.status !== 0) {
    throw new Error(`${command} ${cmdArgs.join(' ')} exited with code ${result.status}`);
  }
}

function buildWeb() {
  if (skipBuild) {
    log('--skip-build set — reusing existing .mastra/output');
    if (!existsSync(path.join(outputDir, 'index.mjs'))) {
      throw new Error(`--skip-build set but ${outputDir}/index.mjs does not exist — run without --skip-build first`);
    }
    return;
  }
  run('pnpm', ['run', 'web:build'], { cwd: webRoot });
}

function validateOutput() {
  run('node', ['scripts/validate-output.mjs'], { cwd: webRoot });
}

function copyOutput() {
  log(`copying ${outputDir} -> ${serverDir}`);
  rmSync(serverDir, { recursive: true, force: true });
  mkdirSync(serverDir, { recursive: true });
  cpSync(outputDir, serverDir, { recursive: true });
}

/** Absolute monorepo directory for a LINKED_PACKAGES entry (relative to mastracode/web). */
function linkedPackageAbsDir(relPathFromWeb) {
  return path.resolve(webRoot, relPathFromWeb);
}

const monorepoRoot = path.resolve(webRoot, '../..');

/**
 * Reads the top-level `packages:` list out of the monorepo's root
 * `pnpm-workspace.yaml` (a plain YAML list of bare paths / `dir/*` globs —
 * no need for a full YAML parser for this shape).
 */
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
    if (line.trim() !== '') break; // next top-level YAML key ends the list
  }
  return patterns;
}

/**
 * Extracts a top-level YAML block (the `<key>:` line plus every indented
 * line under it) from the monorepo's root `pnpm-workspace.yaml`, verbatim.
 * Used to carry the root `catalog:` block (pnpm's `catalog:` protocol —
 * `zod: catalog:` etc. inside various package.json deps) into `server/`'s
 * own isolated `pnpm-workspace.yaml` for the self-contained install: pnpm
 * resolves `catalog:` specs against the CURRENT workspace's catalog, not the
 * origin repo's, so without this the install fails on the first
 * `catalog:`-pinned dep pulled in via a `file:` override. Returns `''` if
 * the key isn't present (nothing to carry over).
 */
function readRootWorkspaceYamlBlock(key) {
  const yaml = readFileSync(path.join(monorepoRoot, 'pnpm-workspace.yaml'), 'utf8');
  const lines = yaml.split('\n');
  const startIdx = lines.findIndex(line => new RegExp(`^${key}:\\s*$`).test(line));
  if (startIdx === -1) return '';
  const block = [lines[startIdx]];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s/.test(line)) {
      block.push(line);
    } else {
      break; // next top-level key
    }
  }
  return block.join('\n').replace(/\n+$/, '');
}

/**
 * Builds a `package name -> absolute directory` index across every package
 * the root `pnpm-workspace.yaml` globs cover, by reading each candidate
 * dir's `package.json.name`. Used to resolve the FULL transitive closure of
 * `workspace:*` deps for the self-contained install (see
 * `resolveTransitiveWorkspaceOverrides`) — `LINKED_PACKAGES` alone only
 * covers what `mastracode/web` directly depends on, not what those packages
 * themselves depend on inside the workspace (e.g. `@mastra/core` ->
 * `@mastra/schema-compat`).
 */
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

/**
 * Starting from `LINKED_PACKAGES`, walks each package's own
 * `dependencies`/`peerDependencies` for `workspace:*` specs and recursively
 * pulls in whatever those resolve to (via `buildWorkspacePackageIndex`),
 * until no new packages are discovered. Without this closure, a self-
 * contained install (server/ is its OWN pnpm root — see server/pnpm-
 * workspace.yaml, copied from web's — so it never sees the ambient monorepo
 * workspace) fails on any transitive workspace:* dep that isn't itself a
 * direct dep of mastracode/web (e.g. @mastra/core -> @mastra/schema-compat,
 * @mastra/auth-workos -> @mastra/auth): `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND`.
 * Returns `{ name: absoluteDir }`.
 */
function resolveTransitiveWorkspaceOverrides() {
  const index = buildWorkspacePackageIndex();
  const resolved = {};
  const queue = Object.entries(LINKED_PACKAGES).map(([name, relPath]) => [name, linkedPackageAbsDir(relPath)]);
  const seen = new Set();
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
        log(
          `WARNING: ${name} depends on ${depName}@${spec} (workspace protocol) but it wasn't found in the workspace index — self-contained install may fail to resolve it`,
        );
        continue;
      }
      queue.push([depName, depDir]);
    }
  }
  return resolved;
}

function writeSelfContainedManifests() {
  // Hoisted node_modules layout: the bundled index.mjs resolves externalized
  // deps by plain `require`/`import` module resolution, which needs a flat
  // node_modules — pnpm's default symlinked/isolated layout won't satisfy that
  // for a single-package (non-workspace) install.
  writeFileSync(path.join(serverDir, '.npmrc'), 'node-linker=hoisted\n');

  const pkgJsonPath = path.join(serverDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));

  // Every package resolved here gets an override, not just LINKED_PACKAGES'
  // direct deps of mastracode/web: `pnpm.overrides` applies by name at any
  // depth in the tree, and transitive workspace-internal deps (e.g.
  // @mastra/schema-compat, pulled in by @mastra/core) need one too — see
  // resolveTransitiveWorkspaceOverrides.
  const overrides = {};
  for (const [name, dir] of Object.entries(resolveTransitiveWorkspaceOverrides())) {
    overrides[name] = `file:${dir}`;
  }

  pkg.pnpm = { ...(pkg.pnpm ?? {}), overrides: { ...(pkg.pnpm?.overrides ?? {}), ...overrides } };
  writeFileSync(pkgJsonPath, `${JSON.stringify(pkg, null, 2)}\n`);
  log(`wrote pnpm.overrides for ${Object.keys(overrides).length} monorepo-internal dep(s): ${Object.keys(overrides).join(', ') || '(none)'}`);

  // `mastra build` copies mastracode/web's own pnpm-workspace.yaml (packages:
  // - '.') into the output, making server/ its own isolated pnpm root — see
  // that file's comment. Carry the root workspace's `catalog:` block over so
  // pnpm can still resolve `catalog:`-pinned deps (e.g. zod) inside packages
  // pulled in via the file: overrides above (readRootWorkspaceYamlBlock).
  const catalogBlock = readRootWorkspaceYamlBlock('catalog');
  if (catalogBlock) {
    const workspaceYamlPath = path.join(serverDir, 'pnpm-workspace.yaml');
    const existing = readFileSync(workspaceYamlPath, 'utf8').replace(/\n+$/, '');
    writeFileSync(workspaceYamlPath, `${existing}\n\n${catalogBlock}\n`);
    log('carried the root catalog: block into server/pnpm-workspace.yaml');
  }
}

function selfContainedInstall() {
  writeSelfContainedManifests();
  run('pnpm', ['install', '--prod', '--no-frozen-lockfile'], { cwd: serverDir });
}

/** A minimal fixture repo the smoke-boot server can mount without a real value-stream repo. */
function makeFixtureRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pdlc-build-server-fixture-'));
  mkdirSync(path.join(dir, '.pdlc'), { recursive: true });
  writeFileSync(path.join(dir, 'index.md'), '---\nokf_version: 1\n---\n# Fixture stream\n');
  return dir;
}

async function smokeBoot() {
  const fixtureRepo = makeFixtureRepo();
  const token = 'build-server-smoke-token';
  const port = 4799;

  const child = spawn('node', ['index.mjs'], {
    cwd: serverDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PDLC_STUDIO: '1',
      PDLC_REPO_ROOT: fixtureRepo,
      PDLC_MOUNT: fixtureRepo,
      PDLC_HARNESS_DIR: path.join(pdlcRoot, 'harness'),
      MASTRACODE_UI_DIST: path.join(serverDir, 'ui'),
      PORT: String(port),
      MASTRA_HOST: '127.0.0.1',
      PDLC_BOOT_TOKEN: token,
      MASTRA_APP_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'pdlc-build-server-appdata-')),
    },
  });

  let stderrBuf = '';
  child.stderr?.on('data', chunk => {
    stderrBuf += chunk.toString();
  });

  try {
    const deadline = Date.now() + 60_000;
    let ready = false;
    let exited = false;
    child.on('exit', () => {
      exited = true;
    });
    while (Date.now() < deadline && !ready && !exited) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-pdlc-boot-token': token } });
        if (res.status === 200) ready = true;
      } catch {
        // Still starting.
      }
      if (!ready) await new Promise(r => setTimeout(r, 500));
    }
    if (!ready) {
      throw new Error(`smoke-boot: server never became ready (exited=${exited})\n--- stderr ---\n${stderrBuf}`);
    }

    const withoutToken = await fetch(`http://127.0.0.1:${port}/`);
    if (withoutToken.status !== 401) {
      throw new Error(`smoke-boot: expected 401 without the boot token, got ${withoutToken.status}`);
    }

    // Assert the pdlc SPA is actually what got served at `/`, not Mastra's
    // stock Studio page (ticket 17 review finding 3): the pdlc fold's
    // runtime-config script (`window.__MASTRACODE_CONFIG__`, injected by
    // spa-static.ts) carries `"appName":"pdlc-studio"` only when PDLC_STUDIO
    // resolved and the served index.html is the pdlc SPA build — Studio's own
    // HTML never contains this marker. A missing/wrong SPA build (e.g. the
    // resolution chain silently falling through to the stock Studio page)
    // fails the pipeline here instead of shipping unnoticed.
    const rootRes = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-pdlc-boot-token': token } });
    const rootHtml = await rootRes.text();
    if (!rootHtml.includes('"appName":"pdlc-studio"')) {
      throw new Error(
        `smoke-boot: GET / did not serve the pdlc SPA — missing the "appName":"pdlc-studio" runtime-config marker (got Mastra's stock Studio page or a build that isn't fold-enabled). First 500 chars:\n${rootHtml.slice(0, 500)}`,
      );
    }

    log('smoke-boot: GET / is 200 with the token header and 401 without, and serves the pdlc SPA (appName marker present) — OK');
  } finally {
    child.kill('SIGTERM');
    rmSync(fixtureRepo, { recursive: true, force: true });
  }
}

async function main() {
  buildWeb();
  validateOutput();
  copyOutput();
  if (selfContained) {
    selfContainedInstall();
  }
  await smokeBoot();
  log(`done — server ready at ${serverDir}`);
}

main().catch(error => {
  console.error(`[build-server] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
