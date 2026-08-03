import type { ReactNode } from 'react';
import { Panel } from 'react-resizable-panels';
import { CollapsiblePanel } from '@mastra/playground-ui/resize/collapsible-panel';
import { PanelGroup } from '@mastra/playground-ui/resize/panel-group';
import { PanelSeparator } from '@mastra/playground-ui/resize/separator';

import type { PanelLayout } from '../domains/kb/kb-panel-storage';

type ChatLayoutProps = {
  sidebar: ReactNode;
  /** Optional bar above the chat content (e.g. mobile sidebar toggle). */
  header?: ReactNode;
  content: ReactNode;
  /** Optional pinned region below the chat content (e.g. composer). */
  footer?: ReactNode;
  /** Mobile-only: whether the sidebar overlay is open (controls the backdrop). */
  sidebarOpen?: boolean;
  onSidebarClose?: () => void;
  /**
   * Optional side panel (ticket 13: the KB doc view opened by cite-to-open).
   * When omitted, the middle column renders exactly as before (criterion 4).
   * When present, the middle column and the panel sit inside a resizable
   * `PanelGroup` so the panel can be dragged and collapsed.
   */
  panel?: ReactNode;
  /** Initial `react-resizable-panels` layout (panel id -> flex size), e.g. from `kb-panel-storage`. */
  defaultPanelLayout?: PanelLayout;
  /** Fired on every layout change (drag, collapse/expand) — callers persist it. */
  onPanelLayoutChanged?: (layout: PanelLayout) => void;
};

/**
 * Pure slot-based layout primitive for the chat page. Owns the responsive
 * frame: sidebar column, mobile backdrop, header bar, scrollable content
 * region, and pinned footer. No domain hooks — callers fill the slots.
 */
export function ChatLayout({
  sidebar,
  header,
  content,
  footer,
  sidebarOpen = false,
  onSidebarClose,
  panel,
  defaultPanelLayout,
  onPanelLayoutChanged,
}: ChatLayoutProps) {
  const backdropVisibilityClass = sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0';

  const mainColumn = (
    <>
      {header}
      <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden">
        {content}
        {footer}
      </div>
    </>
  );

  return (
    <div className="relative z-1 flex h-screen gap-3 overflow-y-scroll bg-surface1 pb-3 pl-3 pt-3 md:gap-4 md:pb-4 md:pl-4 md:pt-4">
      <aside className="overflow-y-scroll md:relative md:z-40 md:block md:h-full md:w-64 md:shrink-0 md:rounded-lg md:border md:border-border1 md:bg-surface2 md:shadow-sm">
        {sidebar}
      </aside>

      <div
        className={`fixed inset-0 z-30 bg-black/50 transition-opacity duration-200 md:hidden ${backdropVisibilityClass}`}
        onClick={onSidebarClose}
        aria-hidden="true"
      />

      {panel === undefined ? (
        <div className="relative z-1 flex h-full min-w-0 flex-1 flex-col overflow-y-scroll">{mainColumn}</div>
      ) : (
        <PanelGroup
          orientation="horizontal"
          className="relative z-1 h-full min-w-0 flex-1"
          defaultLayout={defaultPanelLayout}
          onLayoutChanged={onPanelLayoutChanged}
        >
          <Panel id="chat-main" minSize={360} className="flex h-full min-w-0 flex-col overflow-y-scroll">
            {mainColumn}
          </Panel>
          <PanelSeparator />
          <CollapsiblePanel
            direction="right"
            id="kb-doc-panel"
            minSize={280}
            maxSize="60%"
            defaultSize="40%"
            collapsedSize={48}
            collapsible
          >
            {panel}
          </CollapsiblePanel>
        </PanelGroup>
      )}
    </div>
  );
}
