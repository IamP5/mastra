/**
 * BDD coverage for the onboarding wizard (ticket 18 §C): driven through the
 * real route table with a memory router, gated on `pdlc.onboarded`. Only the
 * network is mocked (MSW) — mirrors `KbPage.msw.test.tsx`'s precedent.
 */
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

function renderAt(initialEntry: string, onboarded: boolean) {
  localStorage.setItem('mastracode-projects', JSON.stringify([localProject]));
  localStorage.setItem('mastracode-active-project', localProject.id);
  window.__MASTRACODE_CONFIG__ = {
    pdlc: {
      repoRoot: '/repo',
      mounts: [{ path: '/repo', kind: 'stream' }],
      activeMount: '/repo',
      onboarded,
      appName: 'pdlc-studio',
    },
  };
  const router = createMemoryRouter(createAppRoutes(), { initialEntries: [initialEntry] });
  renderWithProviders(<RouterProvider router={router} />);
  return { router };
}

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

describe('onboarding gate', () => {
  it('never shows the wizard once onboarded:true', async () => {
    useChatHandlers();
    renderAt('/new', true);

    await waitFor(() => expect(screen.queryByText(/welcome to pdlc-studio/i)).not.toBeInTheDocument());
  });

  it('shows the wizard when pdlc is enabled and not onboarded', async () => {
    renderAt('/', false);
    expect(await screen.findByText(/welcome to pdlc-studio/i)).toBeInTheDocument();
    expect(screen.getByText(/step 1 of 3/i)).toBeInTheDocument();
  });

  it('skipping GitHub still completes the wizard and lands in chat', async () => {
    useChatHandlers();
    let completeCalled = false;
    server.use(
      http.post(`${TEST_BASE_URL}/web/pdlc/onboarding/complete`, () => {
        completeCalled = true;
        return HttpResponse.json({ ok: true });
      }),
    );

    const user = userEvent.setup();
    renderAt('/', false);

    // Screen 1 — Anthropic: skip.
    expect(await screen.findByText(/step 1 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /skip for now/i }));

    // Screen 2 — GitHub: skip without ever calling start (gh unreachable is fine, never spawned).
    expect(await screen.findByText(/step 2 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /skip for now/i }));

    // Screen 3 — demo/ready: finish.
    expect(await screen.findByText(/step 3 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /start chatting/i }));

    await waitFor(() => expect(completeCalled).toBe(true));
    await waitFor(() => expect(screen.queryByText(/welcome to pdlc-studio/i)).not.toBeInTheDocument());
  });
});
