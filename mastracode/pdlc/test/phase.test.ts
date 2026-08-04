import { describe, expect, it } from 'vitest';
import { derivePhase } from '../repo-template/pdlc/okf-check.mjs';

function discovery(status: string) {
  return { path: 'discoveries/d/discovery.md', frontmatter: { status }, body: '' };
}

function opportunity(evidence: unknown[]) {
  return { path: 'opportunities/o.md', frontmatter: { evidence } };
}

function question(path: string, status: string, extra: Record<string, unknown> = {}) {
  return { path, frontmatter: { status, ...extra } };
}

function solution(path: string, status: string, body = '') {
  return { path, frontmatter: { status }, body };
}

function assumption(path: string, fields: Record<string, unknown>) {
  return { path, frontmatter: fields };
}

const baseCtx = { opportunityDoc: opportunity(['ev']), questions: [], solutions: [], assumptions: [], refreshFired: false };

// A "cleared" ctx that would otherwise land on "deciding": non-empty opportunity
// evidence, a resolved frame question, no refresh, 3 promoted solutions, full
// assumption coverage across all 5 categories with strong evidence, none high/none-weak/untested.
function clearedCtx() {
  // Only 01-a is "testing" (the one the decomposing predicate actually
  // inspects — candidate|testing only). 02-b/03-c are already "promoted" so
  // they count toward the solutioning gate without needing their own
  // assumption coverage (promoted solutions are out of scope for decomposing).
  const solutions = [
    solution('discoveries/d/solutions/01-a.md', 'testing'),
    solution('discoveries/d/solutions/02-b.md', 'promoted'),
    solution('discoveries/d/solutions/03-c.md', 'promoted'),
  ];
  const categories = ['desirability', 'usability', 'feasibility', 'viability', 'ethical'];
  const assumptions = categories.map((cat, i) =>
    assumption(`discoveries/d/assumptions/0${i + 1}-${cat}.md`, {
      category: cat,
      importance: 'low',
      evidence_strength: 'strong',
      status: 'supported',
      solution: '../solutions/01-a.md',
    }),
  );
  return {
    opportunityDoc: opportunity(['ev']),
    questions: [question('discoveries/d/questions/09-frame-opportunity.md', 'resolved')],
    solutions,
    assumptions,
    refreshFired: false,
  };
}

describe('derivePhase — status gating', () => {
  it('returns null for resolved discoveries', () => {
    expect(derivePhase(discovery('resolved'), baseCtx)).toBeNull();
  });

  it('returns null for abandoned discoveries', () => {
    expect(derivePhase(discovery('abandoned'), baseCtx)).toBeNull();
  });

  it('derives a phase for charting, active, and parked', () => {
    for (const status of ['charting', 'active', 'parked']) {
      expect(derivePhase(discovery(status), clearedCtx())).toBe('deciding');
    }
  });
});

describe('derivePhase — framing', () => {
  it('fires on an open frame- question', () => {
    const ctx = { ...clearedCtx(), questions: [question('discoveries/d/questions/01-frame-opportunity.md', 'open')] };
    expect(derivePhase(discovery('active'), ctx)).toBe('framing');
  });

  it('fires when target Opportunity evidence is empty and no resolved frame- question exists', () => {
    const ctx = { ...clearedCtx(), opportunityDoc: opportunity([]), questions: [] };
    expect(derivePhase(discovery('active'), ctx)).toBe('framing');
  });

  it('does not fire when evidence is empty but a resolved frame- question exists (accept-speculative recorded)', () => {
    const ctx = { ...clearedCtx(), opportunityDoc: opportunity([]) };
    expect(derivePhase(discovery('active'), ctx)).not.toBe('framing');
  });

  it('does not fire when evidence is non-empty and no frame- question is open', () => {
    expect(derivePhase(discovery('active'), clearedCtx())).not.toBe('framing');
  });
});

describe('derivePhase — mapping', () => {
  it('fires when an open refresh-opportunity-space question coincides with a fired refresh trigger', () => {
    const ctx = {
      ...clearedCtx(),
      questions: [question('discoveries/d/questions/10-refresh-opportunity-space.md', 'open')],
      refreshFired: true,
    };
    expect(derivePhase(discovery('active'), ctx)).toBe('mapping');
  });

  it('does not fire on refreshFired alone with no open refresh question (falls through to solutioning)', () => {
    const ctx = { ...clearedCtx(), solutions: [], refreshFired: true };
    expect(derivePhase(discovery('active'), ctx)).toBe('solutioning');
  });

  it('does not fire on an open refresh question alone with refreshFired false (falls through to solutioning)', () => {
    const ctx = {
      ...clearedCtx(),
      solutions: [],
      questions: [question('discoveries/d/questions/10-refresh-opportunity-space.md', 'open')],
      refreshFired: false,
    };
    expect(derivePhase(discovery('active'), ctx)).toBe('solutioning');
  });
});

describe('derivePhase — solutioning', () => {
  it('fires with fewer than 3 candidate|testing|promoted solutions', () => {
    const ctx = { ...clearedCtx(), solutions: [solution('s/01.md', 'candidate'), solution('s/02.md', 'testing')] };
    expect(derivePhase(discovery('active'), ctx)).toBe('solutioning');
  });

  it('excludes killed solutions from the count', () => {
    const ctx = {
      ...clearedCtx(),
      solutions: [solution('s/01.md', 'candidate'), solution('s/02.md', 'testing'), solution('s/03.md', 'killed')],
    };
    expect(derivePhase(discovery('active'), ctx)).toBe('solutioning');
  });

  it('does not fire with exactly 3 active solutions', () => {
    expect(derivePhase(discovery('active'), clearedCtx())).not.toBe('solutioning');
  });
});

