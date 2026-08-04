/**
 * `pdlc approve <spec-id>` — the PM-facing wrapper for the single human-only
 * edge in the system: a Spec's `grilled -> ready` flip (issue 10's ready-edge
 * invariant). Dispatched from `main()` with the same pre-mount, interactive-
 * TTY-only shape as `doctor`/`migrate` — see main.ts's `runApproveDispatch`.
 *
 * Shells out to the repo's committed `.pdlc/pdlc-sync.mjs approve-ready
 * <spec-id>` (never in-process — the committed script stays the single
 * source of truth for git logic, same as every other pdlc-sync.mjs caller).
 * stdin/stdout/stderr (fds 0-2) are inherited straight from the real
 * terminal, so the script's own interactive-TTY gate stays authoritative and
 * unweakened; the typed JSON result travels back over an extra fd (3)
 * instead of stdout, so the PM's real terminal never has raw JSON printed to
 * it. `renderApproveResult` then translates that JSON into PM vocabulary
 * (saved / shared / needs you) — never git vocabulary (no commit subject, no
 * trailers, no "commit"/"push"/"pdlc-sync" words).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { findingsToPmLines, type Finding } from './tools/kb-shared.js';

export interface ApproveReport {
  ok: boolean;
  lines: string[];
}

/**
 * Runs `.pdlc/pdlc-sync.mjs approve-ready <spec-id>` as a subprocess, real
 * terminal stdio inherited on fds 0-2, JSON result captured off fd 3. Never
 * throws — a missing/garbled result renders as a PM-safe "needs-you" style
 * refusal, translated by the caller via `renderApproveResult`.
 */
export function runApproveReady(repoRoot: string, specId: string): Record<string, unknown> {
  const scriptPath = path.join(repoRoot, '.pdlc', 'pdlc-sync.mjs');
  const spawned = spawnSync(process.execPath, [scriptPath, 'approve-ready', specId], {
    cwd: repoRoot,
    stdio: ['inherit', 'inherit', 'inherit', 'pipe'],
  });
  const raw = spawned.output?.[3];
  if (!raw) {
    return { ok: false, state: 'refused', reason: "couldn't reach the approval step — try again, or check with an engineer." };
  }
  try {
    return JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    return { ok: false, state: 'refused', reason: "couldn't read the approval result — try again, or check with an engineer." };
  }
}

/**
 * Translates `cmdApproveReady`'s typed result into PM vocabulary only. Every
 * branch is plain-language; findings render the way `doctor`/`kb_status`
 * already render them (one line each, via `findingsToPmLines`).
 */
export function renderApproveResult(specId: string, result: Record<string, unknown>): ApproveReport {
  if (result.ok === true) {
    const pushed = Boolean(result.pushed);
    return {
      ok: true,
      lines: [`Marked ${specId} ready — saved.`, pushed ? 'Shared with your team.' : 'Will share next time you are online.'],
    };
  }
  if (result.state === 'needs-you') {
    const details = findingsToPmLines((result.findings as Finding[] | undefined) ?? undefined);
    const lines = [`${specId} isn't ready to be marked ready yet — a few things need your attention first:`];
    for (const detail of details) lines.push(`  ${detail}`);
    return { ok: false, lines };
  }
  return { ok: false, lines: [String(result.reason ?? "Couldn't mark that ready — try again, or check with an engineer.")] };
}
