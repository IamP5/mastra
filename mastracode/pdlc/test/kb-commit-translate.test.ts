// Unit tests for translateCommit (src/tools/kb-commit-tool.ts) — asserts
// raw git/exec text from pdlc-sync.mjs's {ok:false, error} shape never
// reaches the PM-facing message (spec invariant 7, "The PM never sees git").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { translateCommit } from '../src/tools/kb-commit-tool';

describe('translateCommit — raw error text never reaches the PM (spec invariant 7)', () => {
  it('an {ok:false, error} result with raw git text is translated to a generic PM-safe message', () => {
    const result = translateCommit({ ok: false, error: 'Command failed: git commit -m "pdlc(products/checkout): resolve Discovery discovery"' });
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(/git/i);
    expect(result.message).not.toMatch(/Command failed/i);
  });

  it('best-effort logs the raw text to .pdlc/local/last-error.log when repoRoot is given', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-commit-log-'));
    try {
      translateCommit({ ok: false, error: 'Command failed: git commit -m "wip"' }, repoRoot);
      const logPath = path.join(repoRoot, '.pdlc', 'local', 'last-error.log');
      expect(fs.existsSync(logPath)).toBe(true);
      expect(fs.readFileSync(logPath, 'utf8')).toMatch(/Command failed: git commit/);
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  it('a normal "refused" result (non-git prose reason) still passes the reason through untouched', () => {
    const result = translateCommit({ ok: false, state: 'refused', reason: 'dirty path outside the mount: products/other/x.md' });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/outside the mount/);
  });
});