describe('derivePhase — decomposing', () => {
  it('fires when a candidate solution lacks an assumption in one of the five categories', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    expect(derivePhase(discovery('active'), ctx)).toBe('decomposing');
  });

  it('does not fire when the missing category is waived in the solution Coverage section', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    ctx.solutions = [
      solution('discoveries/d/solutions/01-a.md', 'testing', '## Coverage\n\nethical: accepted residual, no PII involved.\n'),
      solution('discoveries/d/solutions/02-b.md', 'promoted'),
      solution('discoveries/d/solutions/03-c.md', 'promoted'),
    ];
    expect(derivePhase(discovery('active'), ctx)).not.toBe('decomposing');
  });

  it('does not treat a mere mention of the category as a waiver (no colon, not a waiver line)', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    ctx.solutions = [
      solution(
        'discoveries/d/solutions/01-a.md',
        'testing',
        '## Coverage\n\nEthical review still pending; will assess bias risk before shipping.\n',
      ),
      solution('discoveries/d/solutions/02-b.md', 'promoted'),
      solution('discoveries/d/solutions/03-c.md', 'promoted'),
    ];
    expect(derivePhase(discovery('active'), ctx)).toBe('decomposing');
  });

  it('does not treat a mid-line mention before a colon as a waiver (category not at line start)', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    ctx.solutions = [
      solution('discoveries/d/solutions/01-a.md', 'testing', '## Coverage\n\nnote on ethical: see below\n'),
      solution('discoveries/d/solutions/02-b.md', 'promoted'),
      solution('discoveries/d/solutions/03-c.md', 'promoted'),
    ];
    expect(derivePhase(discovery('active'), ctx)).toBe('decomposing');
  });

  it('still waives on a bulleted waiver line', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    ctx.solutions = [
      solution('discoveries/d/solutions/01-a.md', 'testing', '## Coverage\n\n- ethical: accepted residual\n'),
      solution('discoveries/d/solutions/02-b.md', 'promoted'),
      solution('discoveries/d/solutions/03-c.md', 'promoted'),
    ];
    expect(derivePhase(discovery('active'), ctx)).not.toBe('decomposing');
  });

  it('ignores killed solutions for the gap check', () => {
    const ctx = clearedCtx();
    // The killed solution has no Coverage waiver and no linked assumptions
    // but must not count; 01-a (testing) is fully covered via clearedCtx's
    // assumption links, 02-b/03-c (promoted) are out of scope for decomposing.
    ctx.solutions = [
      solution('discoveries/d/solutions/00-dead.md', 'killed'),
      solution('discoveries/d/solutions/01-a.md', 'testing'),
      solution('discoveries/d/solutions/02-b.md', 'promoted'),
      solution('discoveries/d/solutions/03-c.md', 'promoted'),
    ];
    expect(derivePhase(discovery('active'), ctx)).not.toBe('decomposing');
  });
});

describe('derivePhase — testing', () => {
  it('fires on a high-importance, weak/none evidence, untested/testing assumption', () => {
    const ctx = clearedCtx();
    ctx.assumptions[0] = assumption('discoveries/d/assumptions/01-desirability.md', {
      category: 'desirability',
      importance: 'high',
      evidence_strength: 'weak',
      status: 'untested',
      solution: '../solutions/01-a.md',
    });
    expect(derivePhase(discovery('active'), ctx)).toBe('testing');
  });

  it('does not fire when the high-importance assumption is already supported/strong', () => {
    expect(derivePhase(discovery('active'), clearedCtx())).not.toBe('testing');
  });
});

describe('derivePhase — deciding', () => {
  it('falls through to deciding when nothing else matches', () => {
    expect(derivePhase(discovery('active'), clearedCtx())).toBe('deciding');
  });
});

describe('derivePhase — predicate ordering collisions (first match wins)', () => {
  it('fewer than 3 solutions AND a high-importance untested assumption => solutioning wins', () => {
    const ctx = clearedCtx();
    ctx.solutions = [solution('s/01.md', 'candidate')];
    ctx.assumptions[0] = assumption('discoveries/d/assumptions/01-desirability.md', {
      category: 'desirability',
      importance: 'high',
      evidence_strength: 'none',
      status: 'untested',
      solution: '../solutions/01-a.md',
    });
    expect(derivePhase(discovery('active'), ctx)).toBe('solutioning');
  });

  it('framing beats mapping when both would otherwise apply', () => {
    const ctx = {
      ...clearedCtx(),
      opportunityDoc: opportunity([]),
      questions: [
        question('discoveries/d/questions/01-frame-opportunity.md', 'open'),
        question('discoveries/d/questions/02-refresh-opportunity-space.md', 'open'),
      ],
      refreshFired: true,
    };
    expect(derivePhase(discovery('active'), ctx)).toBe('framing');
  });

  it('mapping beats solutioning when both would otherwise apply', () => {
    const ctx = {
      ...clearedCtx(),
      questions: [question('discoveries/d/questions/10-refresh-opportunity-space.md', 'open')],
      refreshFired: true,
      solutions: [solution('s/01.md', 'candidate')],
    };
    expect(derivePhase(discovery('active'), ctx)).toBe('mapping');
  });

  it('decomposing beats testing when both would otherwise apply', () => {
    const ctx = clearedCtx();
    ctx.assumptions = ctx.assumptions.filter((a: any) => a.frontmatter.category !== 'ethical');
    ctx.assumptions[0] = assumption('discoveries/d/assumptions/01-desirability.md', {
      category: 'desirability',
      importance: 'high',
      evidence_strength: 'none',
      status: 'untested',
      solution: '../solutions/01-a.md',
    });
    expect(derivePhase(discovery('active'), ctx)).toBe('decomposing');
  });
});
