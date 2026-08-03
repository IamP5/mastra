import type { ReactNode } from 'react';
import { Outlet, useLocation } from 'react-router';

import { OverlaysProvider } from '../../lib/overlays';
import { KbPanelProvider } from '../kb';
import { ActiveProjectProvider } from '../workspaces';
import { ChatOverlays } from './components/ChatOverlays';
import { ChatCommandsProvider } from './context/ChatCommandsProvider';
import { ChatSessionProvider } from './context/ChatSessionProvider';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';

/**
 * Shared chat app providers. Route leaves render their own pages so `/new` is a
 * real page boundary instead of a branch inside the thread transcript.
 *
 * `KbPanelProvider` (ticket 13) lives here — not inside `ThreadPage` — so the
 * split-workbench panel's open-doc state survives navigating between threads,
 * and so `KbPage` (mounted under this same pathless layout route) shares it too.
 */
export default function Chat() {
  return (
    <ActiveProjectProvider>
      <ChatSessionRouteProvider>
        <OverlaysProvider>
          <ChatCommandsProvider>
            <KbPanelProvider>
              <ChatShell />
            </KbPanelProvider>
          </ChatCommandsProvider>
        </OverlaysProvider>
      </ChatSessionRouteProvider>
    </ActiveProjectProvider>
  );
}

function ChatSessionRouteProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const userScoped = pathname.startsWith('/user/threads/');
  const threadId = userScoped
    ? decodeURIComponent(pathname.slice('/user/threads/'.length))
    : pathname.startsWith('/threads/')
      ? decodeURIComponent(pathname.slice('/threads/'.length))
      : undefined;

  return (
    <ChatSessionProvider threadId={threadId} userScoped={userScoped}>
      {children}
    </ChatSessionProvider>
  );
}

function ChatShell() {
  useGlobalShortcuts();

  return (
    <>
      <Outlet />
      <ChatOverlays />
    </>
  );
}
