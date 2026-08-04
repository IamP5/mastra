import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadKbPanelLayout, saveKbPanelLayout } from '../../domains/kb/kb-panel-storage';
import { ChatLayout } from '../ChatLayout';

// `packages/playground-ui`'s dist resolves `react-resizable-panels` through
// its OWN nested `node_modules` (pnpm), a physically different module
// instance than the one this package's `node_modules` resolves — mocking the
// bare `react-resizable-panels` specifier from here doesn't reach it, and the
// real `Group`/`Panel` crash with "Invalid hook call" under two React copies
// (the same dual-React-copies issue documented against playground-ui's
// `TooltipProvider`, see the ticket 12 commit 0f9276496a). Mock the three
// playground-ui resize modules `ChatLayout` imports directly instead, to a
// plain DOM passthrough that preserves the `data-group`/`data-panel`/
// `data-separator` markers this suite asserts on. `Panel` is re-exported from
// `resize/panel-group` (not imported bare from `react-resizable-panels`) so
// `ChatLayout` only ever touches playground-ui's module instance — mock it
// alongside `PanelGroup` here.
//
// `PanelGroup`'s mock fires `onLayoutChanged` on mount with `{'chat-main':
// 100}` — mirroring the real `react-resizable-panels` behavior verified in
// ticket 13's finding: the callback only reports currently-registered
// panels, so when `panel` is undefined only `chat-main` is mounted. This
// lets tests exercise the exact regression scenario (mount with no panel
// while a two-panel layout is persisted) without needing the real library
// under jsdom.
vi.mock('@mastra/playground-ui/resize/panel-group', () => ({
  PanelGroup: ({
    children,
    className,
    onLayoutChanged,
  }: {
    children?: ReactNode;
    className?: string;
    onLayoutChanged?: (layout: Record<string, number>) => void;
  }) => {
    useEffect(() => {
      onLayoutChanged?.({ 'chat-main': 100 });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div data-group="" className={className}>
        {children}
      </div>
    );
  },
  Panel: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div data-panel="" className={className}>
      {children}
    </div>
  ),
}));
vi.mock('@mastra/playground-ui/resize/collapsible-panel', () => ({
  CollapsiblePanel: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div data-panel="" className={className}>
      {children}
    </div>
  ),
}));
vi.mock('@mastra/playground-ui/resize/separator', () => ({
  PanelSeparator: () => <div data-separator="" />,
}));

function getBackdrop(container: HTMLElement) {
  const backdrop = container.querySelector('div[aria-hidden="true"]');
  expect(backdrop).not.toBeNull();
  return backdrop as HTMLDivElement;
}

