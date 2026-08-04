// pmSafeError (src/tools/kb-shared.ts) is the single choke point every
// kb_* tool must route raw git/exec text through before it can reach the
// PM. Directly exercises both a raw {ok:false, error} string and a thrown
// Error's .message, asserting neither survives into the PM-facing message.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pmSafeError } from '../src/tools/kb-shared';

describe('pmSafeError', () => {
  it('never lets raw git vocabulary or "Command failed" text through', () => {
    const raw = 'Command failed: git commit -m "pdlc(products/checkout): resolve Discovery discovery"\nfatal: not a git repository';
    const result = pmSafeError(raw, 'save your work');
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(/git/i);
    expect(result.message).not.toMatch(/Command failed/i);
    expect(result.message).toMatch(/save your work/);
  });

  it('handles a thrown Error\'s .message the same way', () => {
    let raw = '';
    try {
      throw new Error('Command failed: git push origin main');
    } catch (err) {
      raw = err instanceof Error ? err.message : String(err);
    }
    const result = pmSafeError(raw, 'check on your work');
    expect(result.message).not.toMatch(/git/i);
    expect(result.message).not.toMatch(/Command failed/i);
  });

  it('is a no-op logger (never throws) when repoRoot is omitted', () => {
    expect(() => pmSafeError('Command failed: git commit', 'save your work')).not.toThrow();
  });

  it('appends the raw text to .pdlc/local/last-error.log when repoRoot is given, without altering the returned message', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-pmsafe-log-'));
    try {
      const result = pmSafeError('Command failed: git commit -m "wip"', 'save your work', repoRoot);
      expect(result.message).not.toMatch(/git/i);
      const logPath = path.join(repoRoot, '.pdlc', 'local', 'last-error.log');
      const logged = fs.readFileSync(logPath, 'utf8');
      expect(logged).toMatch(/Command failed: git commit/);
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
