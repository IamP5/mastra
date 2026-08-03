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
 *      `pnpm.overrides` pointing every unpublished monorepo-internal dep (the
 *      same `LINKED_PACKAGES` set `monorepo-deps.mjs` uses) at
 *      `file:<abs package dir>`, then `pnpm install --prod` inside
 *      `server/` so nothing needs a registry hit for private packages.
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
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function writeSelfContainedManifests() {
  // Hoisted node_modules layout: the bundled index.mjs resolves externalized
  // deps by plain `require`/`import` module resolution, which needs a flat
  // node_modules — pnpm's default symlinked/isolated layout won't satisfy that
  // for a single-package (non-workspace) install.
  writeFileSync(path.join(serverDir, '.npmrc'), 'node-linker=hoisted\n');

  const pkgJsonPath = path.join(serverDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };

  const overrides = {};
  for (const [name, relPath] of Object.entries(LINKED_PACKAGES)) {
    if (!(name in deps)) continue;
    overrides[name] = `file:${linkedPackageAbsDir(relPath)}`;
  }

  pkg.pnpm = { ...(pkg.pnpm ?? {}), overrides: { ...(pkg.pnpm?.overrides ?? {}), ...overrides } };
  writeFileSync(pkgJsonPath, `${JSON.stringify(pkg, null, 2)}\n`);
  log(`wrote pnpm.overrides for ${Object.keys(overrides).length} monorepo-internal dep(s): ${Object.keys(overrides).join(', ') || '(none)'}`);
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

    log('smoke-boot: GET / is 200 with the token header and 401 without — OK');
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