describe('ChatLayout', () => {
  describe('given all slots are provided', () => {
    it('renders the sidebar, header, content, and footer slots', () => {
      render(
        <ChatLayout
          sidebar={<div>sidebar-slot</div>}
          header={<div>header-slot</div>}
          content={<div>content-slot</div>}
          footer={<div>footer-slot</div>}
        />,
      );

      expect(screen.getByText('sidebar-slot')).toBeInTheDocument();
      expect(screen.getByText('header-slot')).toBeInTheDocument();
      expect(screen.getByText('content-slot')).toBeInTheDocument();
      expect(screen.getByText('footer-slot')).toBeInTheDocument();
    });
  });

  describe('given header and footer are omitted', () => {
    it('still renders the required sidebar and content slots', () => {
      render(<ChatLayout sidebar={<div>sidebar-slot</div>} content={<div>content-slot</div>} />);

      expect(screen.getByText('sidebar-slot')).toBeInTheDocument();
      expect(screen.getByText('content-slot')).toBeInTheDocument();
      expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    });
  });

  describe('given the sidebar is open on mobile', () => {
    it('shows a backdrop that closes the sidebar on click', async () => {
      const onSidebarClose = vi.fn();
      const { container } = render(
        <ChatLayout sidebar={<div />} content={<div />} sidebarOpen onSidebarClose={onSidebarClose} />,
      );

      const backdrop = getBackdrop(container);
      expect(backdrop.className).toContain('opacity-100');

      await userEvent.click(backdrop);
      expect(onSidebarClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('given the sidebar is closed', () => {
    it('keeps the backdrop invisible and inert', () => {
      const { container } = render(<ChatLayout sidebar={<div />} content={<div />} />);

      const backdrop = getBackdrop(container);
      expect(backdrop.className).toContain('opacity-0');
      expect(backdrop.className).toContain('pointer-events-none');
    });
  });

  describe('given no panel is provided', () => {
    it('renders the chat-main panel without a separator or kb-doc panel (criterion 4: stock layout unchanged)', () => {
      const { container } = render(<ChatLayout sidebar={<div />} content={<div>content-slot</div>} />);

      expect(screen.getByText('content-slot')).toBeInTheDocument();
      expect(container.querySelector('[data-separator]')).toBeNull();
      // Only the chat-main Panel should be present, not the kb-doc CollapsiblePanel.
      expect(container.querySelectorAll('[data-panel]')).toHaveLength(1);
    });
  });

  describe('given a panel is provided', () => {
    it('renders the panel slot inside a resizable group with a separator', () => {
      render(
        <ChatLayout
          sidebar={<div>sidebar-slot</div>}
          content={<div>content-slot</div>}
          panel={<div>panel-slot</div>}
        />,
      );

      expect(screen.getByText('content-slot')).toBeInTheDocument();
      expect(screen.getByText('panel-slot')).toBeInTheDocument();
    });

    it('never remounts the main column when the panel toggles on and off (regression: review finding)', async () => {
      const mountSpy = vi.fn();
      const unmountSpy = vi.fn();

      function Probe() {
        const [value, setValue] = useState('');
        useEffect(() => {
          mountSpy();
          return unmountSpy;
        }, []);
        return <input aria-label="probe" value={value} onChange={e => setValue(e.target.value)} />;
      }

      const { rerender } = render(
        <ChatLayout sidebar={<div />} content={<Probe />} />,
      );

      expect(mountSpy).toHaveBeenCalledTimes(1);
      expect(unmountSpy).not.toHaveBeenCalled();

      const input = screen.getByLabelText('probe');
      await userEvent.type(input, 'hello');
      expect(input).toHaveValue('hello');

      // panel: undefined -> defined
      rerender(<ChatLayout sidebar={<div />} content={<Probe />} panel={<div>panel-slot</div>} />);
      expect(mountSpy).toHaveBeenCalledTimes(1);
      expect(unmountSpy).not.toHaveBeenCalled();
      expect(screen.getByLabelText('probe')).toHaveValue('hello');

      // panel: defined -> undefined
      rerender(<ChatLayout sidebar={<div />} content={<Probe />} />);
      expect(mountSpy).toHaveBeenCalledTimes(1);
      expect(unmountSpy).not.toHaveBeenCalled();
      expect(screen.getByLabelText('probe')).toHaveValue('hello');
    });

    it('calls onPanelLayoutChanged on mount with the layout PanelGroup reports', () => {
      const onPanelLayoutChanged = vi.fn();
      render(
        <ChatLayout
          sidebar={<div />}
          content={<div>content-slot</div>}
          panel={<div>panel-slot</div>}
          defaultPanelLayout={{ 'chat-main': 55, 'kb-doc-panel': 45 }}
          onPanelLayoutChanged={onPanelLayoutChanged}
        />,
      );

      expect(screen.getByText('panel-slot')).toBeInTheDocument();
      expect(onPanelLayoutChanged).toHaveBeenCalledWith({ 'chat-main': 100 });
    });
  });

  describe('given panel is undefined and a two-panel layout was previously persisted (regression: ticket 13)', () => {
    afterEach(() => {
      localStorage.clear();
      delete window.__MASTRACODE_CONFIG__;
    });

    it('does not clobber the persisted layout when onPanelLayoutChanged is wired to saveKbPanelLayout', () => {
      saveKbPanelLayout({ 'chat-main': 55, 'kb-doc-panel': 45 });

      render(
        <ChatLayout
          sidebar={<div />}
          content={<div>content-slot</div>}
          // `panel` is undefined — only `chat-main` is registered, exactly
          // the mount-with-panel-closed scenario from the finding.
          onPanelLayoutChanged={saveKbPanelLayout}
        />,
      );

      // The mocked PanelGroup fires onLayoutChanged({'chat-main': 100}) on
      // mount; saveKbPanelLayout's guard (kb-panel-storage.ts) must reject
      // it as incomplete, leaving the previously saved two-panel layout
      // intact instead of overwriting it with a degenerate one-key value.
      expect(loadKbPanelLayout()).toEqual({ 'chat-main': 55, 'kb-doc-panel': 45 });
    });
  });
});
