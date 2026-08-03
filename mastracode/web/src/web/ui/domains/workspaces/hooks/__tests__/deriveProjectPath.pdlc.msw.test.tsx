/**
 * BDD coverage for the pdlc-studio product axis (ticket 15) on
 * `deriveProjectPath` — the single choke point ChatSessionProvider scope,
 * thread tags, and query invalidation all flow through. Stock behavior
 * (no `window.__MASTRACODE_CONFIG__`) must stay byte-identical; that case is
 * covered without setting the flag at all, matching the existing stock
 * suite in `useWorkspaces.msw.test.tsx`.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { RuntimeConfig } from '../../../../runtime-config';
import type { Project } from '../../services/projects';
import { deriveProjectPath } from '../useWorkspaces';

const REPO_ROOT = '/repo';
const PRODUCT_A = '/repo/products/a';

const repoProject: Project = {
  id: 'project-repo',
  name: 'Repo',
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

const githubProject: Project = {
  id: 'project-gh',
  name: 'Gh',
  source: 'github',
  githubProjectId: 'gh-1',
  resourceId: 'resource-gh',
  worktrees: [{ branch: 'feat', worktreePath: '/sandbox/feat', baseBranch: 'main' }],
  selectedWorktreePath: '/sandbox/feat',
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

afterEach(() => {
  delete window.__MASTRACODE_CONFIG__;
});

describe('deriveProjectPath — stock (no pdlc config)', () => {
  it('local project resolves to its path unchanged', () => {
    expect(deriveProjectPath(repoProject)).toBe(REPO_ROOT);
  });
});

describe('deriveProjectPath — pdlc product axis', () => {
  it('the repo-root project with a product selection resolves to the mount', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    expect(deriveProjectPath({ ...repoProject, selectedProductPath: PRODUCT_A })).toBe(PRODUCT_A);
  });

  it('the repo-root project with a root selection resolves to the repo root', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig(PRODUCT_A);
    expect(deriveProjectPath({ ...repoProject, selectedProductPath: REPO_ROOT })).toBe(REPO_ROOT);
  });

  it('the repo-root project with no selection falls back to activeMount', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig(PRODUCT_A);
    expect(deriveProjectPath(repoProject)).toBe(PRODUCT_A);
  });

  it('a different local project is unaffected', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    expect(deriveProjectPath(otherLocalProject)).toBe('/elsewhere');
  });

  it('a github project is unaffected', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    expect(deriveProjectPath(githubProject)).toBe('/sandbox/feat');
  });

  it('tolerates a trailing slash on the project path', () => {
    window.__MASTRACODE_CONFIG__ = pdlcConfig();
    expect(deriveProjectPath({ ...repoProject, path: `${REPO_ROOT}/`, selectedProductPath: PRODUCT_A })).toBe(
      PRODUCT_A,
    );
  });
});
