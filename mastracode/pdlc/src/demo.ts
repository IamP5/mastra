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
function isScaffolded(dir: string): boolean {
  return existsSync(path.join(dir, '.pdlc'));
}

/**
 * One known payload file (path relative to `payloadDir`), used as the
 * completion sentinel below. A fixed constant for the bundled payload's
 * known shape — never derived from `payloadDir` at call time, since walking
 * an arbitrary payload dir to "pick a file" would make the sentinel
 * non-deterministic across platforms (directory-listing order).
 */
const OVERLAY_SENTINEL_REL_PATH = path.join('products', 'demo-product', 'discoveries', 'first-run-drop-off', 'discovery.md');

/**
 * True when the sample-docs overlay has actually landed — the ONLY signal
 * `provisionDemoStream` trusts to mean "fully done" (ticket 18 review
 * finding). `.pdlc/` existing is not enough: `scaffoldValueStream`'s
 * bootstrap commit and the overlay's own `copyDir` + `runGate` + `git commit`
 * are two separate steps, and a crash/kill between them (or a Ctrl-C during
 * `runGate`) previously left a scaffolded-but-payload-less repo that the old
 * `.pdlc/`-only check reported as fully done forever after — the demo stream
 * a PM landed in would be empty, with no way to repair it short of deleting
 * the directory by hand. Checking for one known payload file already on disk
 * needs nothing extra kept in sync with the payload's own contents (no
 * separate marker file to remember to write).
 */
function overlayLanded(dir: string): boolean {
  return existsSync(path.join(dir, OVERLAY_SENTINEL_REL_PATH));
}

/**
 * Provision (or resume, or reuse) the demo value stream. Idempotent and
 * crash-safe:
 *   - Fully done already (overlay committed) → no-op, `created: false`.
 *   - Not scaffolded at all → full scaffold + overlay + two commits, `created: true`.
 *   - Scaffolded but the overlay never landed (a prior run crashed between
 *     the bootstrap commit and the overlay commit) → RESUME just the overlay
 *     step on the existing scaffold, `created: true` (this call is the one
 *     that actually finished provisioning).
 */
export function provisionDemoStream(opts: ProvisionDemoOptions = {}): ProvisionDemoResult {
  const targetDir = opts.targetDir ?? defaultDemoDir();
  const payloadDir = opts.payloadDir ?? demoPayloadDir;

  if (isScaffolded(targetDir) && overlayLanded(targetDir)) {
    return { repoRoot: targetDir, created: false };
  }

  const env = { ...process.env, ...(opts.env ?? {}) };
  let repoRoot: string;

  if (isScaffolded(targetDir)) {
    // Resume path: the scaffold's bootstrap commit already landed on a
    // previous (crashed/killed) run — never re-scaffold on top of it, just
    // finish the overlay this call is responsible for completing.
    repoRoot = targetDir;
  } else {
    ({ repoRoot } = scaffoldValueStream(
      {
        streamName: DEMO_STREAM_NAME,
        streamDesc: DEMO_STREAM_DESC,
        productName: DEMO_PRODUCT_NAME,
        productDesc: DEMO_PRODUCT_DESC,
        targetDir,
      },
      { author: opts.author, env: opts.env },
    ));
  }

  // Overlay the sample docs on top of the (just-scaffolded or resumed) tree,
  // re-run the committed gate (green-before-commit), then land them as a
  // second commit — scaffoldValueStream's own bootstrap commit stays
  // untouched/atomic. copyDir + runGate + `git commit` are each safe to
  // re-run against a tree that already has some/all of the overlay's files
  // on disk (copyDir overwrites, the gate is read-only, and a `git commit`
  // with no staged changes after `git add -A` for an unmodified re-copy is
  // the only edge case — handled below).
  copyDir(payloadDir, repoRoot);
  runGate(repoRoot, env);

  const author = resolveAuthor({ author: opts.author, env: opts.env }, env);
  execFileSync('git', ['add', '-A'], { cwd: repoRoot, stdio: 'pipe', env });
  const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repoRoot, stdio: 'pipe', env })
    .toString()
    .trim();
  if (staged) {
    execFileSync(
      'git',
      ['commit', '-m', 'pdlc(stream): add demo sample docs'],
      { cwd: repoRoot, stdio: 'pipe', env: buildCommitEnv(env, author) },
    );
  }

  return { repoRoot, created: true };
}
