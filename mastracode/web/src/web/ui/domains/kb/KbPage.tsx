import { Txt } from '@mastra/playground-ui/components/Txt';
import { Link, useNavigate, useParams } from 'react-router';

import { useKbTree } from '../../../../shared/hooks/use-kb';
import type { KbTreeEntry } from '../../../../shared/api/types';
import { useOverlays } from '../../lib/overlays';
import { getRuntimeConfig } from '../../runtime-config';
import { Sidebar } from '../../Sidebar';
import { ChatLayout } from '../../ui';
import { ChatHeader } from '../chat/components/ChatHeader';
import { useActiveProjectContext } from '../workspaces/context/ActiveProjectProvider';
import { selectedProductMount } from '../workspaces/services/projects';
import { KbDocView } from './KbDocView';
import { PdlcSidebarSections } from './PdlcSidebarSections';

/**
 * Full-screen KB browser (ticket 12, G1/G2/G9): a tree nav column beside the
 * doc pane, mirroring `FactoryPageShell`'s frame (`ChatLayout` + `Sidebar` +
 * `ChatHeader`). Reachable only when `isPdlcEnabled()` (gated in
 * `router.tsx`/`Sidebar.tsx`) — the routes it calls only exist behind the
 * pdlc-studio fold, so this page assumes they're present. The doc pane itself
 * is `KbDocView` (extracted in ticket 13 so the split-workbench panel can
 * reuse it); this page navigates by pushing a new `/kb/*` route.
 *
 * The active mount (ticket 15, G11) mirrors `ProductSwitcher.tsx`'s own
 * derivation — `selectedProductMount(activeProject) ?? pdlc.activeMount` —
 * so the browser follows whichever product is currently selected instead of
 * always showing the boot-time default mount.
 */
export function KbPage() {
  const overlays = useOverlays();
  const navigate = useNavigate();
  const params = useParams();
  const docPath = params['*'] || undefined;
  const { activeProject } = useActiveProjectContext();
  const pdlc = getRuntimeConfig().pdlc;
  const mount = (activeProject ? selectedProductMount(activeProject) : undefined) ?? pdlc?.activeMount;

  const tree = useKbTree(mount);

  return (
    <ChatLayout
      sidebar={<Sidebar sections={<PdlcSidebarSections />} />}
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
            <KbDocView docPath={docPath} mount={mount} onNavigate={resolved => navigate(`/kb/${resolved}`)} />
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
