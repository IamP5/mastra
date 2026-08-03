/**
 * Persistence for the split-workbench panel's layout (ticket 13): the
 * `react-resizable-panels` v4 `Layout` map (panel id -> flex size), so the
 * panel's width — and, since collapsing a `CollapsiblePanel` just drives its
 * size down to `collapsedSize`, its collapsed state too — survives a reload.
 * Mirrors `domains/settings/services/density.ts`'s try/catch shape; the
 * distribution-scoped key is computed at CALL TIME via `getStorageKey` so it
 * follows `window.__MASTRACODE_CONFIG__` regardless of load order.
 */

import { getStorageKey } from '../../runtime-config';

/** `react-resizable-panels`' `Layout` type: panel id -> flex size. Duplicated
 * here (not imported) to keep this module dependency-free of the resize lib. */
export type PanelLayout = Record<string, number>;

function panelLayoutKey(): string {
  return getStorageKey('.kbPanelLayout');
}

/** Returns `undefined` when nothing is stored, storage is unavailable, or the
 * stored value isn't a valid layout map — callers fall back to a default. */
export function loadKbPanelLayout(): PanelLayout | undefined {
  try {
    const stored = localStorage.getItem(panelLayoutKey());
    if (!stored) return undefined;
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (typeof value !== 'number') return undefined;
    }
    return parsed as PanelLayout;
  } catch {
    return undefined;
  }
}

export function saveKbPanelLayout(layout: PanelLayout): void {
  try {
    localStorage.setItem(panelLayoutKey(), JSON.stringify(layout));
  } catch {
    /* non-fatal */
  }
}
