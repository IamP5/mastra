import { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';

import { getRuntimeConfig, isPdlcEnabled } from '../../runtime-config';
import { useActiveProjectContext } from '../workspaces/context/ActiveProjectProvider';
import { selectedProductMount } from '../workspaces/services/projects';
import { resolveInternalKbLink } from './kb-links';

/**
 * Split-workbench panel state (ticket 13): which KB doc, if any, is open
 * beside the chat, plus the cite-to-open handler chat citations wire into
 * `Markdown`'s `onInternalLink`.
 *
 * Mounted once in `Chat.tsx` so it survives thread navigation (the panel
 * shouldn't close just because the URL changed) and covers `KbPage` too
 * (it lives under the same pathless `<Chat/>` layout route).
 */
export interface KbPanelApi {
  /** Mount-relative path of the doc currently open in the panel, or `null`. */
  docPath: string | null;
  openDoc: (path: string) => void;
  close: () => void;
  /**
   * Wired to a chat message's `Markdown onInternalLink`. `undefined` when the
   * pdlc-studio fold is off — passing a defined-but-no-op handler would still
   * make `Markdown` `preventDefault()` every relative-.md-link click, killing
   * normal anchor behavior in stock chat (see `Markdown.tsx`'s `onClick`).
   */
  onCite: ((href: string) => void) | undefined;
  /**
   * The currently-selected product's absolute mount path (ticket 15, G11) —
   * derived the same way `ProductSwitcher` does, so cite-to-open resolves
   * against whichever product is active, not always the boot-time default.
   * `undefined` when the pdlc-studio fold is off.
   */
  mount: string | undefined;
}

/**
 * Inert default (no-ops, `docPath: null`, `onCite: undefined`) so components
 * that call `useKbPanel()` in a provider-less test render harmlessly instead
 * of throwing — this is UI convenience state, not something callers must be
 * forced to set up a provider for.
 */
const defaultApi: KbPanelApi = {
  docPath: null,
  openDoc: () => undefined,
  close: () => undefined,
  onCite: undefined,
  mount: undefined,
};

const KbPanelContext = createContext<KbPanelApi>(defaultApi);

export function KbPanelProvider({ children }: { children: ReactNode }) {
  const [docPath, setDocPath] = useState<string | null>(null);
  const { activeProject } = useActiveProjectContext();

  const openDoc = (path: string) => setDocPath(path);
  const close = () => setDocPath(null);
  // Chat citations resolve against the mount root: '' as the "current doc
  // path" makes kb-links.ts's posixJoin treat `href` as already
  // mount-relative (see kb-links.test.ts).
  const onCite = isPdlcEnabled()
    ? (href: string) => {
        const resolved = resolveInternalKbLink('', href);
        if (resolved) openDoc(resolved);
      }
    : undefined;
  // Mirrors ProductSwitcher.tsx:40 — the selected product's mount, falling
  // back to the boot-time default; `undefined` when pdlc is off.
  const pdlc = getRuntimeConfig().pdlc;
  const mount = isPdlcEnabled()
    ? ((activeProject ? selectedProductMount(activeProject) : undefined) ?? pdlc?.activeMount)
    : undefined;

  const value: KbPanelApi = { docPath, openDoc, close, onCite, mount };

  return <KbPanelContext.Provider value={value}>{children}</KbPanelContext.Provider>;
}

export function useKbPanel(): KbPanelApi {
  return useContext(KbPanelContext);
}
