import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { provisionDemoStream } from '../src/demo.js';
import { runCheck } from '../repo-template/pdlc/okf-check.mjs';

const author = { name: 'Demo Test', email: 'demo@example.com' };
const env = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

let workDir: string | undefined;

afterEach(() => {
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

function assertGreen(root: string) {
  const findings = runCheck(root, undefined) as Array<{ severity: string }>;
  const errors = findings.filter(f => f.severity === 'error');
  expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
}

describe('provisionDemoStream', () => {
  it('scaffolds a fresh demo repo whose committed gate is green', () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-demo-'));
    const targetDir = path.join(workDir, 'demo');

    const result = provisionDemoStream({ targetDir, author, env });

    expect(result.created).toBe(true);
    expect(result.repoRoot).toBe(targetDir);
    expect(fs.existsSync(path.join(targetDir, '.pdlc'))).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'products', 'demo-product', 'discoveries', 'first-run-drop-off', 'discovery.md'))).toBe(true);

    assertGreen(targetDir);
  });

  it('commits the overlay docs, leaving a clean working tree', () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-demo-'));
    const targetDir = path.join(workDir, 'demo');
    provisionDemoStream({ targetDir, author, env });

    const status = execFileSync('git', ['status', '--porcelain'], { cwd: targetDir, encoding: 'utf8' });
    expect(status.trim()).toBe('');

    const log = execFileSync('git', ['log', '--format=%s'], { cwd: targetDir, encoding: 'utf8' });
    expect(log).toContain('pdlc(stream): add demo sample docs');
    expect(log).toContain('pdlc(stream): bootstrap valuestream');
  });

  it('is idempotent: a second call against the same target no-ops', () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-demo-'));
    const targetDir = path.join(workDir, 'demo');
    provisionDemoStream({ targetDir, author, env });
    const firstLog = execFileSync('git', ['log', '--format=%H'], { cwd: targetDir, encoding: 'utf8' });

    const second = provisionDemoStream({ targetDir, author, env });
    expect(second.created).toBe(false);
    expect(second.repoRoot).toBe(targetDir);

    const secondLog = execFileSync('git', ['log', '--format=%H'], { cwd: targetDir, encoding: 'utf8' });
    expect(secondLog).toBe(firstLog);
  });
});
