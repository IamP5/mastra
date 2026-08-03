import { useState } from 'react';

import { useOverlays } from '../../lib/overlays';
import { Sidebar } from '../../Sidebar';
import { ChatLayout } from '../../ui';
import { KbSidePanel, PdlcSidebarSections, useKbPanel } from '../kb';
import { loadKbPanelLayout, saveKbPanelLayout } from '../kb/kb-panel-storage';
import { EmptyProjectState, useActiveProjectContext } from '../workspaces';
import { ChatHeader } from './components/ChatHeader';
import { ChatMessageList } from './components/ChatMessageList';
import { ComposerPanel } from './components/ComposerPanel';
import { useRouteThreadSync } from './hooks/useRouteThreadSync';

const threadComposerContainerClass = 'w-full px-3 md:px-5';
const threadComposerInnerClass = 'mx-auto w-full max-w-[80ch]';

export function ThreadPage() {
  const overlays = useOverlays();
  const { activeProject } = useActiveProjectContext();
  const { docPath } = useKbPanel();
  // Loaded once (useState initializer) — the persisted layout only matters
  // for the panel's initial size, not for subsequent renders.
  const [defaultPanelLayout] = useState(loadKbPanelLayout);

  return (
    <ChatLayout
      sidebar={<Sidebar sections={<PdlcSidebarSections />} />}
      header={<ChatHeader />}
      sidebarOpen={overlays.isOpen('sidebar')}
      onSidebarClose={() => overlays.close('sidebar')}
      content={
        activeProject ? <ThreadPageContent /> : <EmptyProjectState onOpenProjects={() => overlays.open('projects')} />
      }
      footer={activeProject ? <ThreadComposer /> : null}
      panel={docPath ? <KbSidePanel /> : undefined}
      defaultPanelLayout={defaultPanelLayout}
      onPanelLayoutChanged={saveKbPanelLayout}
    />
  );
}

function ThreadComposer() {
  return (
    <div className={threadComposerContainerClass}>
      <div className={threadComposerInnerClass} role="region" aria-label="Thread composer">
        <ComposerPanel />
      </div>
    </div>
  );
}

function ThreadPageContent() {
  useRouteThreadSync();

  return <ChatMessageList />;
}
