import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { scaffoldValueStream } from '../../../pdlc/src/bootstrap/scaffold.js';
import { resolvePdlcFold } from './pdlc-fold.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const fixedOpts = {
  author: { name: 'PM Test', email: 'pm@example.com' },
  env: {
    ...process.env,
    GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
  },
};

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-fold-'));
  const scaffolded = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, 'payments'),
    },
    fixedOpts,
  );
  repoRoot = scaffolded.repoRoot;
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('resolvePdlcFold — gate', () => {
  it('returns undefined when PDLC_STUDIO is unset', async () => {
    vi.stubEnv('PDLC_STUDIO', '');
    expect(await resolvePdlcFold()).toBeUndefined();
  });

  it('returns undefined for falsy PDLC_STUDIO values', async () => {
    vi.stubEnv('PDLC_STUDIO', '0');
    expect(await resolvePdlcFold()).toBeUndefined();
  });

  it.each(['1', 'true', 'yes', 'on', 'TRUE'])('treats %s as truthy', async value => {
    vi.stubEnv('PDLC_STUDIO', value);
    vi.stubEnv('PDLC_REPO_ROOT', repoRoot);
    const fold = await resolvePdlcFold();
    expect(fold).toBeDefined();
  });

  it('throws when enabled but no repo root can be found', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-fold-outside-'));
    try {
      vi.stubEnv('PDLC_STUDIO', '1');
      vi.stubEnv('PDLC_REPO_ROOT', '');
      const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(outside);
      try {
        await expect(resolvePdlcFold()).rejects.toThrow(/no value-stream repo/i);
      } finally {
        cwdSpy.mockRestore();
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('resolvePdlcFold — fold on', () => {
  beforeEach(() => {
    vi.stubEnv('PDLC_STUDIO', '1');
    vi.stubEnv('PDLC_REPO_ROOT', repoRoot);
  });

  it('assembles mountExtras mirroring buildPdlcCreateOptions', async () => {
    const fold = await resolvePdlcFold();
    expect(fold).toBeDefined();
    expect(fold!.mountExtras.configDir).toBe('.pdlc');
    expect(fold!.mountExtras.cwd).toBe(repoRoot);
    expect(fold!.mountExtras.extraInputProcessors).toHaveLength(1);
    expect(fold!.mountExtras.extraInputProcessors[0]!.id).toBe('pdlc-dirty-tree');
    expect(fold!.mountExtras.subagents.length).toBeGreaterThan(0);
    // Only one product bundle exists ("Checkout") — selectMount's default
    // precedence auto-selects it from repoRoot cwd, so it's read-only-confined
    // to the repoRoot (mount !== repoRoot).
    expect(fold!.mountExtras.initialState.projectPath).not.toBe(repoRoot);
    expect(fold!.mountExtras.initialState.readOnlyPaths).toEqual([repoRoot]);
  });

  it('exposes kb_status/kb_commit/kb_add_product/kb_share as kbTools', async () => {
    const fold = await resolvePdlcFold();
    expect(Object.keys(fold!.kbTools).sort()).toEqual(['kb_add_product', 'kb_commit', 'kb_share', 'kb_status']);
  });

  it('builds runtimeConfig with repoRoot/mounts/activeMount/appName', async () => {
    const fold = await resolvePdlcFold();
    expect(fold!.runtimeConfig.storagePrefix).toBe('pdlc');
    expect(fold!.runtimeConfig.pdlc.repoRoot).toBe(repoRoot);
    expect(fold!.runtimeConfig.pdlc.appName).toBe('pdlc-studio');
    expect(fold!.runtimeConfig.pdlc.mounts.length).toBeGreaterThanOrEqual(2);
    expect(fold!.runtimeConfig.pdlc.activeMount).toBe(fold!.mountExtras.initialState.projectPath);
    expect(fold!.runtimeConfig.pdlc.onboarded).toBe(false);
  });

  it('honors PDLC_ONBOARDED', async () => {
    vi.stubEnv('PDLC_ONBOARDED', '1');
    const fold = await resolvePdlcFold();
    expect(fold!.runtimeConfig.pdlc.onboarded).toBe(true);
  });

  it('honors PDLC_MOUNT="." to select the repo root explicitly', async () => {
    vi.stubEnv('PDLC_MOUNT', '.');
    const fold = await resolvePdlcFold();
    expect(fold!.mountExtras.initialState.projectPath).toBe(repoRoot);
    expect(fold!.mountExtras.initialState.readOnlyPaths).toEqual([]);
    expect(fold!.runtimeConfig.pdlc.activeMount).toBe(repoRoot);
  });

  it('honors PDLC_MOUNT for a product bundle path', async () => {
    vi.stubEnv('PDLC_MOUNT', 'products/checkout');
    const fold = await resolvePdlcFold();
    expect(fold!.mountExtras.initialState.projectPath).toBe(path.join(repoRoot, 'products', 'checkout'));
  });

  // Review finding 3: buildPdlcSubagents' buildInstructions → readSkillBody/
  // readProtocol read harness files with no existence guard of their own —
  // resolving the fold against a missing harness dir must degrade to no
  // subagents, not throw ENOENT out of `resolvePdlcFold()` and kill boot.
  it('degrades to empty subagents when the harness dir does not exist', async () => {
    const missingHarnessDir = path.join(workDir, 'no-such-harness-dir');
    vi.stubEnv('PDLC_HARNESS_DIR', missingHarnessDir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fold = await resolvePdlcFold();
      expect(fold).toBeDefined();
      expect(fold!.mountExtras.subagents).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('resolvePdlcFold — read-only wiring (ticket 19)', () => {
  beforeEach(() => {
    vi.stubEnv('PDLC_STUDIO', '1');
    vi.stubEnv('PDLC_REPO_ROOT', repoRoot);
  });

  it('a freshly scaffolded repo (matching versions) is never read-only', async () => {
    // Root mount explicitly, since the sole product bundle would otherwise be
    // auto-selected and put readOnlyPaths: [repoRoot] via mount confinement
    // alone — this test isolates the skew signal, not the mount-confinement one.
    vi.stubEnv('PDLC_MOUNT', '.');
    const fold = await resolvePdlcFold();
    expect(fold!.mountExtras.initialState.readOnlyPaths).toEqual([]);
    expect(fold!.mountExtras.initialState.readOnly).toBe(false);
    expect(fold!.runtimeConfig.pdlc.readOnly).toBeUndefined();
  });

  it('a repo whose committed schema is newer than bundled forces read-only regardless of mount', async () => {
    vi.stubEnv('PDLC_MOUNT', '.');
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const raw = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, raw.replace(/^schema_version: .*$/m, 'schema_version: 999'));

    const fold = await resolvePdlcFold();
    expect(fold!.mountExtras.initialState.readOnlyPaths).toEqual([repoRoot]);
    // The fs-layer hard guarantee: readOnlyPaths alone cannot revoke
    // basePath's own writability at the root mount — readOnly: true is what
    // actually blocks writes (mastracode/sdk/src/agents/workspace.ts).
    expect(fold!.mountExtras.initialState.readOnly).toBe(true);
    expect(fold!.runtimeConfig.pdlc.readOnly?.reason).toBeTruthy();
    expect(fold!.mountExtras.extraInstructions.some(entry => /read-only/i.test(entry))).toBe(true);
  });

  it('read-only: kbTools.kb_commit refuses; kb_status is unaffected', async () => {
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const raw = fs.readFileSync(typesYamlPath, 'utf8');
    fs.writeFileSync(typesYamlPath, raw.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));

    const fold = await resolvePdlcFold();
    type ToolExecute = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    const commitExecute = fold!.kbTools.kb_commit.execute as unknown as ToolExecute;
    const commitResult = await commitExecute({});
    expect(commitResult.state).toBe('needs-you');
    expect(String(commitResult.message)).toMatch(/read-only/i);

    const statusExecute = fold!.kbTools.kb_status.execute as unknown as ToolExecute;
    const statusResult = await statusExecute({});
    expect(String(statusResult.message)).not.toMatch(/read-only right now/i);
  });
});

describe('resolvePdlcFold — stdout hygiene', () => {
  // Review finding 2: pdlc-fold-print.ts (the out-of-process helper the Vite
  // dev plugin shells out to, see vite.config.ts) writes the resolved
  // runtimeConfig as JSON to stdout. If resolvePdlcFold() ever logs to
  // stdout instead of stderr, that log line lands ahead of the JSON and
  // `JSON.parse` in the caller throws (silently swallowed there, caching
  // `undefined` forever) — so stdout must be clean, parseable JSON.
  it('pdlc-fold-print.ts prints only parseable JSON on stdout with PDLC_STUDIO=1', () => {
    const tsxBin = path.resolve(here, '../../node_modules/.bin/tsx');
    const script = path.resolve(here, 'pdlc-fold-print.ts');
    const out = execFileSync(tsxBin, [script], {
      cwd: path.resolve(here, '../..'),
      env: { ...process.env, PDLC_STUDIO: '1', PDLC_REPO_ROOT: repoRoot },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    expect(() => JSON.parse(out.trim())).not.toThrow();
    const parsed = JSON.parse(out.trim());
    expect(parsed).toMatchObject({ storagePrefix: 'pdlc', pdlc: { repoRoot } });
  });
});
