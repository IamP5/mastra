import { describe, expect, it } from 'vitest';

import { renderApproveResult } from '../src/approve.js';

// Mirrors doctor.test.ts's `not.toMatch(/git checkout/)` precedent: the
// rendered output must never leak git or pdlc-sync vocabulary to the PM.
const GIT_VOCAB_RE = /git|commit|push|pdlc-sync/i;

describe('renderApproveResult', () => {
  it('success: renders PM vocabulary only, no git vocabulary', () => {
    const report = renderApproveResult('cross-product-adoption', {
      ok: true,
      state: 'ok',
      subject: 'pdlc(checkout): update spec cross-product-adoption',
      message: 'pdlc(checkout): update spec cross-product-adoption',
      pushed: true,
      pushReason: undefined,
    });
    expect(report.ok).toBe(true);
    const text = report.lines.join('\n');
    expect(text).toMatch(/Marked cross-product-adoption ready — saved\./);
    expect(text).toMatch(/shared with your team/i);
    expect(text).not.toMatch(GIT_VOCAB_RE);
  });

  it('success, not yet pushed: still no git vocabulary, explains it will share later', () => {
    const report = renderApproveResult('cross-product-adoption', {
      ok: true,
      state: 'ok',
      subject: 'pdlc(checkout): update spec cross-product-adoption',
      pushed: false,
      pushReason: 'cadence-deferred',
    });
    const text = report.lines.join('\n');
    expect(text).toMatch(/will share next time you are online/i);
    expect(text).not.toMatch(GIT_VOCAB_RE);
  });

  it('needs-you: renders each finding as a plain-language line, no git vocabulary', () => {
    const report = renderApproveResult('cross-product-adoption', {
      ok: false,
      state: 'needs-you',
      findings: [
        { layer: 0, severity: 'error', path: 'products/checkout/specs/cross-product-adoption.md', msg: 'missing frontmatter description' },
        { layer: 1, severity: 'warning', path: 'products/checkout/specs/cross-product-adoption.md', msg: 'not linked from index.md' },
      ],
    });
    expect(report.ok).toBe(false);
    const text = report.lines.join('\n');
    expect(text).toMatch(/need your attention/);
    expect(text).toMatch(/missing frontmatter description/);
    expect(text).not.toMatch(/not linked from index\.md/); // only error-severity findings surface, same as findingsToPmLines elsewhere
    expect(text).not.toMatch(GIT_VOCAB_RE);
  });

  it('refused: prints the reason plainly', () => {
    const report = renderApproveResult('cross-product-adoption', {
      ok: false,
      state: 'refused',
      reason: 'no uncommitted grilled -> ready flip found for spec "cross-product-adoption"',
    });
    expect(report.ok).toBe(false);
    expect(report.lines.join('\n')).toMatch(/no uncommitted grilled -> ready flip found/);
  });
});
