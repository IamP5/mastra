import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CHECKER_VERSION } from '../repo-template/pdlc/okf-check.mjs';
import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { parseManifest, readManifest, sha256File, writeManifest } from '../src/manifest.js';

const author = { name: 'PM Test', email: 'pm@example.com' };
const baseEnv = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-manifest-'));
  const scaffolded = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, 'payments'),
    },
    { author, env: baseEnv },
  );
  repoRoot = scaffolded.repoRoot;
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('parseManifest', () => {
  it('parses the fixed generated shape, including inline-map asset lines', () => {
    const text =
      'manifest_version: 1\n' +
      'dist_version: 0.1.0\n' +
      `checker_version: ${CHECKER_VERSION}\n` +
      'schema_version: 1\n' +
      'assets:\n' +
      '  - { path: .pdlc/okf-check.mjs, sha256: aaaa }\n' +
      '  - { path: .pdlc/pdlc-sync.mjs, sha256: bbbb }\n';

    const manifest = parseManifest(text);
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.distVersion).toBe('0.1.0');
    expect(manifest.checkerVersion).toBe(CHECKER_VERSION);
    expect(manifest.schemaVersion).toBe('1');
    expect(manifest.assets).toEqual([
      { path: '.pdlc/okf-check.mjs', sha256: 'aaaa' },
      { path: '.pdlc/pdlc-sync.mjs', sha256: 'bbbb' },
    ]);
  });

  // Review note (ticket 19 risk): parseYamlSubset cannot parse this shape —
  // a naive reuse would silently yield zero assets. This asserts the
  // dedicated parser actually extracts them.
  it('never yields zero assets for a real manifest', () => {
    const manifest = readManifest(repoRoot);
    expect(manifest.assets.length).toBeGreaterThan(0);
  });
});

describe('writeManifest / readManifest round-trip', () => {
  it('regenerated manifest sha256 matches the actual on-disk bytes', () => {
    writeManifest(repoRoot);
    const manifest = readManifest(repoRoot);
    for (const asset of manifest.assets) {
      const actual = sha256File(path.join(repoRoot, asset.path));
      expect(actual).toBe(asset.sha256);
    }
  });
});
