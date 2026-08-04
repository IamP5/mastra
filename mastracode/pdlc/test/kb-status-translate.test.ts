// Unit tests for translateStatus (src/tools/kb-status-tool.ts) — the
// PM-vocabulary translation layer over pdlc-sync.mjs's cached sync-status.
// Covers the three findings fixed here: (1) auth-needed and needs-human
// cached states were previously swallowed by the terminal fallthrough and
// reported as "ok"/"Up to date with your team"; (2) that fallthrough is now
// inverted so an unrecognized future cached state can never be reported as
// "ok"; (3) raw git/exec text must never leak into the PM-facing message.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { translateStatus } from '../src/tools/kb-status-tool';

describe('translateStatus — cached sync-status states', () => {
  it('auth-needed cached state maps to needs-you with a PM-safe sign-in message', () => {
    const result = translateStatus({ ok: true, dirty: false, check: 'green', findings: [], cached: { state: 'auth-needed' } });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/sign in/i);
    expect(result.message).toMatch(/gh auth login/);
  });

  it('needs-human cached state (branch mismatch, has a reason) maps to needs-you and passes the reason through, not raw', () => {
    const result = translateStatus({
      ok: true,
      dirty: false,
      check: 'green',
      findings: [],
      cached: { state: 'needs-human', reason: 'on branch "feature-x", expected "main" — switch back to continue syncing' },
    });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/switch back/);
  });

  it('needs-human cached state with findings (dirty+red) surfaces PM-readable details, not raw finding objects', () => {
    const result = translateStatus({
      ok: true,
      dirty: false,
      check: 'green',
      findings: [],
      cached: {
        state: 'needs-human',
        findings: [{ layer: 1, severity: 'error', path: 'products/checkout/product.md', msg: 'missing frontmatter' }],
      },
    });
    expect(result.state).toBe('needs-you');
    expect(result.details).toEqual(['products/checkout/product.md: missing frontmatter']);
  });

  it('an unrecognized future cached state never falls through to "ok"', () => {
    const result = translateStatus({ ok: true, dirty: false, check: 'green', findings: [], cached: { state: 'some-future-state' } });
    expect(result.state).toBe('needs-you');
    expect(result.message).toMatch(/check with an engineer/i);
  });

  it('cached.state === "ok" still reports "Up to date with your team"', () => {
    const result = translateStatus({ ok: true, dirty: false, check: 'green', findings: [], cached: { state: 'ok' } });
    expect(result.state).toBe('ok');
    expect(result.message).toBe('Up to date with your team.');
  });

  it('cached absent (never session-init\'d, e.g. web-only usage) still reports "Up to date with your team"', () => {
    const result = translateStatus({ ok: true, dirty: false, check: 'green', findings: [], cached: null });
    expect(result.state).toBe('ok');
    expect(result.message).toBe('Up to date with your team.');
  });
});

describe('translateStatus — raw error text never reaches the PM (spec invariant 7)', () => {
  it('an {ok:false, error} result with raw git text is translated to a generic PM-safe message', () => {
    const result = translateStatus({ ok: false, error: 'Command failed: git commit -m "wip" --author="pdlc-studio <x@localhost>"' });
    expect(result.state).toBe('needs-you');
    expect(result.message).not.toMatch(/git/i);
    expect(result.message).not.toMatch(/Command failed/i);
  });

  it('best-effort logs the raw text to .pdlc/local/last-error.log when repoRoot is given', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-status-log-'));
    try {
      translateStatus({ ok: false, error: 'Command failed: git commit -m "wip"' }, repoRoot);
      const logPath = path.join(repoRoot, '.pdlc', 'local', 'last-error.log');
      expect(fs.existsSync(logPath)).toBe(true);
      expect(fs.readFileSync(logPath, 'utf8')).toMatch(/Command failed: git commit/);
    } finally {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
