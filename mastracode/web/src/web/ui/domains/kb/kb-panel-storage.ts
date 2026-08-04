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

/** Panel ids shared between `ChatLayout` (what it renders) and this module
 * (what it's willing to persist), so the two can never drift apart. */
export const CHAT_MAIN_PANEL_ID = 'chat-main';
export const KB_DOC_PANEL_ID = 'kb-doc-panel';

function panelLayoutKey(): string {
  return getStorageKey('.kbPanelLayout');
}

/** Returns `undefined` when nothing is stored, storage is unavailable, the
 * stored value isn't a valid layout map, or the stored layout is missing the
 * `kb-doc-panel` key (a degenerate single-panel layout written before this
 * guard existed, or by a mount/close where the KB panel wasn't registered —
 * callers must not feed that to `PanelGroup` as a default it will reject). */
export function loadKbPanelLayout(): PanelLayout | undefined {
  try {
    const stored = localStorage.getItem(panelLayoutKey());
    if (!stored) return undefined;
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (typeof value !== 'number') return undefined;
    }
    if (!(KB_DOC_PANEL_ID in parsed)) return undefined;
    return parsed as PanelLayout;
  } catch {
    return undefined;
  }
}

/**
 * Persists a layout — but only when it's a complete two-panel layout (has a
 * `kb-doc-panel` entry). `PanelGroup` fires `onLayoutChanged` with a
 * layout containing only the panels currently registered, so a mount or
 * panel-close where only `chat-main` is present would otherwise clobber a
 * previously saved two-panel width with a degenerate single-panel value.
 * This is a mechanical no-op guard, not a filter: incomplete layouts are
 * silently dropped rather than partially persisted.
 */
export function saveKbPanelLayout(layout: PanelLayout): void {
  if (!(KB_DOC_PANEL_ID in layout)) return;
  try {
    localStorage.setItem(panelLayoutKey(), JSON.stringify(layout));
  } catch {
    /* non-fatal */
  }
}
