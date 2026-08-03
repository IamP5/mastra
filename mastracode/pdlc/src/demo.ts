/**
 * Demo value-stream provisioning (ticket 18 §B). Used by the no-repo boot
 * path in `main.ts` when a bare-TTY user has no value-stream repo yet, and by
 * the wizard's "demo stream" screen.
 *
 * Provisioning goes through `scaffoldValueStream` (min_app stamping,
 * tmp+rename atomicity, green-before-commit) — never a raw recursive copy,
 * which would skip stamping and could commit a red tree (spec invariant #2).
 * The sample docs under `../demo-stream/` are overlaid AFTER the scaffold's
 * own bootstrap commit, then the SAME committed `.pdlc/okf-check.mjs` gate
 * (via `runGate`, which shells out to the copy on disk — never a forked or
 * re-bundled checker) is re-run before a second commit lands them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copyDir } from './bootstrap/template.js';
import { buildCommitEnv, resolveAuthor, runGate, scaffoldValueStream, type Author } from './bootstrap/scaffold.js';

/** `<pkgRoot>/demo-stream` — shipped in package.json "files" alongside harness/repo-template. */
const demoPayloadDir = fileURLToPath(new URL('../demo-stream', import.meta.url));

export const DEMO_STREAM_NAME = 'Demo Value Stream';
export const DEMO_STREAM_DESC = 'A sample value stream that demonstrates pdlc-studio end to end.';
export const DEMO_PRODUCT_NAME = 'Demo Product';
export const DEMO_PRODUCT_DESC = 'A sample product bundle used by the onboarding demo.';

/** `~/PDLC/demo` — the fixed location the no-repo boot path and wizard provision into. */
export function defaultDemoDir(): string {
  return path.join(os.homedir(), 'PDLC', 'demo');
}

export interface ProvisionDemoOptions {
  /** Overridable for tests — defaults to `defaultDemoDir()`. */
  targetDir?: string;
  env?: NodeJS.ProcessEnv;
  author?: Author;
  /** Overridable for tests — defaults to the bundled `demo-stream/` payload. */
  payloadDir?: string;
}

export interface ProvisionDemoResult {
  repoRoot: string;
  /** false when an existing demo repo was found and reused (idempotent no-op). */
  created: boolean;
}

/** True when `dir` already looks like a provisioned value-stream repo (has `.pdlc/`). */
function isProvisioned(dir: string): boolean {
  return existsSync(path.join(dir, '.pdlc'));
}

/**
 * Provision (or reuse) the demo value stream. Idempotent: a second call
 * against an already-provisioned `targetDir` is a no-op that just returns
 * the existing root — it never re-scaffolds or re-commits.
 */
export function provisionDemoStream(opts: ProvisionDemoOptions = {}): ProvisionDemoResult {
  const targetDir = opts.targetDir ?? defaultDemoDir();
  const payloadDir = opts.payloadDir ?? demoPayloadDir;

  if (isProvisioned(targetDir)) {
    return { repoRoot: targetDir, created: false };
  }

  const { repoRoot } = scaffoldValueStream(
    {
      streamName: DEMO_STREAM_NAME,
      streamDesc: DEMO_STREAM_DESC,
      productName: DEMO_PRODUCT_NAME,
      productDesc: DEMO_PRODUCT_DESC,
      targetDir,
    },
    { author: opts.author, env: opts.env },
  );

  const env = { ...process.env, ...(opts.env ?? {}) };

  // Overlay the sample docs on top of the just-scaffolded tree, re-run the
  // committed gate (green-before-commit), then land them as a second commit
  // — scaffoldValueStream's own bootstrap commit stays untouched/atomic.
  copyDir(payloadDir, repoRoot);
  runGate(repoRoot, env);

  const author = resolveAuthor({ author: opts.author, env: opts.env }, env);
  execFileSync('git', ['add', '-A'], { cwd: repoRoot, stdio: 'pipe', env });
  execFileSync(
    'git',
    ['commit', '-m', 'pdlc(stream): add demo sample docs'],
    { cwd: repoRoot, stdio: 'pipe', env: buildCommitEnv(env, author) },
  );

  return { repoRoot, created: true };
}
