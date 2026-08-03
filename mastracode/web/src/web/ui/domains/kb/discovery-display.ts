/**
 * Pure derivation logic for the sidebar's Discoveries section (ticket 14,
 * G5). Extracted out of `PdlcSidebarSections.tsx` so the visibility
 * predicate and chip-label rule are unit-testable without rendering.
 */
import type { KbDiscovery } from '../../../../shared/api/types';

/**
 * Phase is only derived for charting|active|parked — resolved/abandoned
 * discoveries have no phase and are never shown in the sidebar (their
 * thread is done; nothing for the PM to track).
 */
export function isDiscoveryVisible(discovery: KbDiscovery): boolean {
  return discovery.status === 'charting' || discovery.status === 'active' || discovery.status === 'parked';
}

/**
 * `'parked'` overrides the derived phase both when the discovery's own
 * status is parked and when its frontier is exhausted (no open questions
 * left, even though status hasn't caught up yet) — the checker never flips
 * status to parked itself (ticket 03). Otherwise falls back to the derived
 * phase, or `'parked'` again when phase is null (defensive: `isDiscoveryVisible`
 * should already guarantee a phase for non-parked statuses).
 */
export function deriveChipLabel(discovery: KbDiscovery): string {
  if (discovery.status === 'parked' || discovery.frontier_exhausted) return 'parked';
  return discovery.phase ?? 'parked';
}
