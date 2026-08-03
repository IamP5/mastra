/**
 * BDD coverage for the pdlc-studio product axis (ticket 15) on the projects
 * service: a client-side selection on the existing `Project` record, exactly
 * like `selectedWorktreePath` — no new store, no network. Named `.msw.test.tsx`
 * (jsdom project) purely to get a real `localStorage` + `window`; nothing here
 * actually hits the network.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { RuntimeConfig } from '../../../../runtime-config';
import type { Project } from '../projects';
import { loadProjects, saveProjects, selectedProductMount, selectProduct } from '../projects';

const REPO_ROOT = '/repo';
const PRODUCT_A = '/repo/products/a';
const PRODUCT_B = '/repo/products/b';

const REPO_PROJECT: Project = {
  id: 'project-repo',
  name: 'Repo',
  path: REPO_ROOT,
  resourceId: 'resource-repo',
  createdAt: 1,
};

function pdlcConfig(overrides: Partial<RuntimeConfig['pdlc']> = {}): RuntimeConfig {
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
      ...overrides,
    },
  };
}

afterEach(() => {
  localStorage.clear();
  delete window.__MASTRACODE_CONFIG__;
});

describe('selectProduct', () => {
  it('persists the selection and reloads it under the pdlc-prefixed storage key', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    saveProjects([REPO_PROJECT]);

    const updated = selectProduct(REPO_PROJECT, PRODUCT_A);
    expect(updated.selectedProductPath).toBe(PRODUCT_A);

    // Persisted under the distribution-scoped key ('pdlc-projects'), not the
    // stock 'mastracode-projects' key.
    expect(localStorage.getItem('mastracode-projects')).toBeNull();
    const raw = localStorage.getItem('pdlc-projects');
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw as string)).toEqual([expect.objectContaining({ selectedProductPath: PRODUCT_A })]);

    const reloaded = loadProjects().find(p => p.id === REPO_PROJECT.id);
    expect(reloaded?.selectedProductPath).toBe(PRODUCT_A);
  });
});

describe('selectedProductMount', () => {
  it('given no selection, falls back to activeMount', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig({ activeMount: PRODUCT_B });
    expect(selectedProductMount(REPO_PROJECT)).toBe(PRODUCT_B);
  });

  it('given a stale selection (mount no longer exists), falls back to activeMount', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig({ activeMount: REPO_ROOT });
    const stale: Project = { ...REPO_PROJECT, selectedProductPath: '/repo/products/removed' };
    expect(selectedProductMount(stale)).toBe(REPO_ROOT);
  });

  it('given a valid product selection, returns it', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    const selected: Project = { ...REPO_PROJECT, selectedProductPath: PRODUCT_A };
    expect(selectedProductMount(selected)).toBe(PRODUCT_A);
  });

  it('given the repo root is selected explicitly, returns the repo root', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig({ activeMount: PRODUCT_A });
    const selected: Project = { ...REPO_PROJECT, selectedProductPath: REPO_ROOT };
    expect(selectedProductMount(selected)).toBe(REPO_ROOT);
  });

  it('given pdlc is disabled, returns undefined', () => {
    expect(selectedProductMount(REPO_PROJECT)).toBeUndefined();
  });
});
