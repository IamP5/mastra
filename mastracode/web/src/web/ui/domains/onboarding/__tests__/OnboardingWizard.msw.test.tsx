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

/**
 * Live-status handler (ticket 18 review finding: the baked config value is
 * only the initial hint — `OnboardingGate` re-reads this endpoint). Defaults
 * to mirroring the baked `onboarded` value so every existing call site keeps
 * behaving the same; `liveOnboarded` lets a test diverge the two to prove the
 * live value — not the boot-time snapshot — wins.
 */
function useOnboardingStatusHandler(liveOnboarded: boolean) {
  server.use(
    http.get(`${TEST_BASE_URL}/web/pdlc/onboarding/status`, () => HttpResponse.json({ onboarded: liveOnboarded })),
  );
}

function renderAt(initialEntry: string, bakedOnboarded: boolean, liveOnboarded: boolean = bakedOnboarded) {
  localStorage.setItem('mastracode-projects', JSON.stringify([localProject]));
  localStorage.setItem('mastracode-active-project', localProject.id);
  window.__MASTRACODE_CONFIG__ = {
    pdlc: {
      repoRoot: '/repo',
      mounts: [{ path: '/repo', kind: 'stream' }],
      activeMount: '/repo',
      onboarded: bakedOnboarded,
      appName: 'pdlc-studio',
    },
  };
  useOnboardingStatusHandler(liveOnboarded);
  const router = createMemoryRouter(createAppRoutes(), { initialEntries: [initialEntry] });
  renderWithProviders(<RouterProvider router={router} />);
  return { router };
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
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

  it('prefills the composer with the pdlc-init kickoff message after finishing, without auto-sending', async () => {
    useChatHandlers();
    server.use(
      http.post(`${TEST_BASE_URL}/web/pdlc/onboarding/complete`, () => HttpResponse.json({ ok: true })),
    );

    const user = userEvent.setup();
    renderAt('/', false);

    expect(await screen.findByText(/step 1 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /skip for now/i }));
    expect(await screen.findByText(/step 2 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /skip for now/i }));
    expect(await screen.findByText(/step 3 of 3/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /start chatting/i }));

    const composer = await screen.findByRole('textbox', { name: /message/i });
    await waitFor(() => expect((composer as HTMLTextAreaElement).value).toMatch(/pdlc-init skill/i));
    // Prefilled, not sent: this is the draft-composer's OWN value — nothing
    // was submitted to the session, the PM still has to press send.
    expect(sessionStorage.getItem('pdlc-onboarding-init-draft')).toBeNull();
  });

  it('does not resurrect the wizard on a remount with a stale baked onboarded:false, once the live status reports true', async () => {
    useChatHandlers();
    // Simulates a second tab (or a refresh) that loaded index.html BEFORE
    // `complete` ran in the first tab: the injected config still says
    // `onboarded:false` (studio.json.onboarded at THIS process's boot time),
    // but the live status endpoint — reading the same file `complete` wrote
    // to — now reports `true`.
    renderAt('/new', false, true);

    await waitFor(() => expect(screen.queryByText(/welcome to pdlc-studio/i)).not.toBeInTheDocument());
  });
});
