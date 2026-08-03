/**
 * BDD coverage for the pdlc-studio product switcher (ticket 15, G11).
 * Modeled on `ProjectSwitcher.msw.test.tsx`: the list is derived solely from
 * `RuntimeConfig.pdlc.mounts` (no fetch, no config file — acceptance 1);
 * selecting persists the selection on the project record and re-scopes
 * (query invalidation + navigation to `/new`); the component is absent from
 * the DOM entirely when stock (no `window.__MASTRACODE_CONFIG__`).
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';

import { renderWithProviders } from '../../../../../../../e2e/web-ui/render';
import type { RuntimeConfig } from '../../../../runtime-config';
import { ActiveProjectProvider } from '../../context/ActiveProjectProvider';
import { loadProjects } from '../../services/projects';
import type { Project } from '../../services/projects';
import { ProductSwitcher } from '../ProductSwitcher';

const REPO_ROOT = '/repo';
const PRODUCT_A = '/repo/products/a';
const PRODUCT_B = '/repo/products/b';

const repoProject: Project = {
  id: 'project-repo',
  name: 'Value Stream',
  path: REPO_ROOT,
  resourceId: 'resource-repo',
  createdAt: 1,
};

const otherLocalProject: Project = {
  id: 'project-other',
  name: 'Other',
  path: '/elsewhere',
  resourceId: 'resource-other',
  createdAt: 1,
};

function pdlcConfig(): RuntimeConfig {
  return {
    storagePrefix: 'pdlc',
    pdlc: {
      repoRoot: REPO_ROOT,
      mounts: [
        { path: REPO_ROOT, kind: 'stream' },
        { path: PRODUCT_A, kind: 'product' },
        { path: PRODUCT_B, kind: 'product' },
      ],
      activeMount: REPO_ROOT,
      onboarded: true,
      appName: 'pdlc-studio',
    },
  };
}

function seedProject(project: Project, key = 'pdlc') {
  localStorage.setItem(`${key}-projects`, JSON.stringify([project]));
  localStorage.setItem(`${key}-active-project`, project.id);
}

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

function renderSwitcher() {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <ActiveProjectProvider>
            <ProductSwitcher />
          </ActiveProjectProvider>
        ),
      },
      { path: '/new', element: <span>new route</span> },
    ],
    { initialEntries: ['/'] },
  );
  return renderWithProviders(<RouterProvider router={router} />);
}

describe('ProductSwitcher', () => {
  it('given pdlc is disabled, then nothing renders', () => {
    seedProject(repoProject, 'mastracode');
    renderSwitcher();

    expect(screen.queryByText('Product')).not.toBeInTheDocument();
  });

  it('given pdlc is enabled but the active project is not the repo-root project, then nothing renders', async () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    seedProject(otherLocalProject);
    renderSwitcher();

    await waitFor(() => expect(screen.queryByText('Product')).not.toBeInTheDocument());
  });

  it('given pdlc is enabled for the repo-root project, then the mount list derives solely from RuntimeConfig.pdlc.mounts', async () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    seedProject(repoProject);
    renderSwitcher();

    expect(await screen.findByText('Product')).toBeInTheDocument();
    expect(screen.getByTitle('⌂ Value Stream (all products)')).toBeInTheDocument();
    expect(screen.getByTitle('products/a')).toBeInTheDocument();
    expect(screen.getByTitle('products/b')).toBeInTheDocument();
  });

  it('given the root entry is active, when a product is selected, then it persists and re-scopes to /new', async () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    seedProject(repoProject);
    renderSwitcher();

    const productRow = await screen.findByTitle('products/a');
    await userEvent.click(productRow);

    await waitFor(() => expect(screen.getByText('new route')).toBeInTheDocument());
    expect(loadProjects()[0]?.selectedProductPath).toBe(PRODUCT_A);
  });
});
