/**
 * Shared plumbing for kb_status/kb_commit: shelling out to the repo-versioned
 * `.pdlc/pdlc-sync.mjs` script and parsing its stdout JSON. Never statically
 * imports the .mjs script — see tsup.config.ts's inlining-trap note; the
 * script is always resolved from `repoRoot` at runtime and spawned as a
 * subprocess.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface KbToolPaths {
  /** Absolute path to the value-stream repo root (also the sync script's cwd). */
  repoRoot: string;
  /** Absolute path to the resolved session mount (repoRoot or a product bundle). */
  mount: string;
  /** Set when `assessSkew` (src/skew.ts) put this repo in read-only mode — write tools refuse instead of running. */
  readOnly?: { reason: string };
}

/** Typed refusal shared by every write tool (kb_commit/kb_add_product/kb_share) when the repo is read-only. kb_status keeps working regardless. */
export function refuseReadOnly(readOnly: { reason: string }): { state: string; message: string } {
  return { state: 'needs-you', message: `This value stream is read-only right now. ${readOnly.reason}` };
}

/** `--scope` value: mount-relative path from repoRoot, or "." at the root mount. */
export function scopeArg(repoRoot: string, mount: string): string {
  const rel = path.relative(repoRoot, mount);
  return rel === '' ? '.' : rel;
}

function syncScriptPath(repoRoot: string): string {
  return path.join(repoRoot, '.pdlc', 'pdlc-sync.mjs');
}

/**
 * Runs a pdlc-sync.mjs subcommand and parses its stdout JSON. The script
 * always exits 0 and reports failures inside the JSON body, so a thrown
 * error here means the subprocess itself could not run (missing script,
 * node crash, etc).
 */
export function runSync(repoRoot: string, args: string[]): Record<string, unknown> {
  const out = execFileSync(process.execPath, [syncScriptPath(repoRoot), ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return JSON.parse(out) as Record<string, unknown>;
}

/**
 * The single choke point every kb_* tool must route raw git/exec text
 * through before it can reach the PM. Spec invariant 7 ("The PM never sees
 * git") is violated the instant `result.error`/`err.message` — which can
 * contain literal `Command failed: git commit -m ...` style text — is
 * interpolated straight into a PM-facing `message`/`details` field. This
 * returns a generic, PM-safe refusal and best-effort appends the raw text
 * to a non-PM-facing log file (`.pdlc/local/last-error.log`) instead, so
 * the information isn't lost, just kept out of chat.
 */
export function pmSafeError(raw: string, verbPhrase: string, repoRoot?: string): { state: string; message: string } {
  if (repoRoot) {
    try {
      const logPath = path.join(repoRoot, '.pdlc', 'local', 'last-error.log');
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `${new Date().toISOString()} [${verbPhrase}] ${raw}\n`);
    } catch {
      // Best-effort only — a logging failure must never block or alter the
      // PM-safe message returned below.
    }
  }
  return {
    state: 'needs-you',
    message: `Couldn't ${verbPhrase} — something went wrong on this computer. Try again; if it keeps happening, ask an engineer.`,
  };
}

export type Finding = { layer: number; severity: string; path: string; msg: string };

export function findingsToPmLines(findings: Finding[] | undefined): string[] {
  if (!findings) return [];
  return findings.filter((f) => f.severity === 'error').map((f) => `${f.path}: ${f.msg}`);
}
