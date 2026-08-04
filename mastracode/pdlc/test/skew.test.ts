// skew.test.ts — ticket 19: the version-skew matrix. Scaffolds a real repo
// (so the repo's committed .pdlc/schema/types.yaml + okf-check.mjs are the
// actual bundled copies) then mutates exactly the field under test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { assessSkew, bundledCheckerVersion, bundledSchemaVersion, compareSemver } from '../src/skew.js';

const author = { name: 'PM Test', email: 'pm@example.com' };
const baseEnv = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

let workDir: string;
let repoRoot: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-skew-'));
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

function typesYamlPath(): string {
  return path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
}

function okfCheckPath(): string {
  return path.join(repoRoot, '.pdlc', 'okf-check.mjs');
}

const baseArgs = () => ({
  repoRoot,
  appVersion: '0.1.0',
  bundledSchemaVersion: bundledSchemaVersion(),
  bundledCheckerVersion: bundledCheckerVersion(),
});

describe('compareSemver', () => {
  it('orders major/minor/patch', () => {
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.0.0', '1.0.1')).toBe(-1);
    expect(compareSemver('1.1.0', '1.0.9')).toBe(1);
    expect(compareSemver('2.0.0', '1.9.9')).toBe(1);
  });
});

describe('assessSkew', () => {
  it('matching versions everywhere -> ok', () => {
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('ok');
  });

  it('repo min_app newer than app version -> read-only', () => {
    const raw = fs.readFileSync(typesYamlPath(), 'utf8');
    fs.writeFileSync(typesYamlPath(), raw.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('read-only');
    expect(result.reason).toMatch(/newer pdlc-studio|newer/i);
  });

  it('undefined app version -> min_app comparison skipped, schema checks still apply', () => {
    const raw = fs.readFileSync(typesYamlPath(), 'utf8');
    fs.writeFileSync(typesYamlPath(), raw.replace(/^min_app: .*$/m, 'min_app: "99.0.0"'));
    // min_app alone must not lock the repo when the app version is unknown...
    expect(assessSkew({ ...baseArgs(), appVersion: undefined }).mode).toBe('ok');
    // ...but a newer repo schema still does.
    const bumped = fs.readFileSync(typesYamlPath(), 'utf8').replace(/^schema_version: .*$/m, 'schema_version: 99');
    fs.writeFileSync(typesYamlPath(), bumped);
    expect(assessSkew({ ...baseArgs(), appVersion: undefined }).mode).toBe('read-only');
  });

  it('repo schema newer than bundled -> read-only', () => {
    const raw = fs.readFileSync(typesYamlPath(), 'utf8');
    fs.writeFileSync(typesYamlPath(), raw.replace(/^schema_version: .*$/m, 'schema_version: 999'));
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('read-only');
    expect(result.reason).toMatch(/newer schema/i);
  });

  it('unreadable/unparseable types.yaml -> read-only (unknown treated as newer)', () => {
    fs.rmSync(typesYamlPath());
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('read-only');
  });

  it('malformed types.yaml (missing min_app) -> read-only', () => {
    fs.writeFileSync(typesYamlPath(), 'schema_version: 1\n');
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('read-only');
  });

  it('repo checker older than bundled -> checker-update-available', () => {
    const raw = fs.readFileSync(okfCheckPath(), 'utf8');
    fs.writeFileSync(okfCheckPath(), raw.replace(/export const CHECKER_VERSION = '[^']+'/, "export const CHECKER_VERSION = '0.0.1'"));
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('checker-update-available');
    expect(result.reason).toMatch(/pdlc doctor/);
  });

  it('repo schema older than bundled -> migration-available', () => {
    const raw = fs.readFileSync(typesYamlPath(), 'utf8');
    fs.writeFileSync(typesYamlPath(), raw.replace(/^schema_version: .*$/m, 'schema_version: 0'));
    const result = assessSkew(baseArgs());
    expect(result.mode).toBe('migration-available');
    expect(result.reason).toMatch(/pdlc migrate/);
  });
});
