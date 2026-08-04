/**
 * Pure derivation of the sidebar's five-state sync badge (ticket 14, issue
 * 10 §7 — "saved / shared / needs you" PM-language copy, verbatim). Kept
 * dependency-free and unit-testable without rendering: the badge is polled
 * every 30s (`useKbSync`), and getting the precedence wrong here would make
 * the sidebar cry wolf ("needs you") on ordinary mid-transition dirty trees.
 *
 * Source of truth for every field consumed here is `cmdStatus` in
 * `.pdlc/pdlc-sync.mjs` (shelled by `GET /web/kb/sync`, never
 * reimplemented): `dirty`/`check` are LIVE (this call's own git status +
 * okf-check run), `cached` is whatever `.pdlc/local/sync-status.json` held
 * after the last `session-init`/`commit`, and `unpushed` is `git rev-list
 * --count @{u}..HEAD` (`null` with no upstream to compare against).
 *
 * Precedence (first match wins) — a dirty tree ALONE is never "needs you":
 * mid-transition dirty is normal, so `dirty` is deliberately never
 * consulted below.
 *   1. red    — `cached.state` is `needs-human`/`sync-blocked`, OR the live
 *               check is red (an error the agent hasn't caught up to yet)
 *   2. amber  — `cached.state === 'auth-needed'`
 *   3. grey   — `cached.state === 'offline'` ("N changes will share automatically")
 *   3.5 grey — cached is null: sync never checked (session-init has never run
 *              for this clone) — deliberately checked before the pulse/green
 *              states below, since neither auto-push nor synced-ness has ever
 *              been verified without a `sync-status.json` to read
 *   4. green, pulsing — local commits are queued (`unpushed > 0`) ("Sharing…")
 *   5. grey   — `cached.state === 'local-only'` (no remote configured yet)
 *   6. green  — otherwise, up to date
 */
import type { KbSyncStatus } from '../../../../shared/api/types';

export type SyncBadgeVariant = 'red' | 'amber' | 'grey' | 'green';

export interface SyncBadgeState {
  variant: SyncBadgeVariant;
  pulse: boolean;
  message: string;
  /** True only for the red "needs you" state — callers render this with distinct treatment (issue 10 §7). */
  needsAttention: boolean;
}

function unpushedCount(payload: KbSyncStatus): number {
  return typeof payload.unpushed === 'number' && payload.unpushed > 0 ? payload.unpushed : 0;
}

/**
 * `payload` is `null`/`undefined` when the sync script hasn't been
 * bootstrapped into the repo yet (`GET /web/kb/sync`'s fail-soft
 * missing-script response) — treated the same as a fresh `local-only` repo:
 * nothing has gone wrong, there's just nothing to report yet.
 */
export function deriveSyncBadge(payload: KbSyncStatus | null | undefined): SyncBadgeState {
  if (!payload) {
    return { variant: 'grey', pulse: false, message: 'Saved on this computer', needsAttention: false };
  }

  const cachedState = (payload.cached as { state?: string } | null | undefined)?.state;

  if (cachedState === 'needs-human' || cachedState === 'sync-blocked' || payload.check === 'red') {
    return { variant: 'red', pulse: false, message: 'One document needs your attention', needsAttention: true };
  }

  if (cachedState === 'auth-needed') {
    return { variant: 'amber', pulse: false, message: 'GitHub needs you to sign in again', needsAttention: false };
  }

  if (cachedState === 'offline') {
    const n = unpushedCount(payload);
    return {
      variant: 'grey',
      pulse: false,
      message: `Offline — ${n} change${n === 1 ? '' : 's'} will share automatically`,
      needsAttention: false,
    };
  }

  if (cachedState == null) {
    return { variant: 'grey', pulse: false, message: 'Saved on this computer', needsAttention: false };
  }

  if (unpushedCount(payload) > 0) {
    return { variant: 'green', pulse: true, message: 'Sharing…', needsAttention: false };
  }

  if (cachedState === 'local-only') {
    return { variant: 'grey', pulse: false, message: 'Saved on this computer', needsAttention: false };
  }

  return { variant: 'green', pulse: false, message: 'Up to date with your team', needsAttention: false };
}
