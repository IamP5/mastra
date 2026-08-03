/**
 * BDD coverage for the split-workbench panel body (ticket 13, criteria 1+3).
 *
 * Uses a BARE `QueryClientProvider` + `ApiConfigProvider` wrapper instead of
 * `renderWithProviders` / playground-ui's `TooltipProvider` — the sandbox has
 * a documented dual-React-copies crash through that provider (ticket 12's
 * commit 0f9276496a); `KbSidePanel`'s `Button`/`Txt`/`KbDocView` don't need
 * Tooltip context, so this suite avoids the crash entirely instead of
 * "fixing" the environment.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement, ReactNode } from 'react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { server } from '../../../../../../e2e/web-ui/msw-server';
import { TEST_BASE_URL } from '../../../../../../e2e/web-ui/render';
import { ApiConfigProvider } from '../../../../../shared/api/config';
import { ActiveProjectProvider } from '../../workspaces/context/ActiveProjectProvider';
import { KbSidePanel } from '../KbSidePanel';
import { KbPanelProvider, useKbPanel } from '../kb-panel-context';

// `KbPanelProvider` derives the active mount (ticket 15, G11) via
// `useActiveProjectContext()`, so — like production (`Chat.tsx` nests it
// inside `ActiveProjectProvider`) — this suite's wrapper must too. Still a
// BARE `QueryClientProvider` + `ApiConfigProvider` rather than
// `renderWithProviders` / playground-ui's `TooltipProvider`: the sandbox has
// a documented dual-React-copies crash through that provider (ticket 12's
// commit 0f9276496a), and neither `ActiveProjectProvider` nor
// `KbSidePanel`'s `Button`/`Txt`/`KbDocView` need Tooltip context.
function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ApiConfigProvider baseUrl={TEST_BASE_URL}>
        <ActiveProjectProvider>{children}</ActiveProjectProvider>
      </ApiConfigProvider>
    </QueryClientProvider>
  );
}

function renderPanel(ui: ReactElement) {
  return render(<Wrapper>{ui}</Wrapper>);
}

/** Opens `docPath` on mount via the real provider, so the panel body is driven through `useKbPanel()`. */
function OpenOnMount({ docPath }: { docPath: string }) {
  const { openDoc } = useKbPanel();
  useEffect(() => {
    openDoc(docPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);
  return <KbSidePanel />;
}

function useKbFileHandlers() {
  server.use(
    http.get(`${TEST_BASE_URL}/web/kb/file`, ({ request }) => {
      const path = new URL(request.url).searchParams.get('path');
      if (path === 'index.md') {
        return HttpResponse.json({
          path: 'index.md',
          content: '[go to a](discovery/a.md)',
          mtime: '2026-01-01T00:00:00.000Z',
        });
      }
      if (path === 'discovery/a.md') {
        return HttpResponse.json({ path: 'discovery/a.md', content: '# Doc A', mtime: '2026-01-01T00:00:00.000Z' });
      }
      return HttpResponse.json({ error: 'not found' }, { status: 404 });
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('KbSidePanel', () => {
  it('renders the open document', async () => {
    useKbFileHandlers();
    renderPanel(
      <KbPanelProvider>
        <OpenOnMount docPath="index.md" />
      </KbPanelProvider>,
    );

    expect(screen.getByText('index.md')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'go to a' })).toBeInTheDocument();
  });

  it('given an internal .md link, when clicked, then the panel swaps to the linked doc without navigating away', async () => {
    useKbFileHandlers();
    renderPanel(
      <KbPanelProvider>
        <OpenOnMount docPath="index.md" />
      </KbPanelProvider>,
    );

    const link = await screen.findByRole('link', { name: 'go to a' });
    expect(link).toHaveAttribute('data-internal-href', 'discovery/a.md');

    await userEvent.click(link);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Doc A' })).toBeInTheDocument());
    expect(screen.getByText('discovery/a.md')).toBeInTheDocument();
  });

  it('fires close when the close button is clicked', async () => {
    useKbFileHandlers();
    const CloseSpy = () => {
      const { close } = useKbPanel();
      return (
        <button type="button" data-testid="external-close-spy" onClick={close}>
          spy
        </button>
      );
    };

    renderPanel(
      <KbPanelProvider>
        <CloseSpy />
        <OpenOnMount docPath="index.md" />
      </KbPanelProvider>,
    );

    await screen.findByText('index.md');

    await userEvent.click(screen.getByRole('button', { name: 'Close document panel' }));

    await waitFor(() => expect(screen.getByText('Knowledge base')).toBeInTheDocument());
    expect(screen.getByText('Select a document from the tree.')).toBeInTheDocument();
  });
});
