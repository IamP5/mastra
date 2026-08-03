import { Txt } from '@mastra/playground-ui/components/Txt';

import { useKbFile } from '../../../../shared/hooks/use-kb';
import { Markdown } from '../../ui';
import { resolveInternalKbLink } from './kb-links';

/**
 * The KB doc pane (ticket 12's `KbPage` right-hand column, extracted for
 * ticket 13 so the split-workbench panel — `KbSidePanel` — can reuse it
 * without duplicating the fetch/pending/error/internal-link plumbing).
 * `onNavigate` receives the resolved mount-relative path of a clicked
 * internal `.md` link; callers decide what "navigate" means (route push in
 * `KbPage`, panel state update in `KbSidePanel`).
 *
 * `mount` (ticket 15, G11) is the currently-selected product's absolute
 * mount path — callers derive it the same way `ProductSwitcher` does and
 * pass it straight through so cite-to-open resolves against the active
 * product, not always the boot-time default.
 */
export function KbDocView({
  docPath,
  mount,
  onNavigate,
}: {
  docPath: string | undefined;
  mount?: string;
  onNavigate: (path: string) => void;
}) {
  const file = useKbFile(mount, docPath);

  const handleInternalLink = (href: string) => {
    if (!docPath) return;
    const resolved = resolveInternalKbLink(docPath, href);
    // Markdown's isRelativeDocLink already restricts data-internal-href to
    // relative .md targets, so this only fires for a link this handler can't
    // resolve to a KB doc path (e.g. resolveInternalKbLink rejects it) —
    // defensive no-op, nothing left to intercept.
    if (!resolved) return;
    onNavigate(resolved);
  };

  if (!docPath) {
    return (
      <Txt as="p" variant="ui-sm" className="text-icon3">
        Select a document from the tree.
      </Txt>
    );
  }
  if (file.isPending) {
    return (
      <Txt as="p" variant="ui-sm" className="text-icon3">
        Loading…
      </Txt>
    );
  }
  if (file.isError) {
    return (
      <Txt as="p" variant="ui-sm" className="text-error">
        Failed to load this document.
      </Txt>
    );
  }
  return <Markdown onInternalLink={handleInternalLink}>{file.data?.content ?? ''}</Markdown>;
}
