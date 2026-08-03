/**
 * BDD coverage for the KB page (ticket 12): driven through the real route
 * table with a memory router and the full provider stack, gated on the
 * pdlc-studio runtime-config flag. Only the network is mocked (MSW).
 */
import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';

import { server } from '../../../../../../e2e/web-ui/msw-server';
import { renderWithProviders, TEST_BASE_URL } from '../../../../../../e2e/web-ui/render';
import type { Project } from '../../workspaces';
import { createAppRoutes } from '../../../router';

const API = `${TEST_BASE_URL}/api/agent-controller/code`;
const RESOURCE_ID = 'resource-local';
const SESSION = `${API}/sessions/${RESOURCE_ID}`;
const THREAD_ID = 'thread-test';

const localProject: Project = {
  id: 'project-local',
  name: 'Local',
  path: '/projects/local',
  resourceId: RESOURCE_ID,
  createdAt: 1,
};

function emptySse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start() {},
      cancel() {},
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function sessionState() {
  return {
    controllerId: 'code',
    resourceId: RESOURCE_ID,
    modeId: 'build',
    modelId: 'openai/gpt-4o-mini',
    threadId: THREAD_ID,
    settings: { yolo: false, thinkingLevel: 'medium', notifications: 'bell', smartEditing: true },
  };
}

function useChatHandlers() {
  server.use(
    http.get(`${TEST_BASE_URL}/auth/me`, () => new Response(null, { status: 404 })),
    // OnboardingGate re-reads live status (ticket 18 review finding) —
    // mirrors this suite's always-onboarded baked config.
    http.get(`${TEST_BASE_URL}/web/pdlc/onboarding/status`, () => HttpResponse.json({ onboarded: true })),
    http.post(`${API}/sessions`, () => HttpResponse.json({ controllerId: 'code', resourceId: RESOURCE_ID, threadId: THREAD_ID })),
    http.get(`${API}/modes`, () => HttpResponse.json({ modes: [{ id: 'build', label: 'Build' }] })),
    http.get(`${API}/models`, () => HttpResponse.json({ models: [] })),
    http.get(SESSION, () => HttpResponse.json(sessionState())),
    http.put(`${SESSION}/state`, () => HttpResponse.json(sessionState())),
    http.get(`${SESSION}/permissions`, () => HttpResponse.json({ categories: {}, tools: {} })),
    http.get(`${SESSION}/threads`, () => HttpResponse.json({ threads: [] })),
    http.get(`${SESSION}/threads/${THREAD_ID}/messages`, () => HttpResponse.json({ messages: [] })),
    http.get(`${SESSION}/stream`, () => emptySse()),
  );
}

function useKbHandlers() {
  server.use(
    http.get(`${TEST_BASE_URL}/web/kb/tree`, () =>
      HttpResponse.json({
        root: '/repo',
        entries: [
          { name: 'index.md', path: 'index.md', type: 'file' },
          {
            name: 'discovery',
            path: 'discovery',
            type: 'dir',
            children: [{ name: 'a.md', path: 'discovery/a.md', type: 'file' }],
          },
        ],
      }),
    ),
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

function renderKbAt(initialEntry: string) {
  localStorage.setItem('mastracode-projects', JSON.stringify([localProject]));
  localStorage.setItem('mastracode-active-project', localProject.id);
  window.__MASTRACODE_CONFIG__ = {
    pdlc: {
      repoRoot: '/repo',
      mounts: [{ path: '/repo', kind: 'stream' }],
      activeMount: '/repo',
      onboarded: true,
      appName: 'pdlc-studio',
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter(createAppRoutes(), { initialEntries: [initialEntry] });
  renderWithProviders(<RouterProvider router={router} />, client);
  return { router, client };
}

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

describe('KbPage', () => {
  it('given the pdlc flag is on, when visiting /kb/index.md, then the tree and doc render', async () => {
    useChatHandlers();
    useKbHandlers();
    renderKbAt('/kb/index.md');

    expect(await screen.findByText('index.md')).toBeInTheDocument();
    expect(screen.getByText('discovery')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'go to a' })).toBeInTheDocument();
  });

  it('given a relative internal link, when clicked, then the doc view swaps in-app', async () => {
    useChatHandlers();
    useKbHandlers();
    renderKbAt('/kb/index.md');

    const link = await screen.findByRole('link', { name: 'go to a' });
    expect(link).toHaveAttribute('data-internal-href', 'discovery/a.md');

    await userEvent.click(link);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Doc A' })).toBeInTheDocument());
  });

  it('given the pdlc flag is off, when visiting /kb, then it falls through to the draft-thread redirect', async () => {
    useChatHandlers();
    localStorage.setItem('mastracode-projects', JSON.stringify([localProject]));
    localStorage.setItem('mastracode-active-project', localProject.id);
    delete window.__MASTRACODE_CONFIG__;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const router = createMemoryRouter(createAppRoutes(), { initialEntries: ['/kb'] });
    renderWithProviders(<RouterProvider router={router} />, client);

    await waitFor(() => expect(router.state.location.pathname).toBe('/new'));
  });
});
