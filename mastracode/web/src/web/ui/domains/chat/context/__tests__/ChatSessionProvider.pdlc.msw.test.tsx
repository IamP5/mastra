/**
 * BDD coverage for the pdlc-studio product axis (ticket 15) on
 * `ChatSessionProvider`: a product session must carry
 * `readOnlyPaths: [repoRoot]` in its `setState` call so the SDK's readable
 * set (basePath ∪ allowedPaths ∪ readOnlyPaths, ticket 01) still covers
 * repo-wide reads; a root session needs no extra read access. Mirrors the
 * exact computation in `src/web/pdlc-fold.ts` (`initialState.readOnlyPaths`).
 */
import type { AgentControllerSessionState } from '@mastra/client-js';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { server } from '../../../../../../../e2e/web-ui/msw-server';
import { renderWithProviders, TEST_BASE_URL } from '../../../../../../../e2e/web-ui/render';
import type { RuntimeConfig } from '../../../../runtime-config';
import type { Project } from '../../../workspaces';
import { ActiveProjectProvider } from '../../../workspaces';
import { ChatSessionProvider } from '../ChatSessionProvider';
import { useChatConnection } from '../useChatConnection';

const API = `${TEST_BASE_URL}/api/agent-controller/code`;
const RESOURCE_ID = 'resource-repo';
const SESSION = `${API}/sessions/${RESOURCE_ID}`;
const THREAD_ID = 'thread-test';
const REPO_ROOT = '/repo';
const PRODUCT_A = '/repo/products/a';

const repoProject: Project = {
  id: 'project-repo',
  name: 'Repo',
  path: REPO_ROOT,
  resourceId: RESOURCE_ID,
  createdAt: 1,
};

function pdlcConfig(activeMount = REPO_ROOT): RuntimeConfig {
  return {
    storagePrefix: 'pdlc',
    pdlc: {
      repoRoot: REPO_ROOT,
      mounts: [
        { path: REPO_ROOT, kind: 'stream' },
        { path: PRODUCT_A, kind: 'product' },
      ],
      activeMount,
      onboarded: true,
      appName: 'pdlc-studio',
    },
  };
}

function sessionState(): AgentControllerSessionState {
  return {
    controllerId: 'code',
    resourceId: RESOURCE_ID,
    modeId: 'build',
    modelId: 'openai/gpt-4o-mini',
    threadId: THREAD_ID,
    settings: { yolo: false, thinkingLevel: 'medium', notifications: 'bell', smartEditing: true },
  };
}

function sse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start() {},
      cancel() {},
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function useHandlers(requests: string[]) {
  server.use(
    http.post(`${API}/sessions`, () =>
      HttpResponse.json({ controllerId: 'code', resourceId: RESOURCE_ID, threadId: THREAD_ID }),
    ),
    http.get(`${API}/modes`, () => HttpResponse.json({ modes: [{ id: 'build', name: 'Build' }] })),
    http.get(`${API}/models`, () => HttpResponse.json({ models: [] })),
    http.get(SESSION, () => HttpResponse.json(sessionState())),
    http.put(`${SESSION}/state`, async ({ request }) => {
      requests.push(`setState:${JSON.stringify(await request.json())}`);
      return HttpResponse.json(sessionState());
    }),
    http.get(`${SESSION}/permissions`, () => HttpResponse.json({ categories: {}, tools: {} })),
    http.get(`${SESSION}/threads`, () => HttpResponse.json({ threads: [] })),
    http.get(`${SESSION}/threads/${THREAD_ID}/messages`, () => HttpResponse.json({ messages: [] })),
    http.get(`${SESSION}/stream`, () => sse()),
  );
}

function Probe() {
  const { status } = useChatConnection();
  return <span data-testid="status">{status}</span>;
}

function renderProbe() {
  return renderWithProviders(
    <ActiveProjectProvider>
      <ChatSessionProvider>
        <Probe />
      </ChatSessionProvider>
    </ActiveProjectProvider>,
  );
}

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

describe('ChatSessionProvider — pdlc product axis', () => {
  it('a product-mount session carries readOnlyPaths: [repoRoot]', async () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    const requests: string[] = [];
    useHandlers(requests);
    localStorage.setItem('pdlc-projects', JSON.stringify([{ ...repoProject, selectedProductPath: PRODUCT_A }]));
    localStorage.setItem('pdlc-active-project', repoProject.id);
    renderProbe();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(requests).toContain(`setState:{"state":{"projectPath":"${PRODUCT_A}","readOnlyPaths":["${REPO_ROOT}"]}}`);
  });

  it('a root selection carries readOnlyPaths: []', async () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig(PRODUCT_A);
    const requests: string[] = [];
    useHandlers(requests);
    localStorage.setItem('pdlc-projects', JSON.stringify([{ ...repoProject, selectedProductPath: REPO_ROOT }]));
    localStorage.setItem('pdlc-active-project', repoProject.id);
    renderProbe();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(requests).toContain(`setState:{"state":{"projectPath":"${REPO_ROOT}","readOnlyPaths":[]}}`);
  });

  it('stock (no pdlc config) sends no readOnlyPaths at all', async () => {
    const requests: string[] = [];
    useHandlers(requests);
    localStorage.setItem('mastracode-projects', JSON.stringify([repoProject]));
    localStorage.setItem('mastracode-active-project', repoProject.id);
    renderProbe();

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(requests).toContain(`setState:{"state":{"projectPath":"${REPO_ROOT}"}}`);
  });
});
