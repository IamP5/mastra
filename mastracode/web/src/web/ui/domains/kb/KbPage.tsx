import { Txt } from '@mastra/playground-ui/components/Txt';
import { Link, useNavigate, useParams } from 'react-router';

import { useKbFile, useKbTree } from '../../../../shared/hooks/use-kb';
import type { KbTreeEntry } from '../../../../shared/api/types';
import { useOverlays } from '../../lib/overlays';
import { Sidebar } from '../../Sidebar';
import { ChatLayout, Markdown } from '../../ui';
import { ChatHeader } from '../chat/components/ChatHeader';
import { resolveInternalKbLink } from './kb-links';

/**
 * Full-screen KB browser (ticket 12, G1/G2/G9): a tree nav column beside the
 * doc pane, mirroring `FactoryPageShell`'s frame (`ChatLayout` + `Sidebar` +
 * `ChatHeader`). Reachable only when `isPdlcEnabled()` (gated in
 * `router.tsx`/`Sidebar.tsx`) — the routes it calls only exist behind the
 * pdlc-studio fold, so this page assumes they're present.
 */
export function KbPage() {
  const overlays = useOverlays();
  const navigate = useNavigate();
  const params = useParams();
  const docPath = params['*'] || undefined;

  const tree = useKbTree();
  const file = useKbFile(docPath);

  const handleInternalLink = (href: string) => {
    if (!docPath) return;
    const resolved = resolveInternalKbLink(docPath, href);
    // Markdown's isRelativeDocLink already restricts data-internal-href to
    // relative .md targets, so this only fires for a link this handler can't
    // resolve to a KB doc path (e.g. resolveInternalKbLink rejects it) —
    // defensive no-op, nothing left to intercept.
    if (!resolved) return;
    navigate(`/kb/${resolved}`);
  };

  return (
    <ChatLayout
      sidebar={<Sidebar />}
      header={<ChatHeader />}
      sidebarOpen={overlays.isOpen('sidebar')}
      onSidebarClose={() => overlays.close('sidebar')}
      content={
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav
            aria-label="Knowledge base"
            className="w-56 shrink-0 overflow-y-auto border-r border-border1 px-3 py-4"
          >
            {tree.isPending ? (
              <Txt as="p" variant="ui-sm" className="text-icon3">
                Loading…
              </Txt>
            ) : tree.isError ? (
              <Txt as="p" variant="ui-sm" className="text-error">
                Failed to load the knowledge base.
              </Txt>
            ) : (
              <KbTreeList entries={tree.data?.entries ?? []} activePath={docPath} />
            )}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto px-6 py-6">
            {!docPath ? (
              <Txt as="p" variant="ui-sm" className="text-icon3">
                Select a document from the tree.
              </Txt>
            ) : file.isPending ? (
              <Txt as="p" variant="ui-sm" className="text-icon3">
                Loading…
              </Txt>
            ) : file.isError ? (
              <Txt as="p" variant="ui-sm" className="text-error">
                Failed to load this document.
              </Txt>
            ) : (
              <Markdown onInternalLink={handleInternalLink}>{file.data?.content ?? ''}</Markdown>
            )}
          </div>
        </div>
      }
      footer={null}
    />
  );
}

function KbTreeList({ entries, activePath }: { entries: KbTreeEntry[]; activePath: string | undefined }) {
  if (entries.length === 0) {
    return (
      <Txt as="p" variant="ui-sm" className="text-icon3">
        No documents yet.
      </Txt>
    );
  }

  return (
    <ul className="m-0 list-none p-0">
      {entries.map(entry => (
        <li key={entry.path} className="my-0.5">
          {entry.type === 'dir' ? (
            <>
              <Txt as="p" variant="ui-sm" className="mt-2 text-icon3">
                {entry.name}
              </Txt>
              <ul className="m-0 list-none border-l border-border1 pl-3">
                <KbTreeList entries={entry.children ?? []} activePath={activePath} />
              </ul>
            </>
          ) : (
            <Link
              to={`/kb/${entry.path}`}
              className={`block truncate rounded px-1.5 py-1 text-ui-sm no-underline hover:bg-surface2 ${
                activePath === entry.path ? 'bg-surface2 text-icon6' : 'text-icon4'
              }`}
            >
              {entry.name}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
