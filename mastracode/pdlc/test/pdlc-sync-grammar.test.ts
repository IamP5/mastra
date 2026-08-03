import { describe, expect, it } from 'vitest';
import {
  buildSubject,
  buildTrailers,
  deriveCommitInfo,
  deriveScope,
  deriveVerbForDoc,
  isPrimaryVerb,
  parsePorcelainPaths,
} from '../repo-template/pdlc/pdlc-sync.mjs';

describe('pdlc-sync: deriveVerbForDoc — every diff-derivable verb (issue 10 §3)', () => {
  it('new file (before null) -> add', () => {
    expect(deriveVerbForDoc({ type: 'Question', before: null, after: { status: 'open' } })).toBe('add');
  });

  it('Question status open -> resolved -> resolve', () => {
    expect(deriveVerbForDoc({ type: 'Question', before: { status: 'open' }, after: { status: 'resolved' } })).toBe('resolve');
  });

  it('Question status open -> dropped -> drop', () => {
    expect(deriveVerbForDoc({ type: 'Question', before: { status: 'open' }, after: { status: 'dropped' } })).toBe('drop');
  });

  it('Benchmark last_run bump -> run', () => {
    expect(
      deriveVerbForDoc({
        type: 'Benchmark',
        before: { status: undefined, last_run: '2026-07-01' },
        after: { status: undefined, last_run: '2026-08-01' },
      }),
    ).toBe('run');
  });

  it('BacklogItem status draft -> pushed -> push', () => {
    expect(deriveVerbForDoc({ type: 'BacklogItem', before: { status: 'draft' }, after: { status: 'pushed' } })).toBe('push');
  });

  it('BacklogItem status pushed -> dropped is NOT push (push only fires on entering pushed)', () => {
    expect(deriveVerbForDoc({ type: 'BacklogItem', before: { status: 'pushed' }, after: { status: 'dropped' } })).toBe('drop');
  });

  it('everything else (including park/abandon and corrective edits) -> update', () => {
    expect(deriveVerbForDoc({ type: 'Discovery', before: { status: 'active' }, after: { status: 'parked' } })).toBe('update');
    expect(deriveVerbForDoc({ type: 'Discovery', before: { status: 'active' }, after: { status: 'abandoned' } })).toBe('update');
    expect(
      deriveVerbForDoc({ type: 'Product', before: { description: 'old' }, after: { description: 'new' } }),
    ).toBe('update');
  });

  it('recover/migrate/bootstrap are subcommand-level verbs, not diff-derived — never returned here', () => {
    const verbs = new Set<string>();
    verbs.add(deriveVerbForDoc({ type: 'Question', before: null, after: {} }));
    verbs.add(deriveVerbForDoc({ type: 'Question', before: { status: 'a' }, after: { status: 'b' } }));
    expect(verbs.has('recover')).toBe(false);
    expect(verbs.has('migrate')).toBe(false);
    expect(verbs.has('bootstrap')).toBe(false);
  });
});

describe('pdlc-sync: isPrimaryVerb', () => {
  it('add/resolve/drop/run/push are primary-eligible; update is not', () => {
    expect(isPrimaryVerb('add')).toBe(true);
    expect(isPrimaryVerb('resolve')).toBe(true);
    expect(isPrimaryVerb('drop')).toBe(true);
    expect(isPrimaryVerb('run')).toBe(true);
    expect(isPrimaryVerb('push')).toBe(true);
    expect(isPrimaryVerb('update')).toBe(false);
  });
});

describe('pdlc-sync: deriveScope — never agent-supplied', () => {
  const root = '/repo';
  const productBundle = '/repo/products/checkout';
  const homeBundleOf = (p: string, bundles: string[]) => {
    const matches = bundles.filter((b) => p === b || p.startsWith(b + '/'));
    return matches.sort((a, b) => b.length - a.length)[0] ?? null;
  };
  const bundles = [root, productBundle];

  it('all staged paths share one product bundle -> that product slug', () => {
    expect(
      deriveScope(root, [`${productBundle}/specs/a.md`, `${productBundle}/backlog/b.md`], bundles, homeBundleOf),
    ).toBe('checkout');
  });

  it('all staged paths at the root bundle -> stream', () => {
    expect(deriveScope(root, [`${root}/outcomes/a.md`, `${root}/stream.md`], bundles, homeBundleOf)).toBe('stream');
  });

  it('staged paths spanning two bundles -> stream', () => {
    expect(deriveScope(root, [`${productBundle}/specs/a.md`, `${root}/stream.md`], bundles, homeBundleOf)).toBe('stream');
  });

  it('no staged paths -> stream', () => {
    expect(deriveScope(root, [], bundles, homeBundleOf)).toBe('stream');
  });
});

describe('pdlc-sync: buildSubject / buildTrailers', () => {
  it('formats pdlc(<scope>): <verb> <type> <id>', () => {
    expect(buildSubject('checkout', 'resolve', 'Question', 'should-we-track-competitors')).toBe(
      'pdlc(checkout): resolve question should-we-track-competitors',
    );
  });

  it('refuses subjects over 72 chars', () => {
    const longId = 'a'.repeat(80);
    expect(() => buildSubject('checkout', 'update', 'Discovery', longId)).toThrow(/72 chars/);
  });

  it('trailers carry the machine-queryable transition + path', () => {
    expect(buildTrailers('run', 'Benchmark', 'products/checkout/benchmarks/linear.md')).toEqual([
      'Pdlc-Transition: run benchmark',
      'Pdlc-Path: products/checkout/benchmarks/linear.md',
    ]);
  });
});

describe('pdlc-sync: deriveCommitInfo — two-primary-flips refusal', () => {
  it('single flip is the primary; add-only companions do not count as flips (add IS a flip too)', () => {
    const docs = [
      { relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' },
      { relPath: 'b.md', type: 'Question', id: 'b', verb: 'update' },
    ];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: undefined });
    expect(info.refuse).toBe(false);
    expect(info.verb).toBe('resolve');
    expect(info.primary.relPath).toBe('a.md');
  });

  it('two distinct primary flips staged together -> refuse, listing candidates', () => {
    const docs = [
      { relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' },
      { relPath: 'b.md', type: 'Question', id: 'b', verb: 'drop' },
    ];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: undefined });
    expect(info.refuse).toBe(true);
    expect(info.candidates).toHaveLength(2);
  });

  it('--intent SELECTS which staged doc is primary; verb/type are taken from the diff-derived doc, not the agent-supplied string', () => {
    const docs = [
      { relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' },
      { relPath: 'b.md', type: 'Question', id: 'b', verb: 'drop' },
    ];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: 'resolve:Question:a' });
    expect(info.refuse).toBe(false);
    expect(info.verb).toBe('resolve');
    expect(info.type).toBe('Question');
    expect(info.id).toBe('a');
    expect(info.primary.relPath).toBe('a.md');
  });

  it('--intent with a bogus verb/type that disagrees with the diff -> refuse, the diff is authoritative', () => {
    const docs = [
      { relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' },
      { relPath: 'b.md', type: 'Question', id: 'b', verb: 'drop' },
    ];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: 'push:Discovery:a' });
    expect(info.refuse).toBe(true);
    expect(info.reason).toMatch(/disagrees with the diff/);
    expect(info.candidates).toEqual([{ type: 'Question', id: 'a', verb: 'resolve', relPath: 'a.md' }]);
  });

  it('--intent verb disagreeing with the diff (type matches, verb does not) -> refuse', () => {
    const docs = [{ relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' }];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: 'drop:Question:a' });
    expect(info.refuse).toBe(true);
    expect(info.reason).toMatch(/disagrees with the diff/);
  });

  it('--intent id typo (no staged doc with that id) -> refuse, never falls back to docs[0]', () => {
    const docs = [
      { relPath: 'a.md', type: 'Question', id: 'a', verb: 'resolve' },
      { relPath: 'b.md', type: 'Question', id: 'b', verb: 'drop' },
    ];
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs, intent: 'resolve:Question:typo-id' });
    expect(info.refuse).toBe(true);
    expect(info.reason).toMatch(/not among the staged docs/);
    expect(info.candidates).toEqual([]);
  });

  it('no docs at all falls back to a generic "update file" shape rather than throwing', () => {
    const info = deriveCommitInfo({ root: '/repo', scope: '.', docs: [], intent: undefined });
    expect(info.refuse).toBe(false);
    expect(info.verb).toBe('update');
  });
});

describe('pdlc-sync: parsePorcelainPaths — NUL-delimited plumbing (`git status --porcelain -z`)', () => {
  it('parses plain modified/added/untracked entries', () => {
    const out = [' M products/checkout/product.md', '?? products/checkout/new.md', 'A  products/checkout/added.md', ''].join(
      '\0',
    );
    expect(parsePorcelainPaths(out)).toEqual([
      'products/checkout/product.md',
      'products/checkout/new.md',
      'products/checkout/added.md',
    ]);
  });

  it('parses a rename entry (dest path field, then discards the paired orig-path field) — no " -> " token in -z output', () => {
    const out = ['R  products/checkout/new.md', 'products/checkout/old.md', ''].join('\0');
    expect(parsePorcelainPaths(out)).toEqual(['products/checkout/new.md']);
  });

  it('empty status -> empty list', () => {
    expect(parsePorcelainPaths('')).toEqual([]);
  });

  it('non-ASCII filenames pass through byte-for-byte — no core.quotePath quoting/octal-escaping under -z', () => {
    const out = ['?? café-screenshot.png', ''].join('\0');
    expect(parsePorcelainPaths(out)).toEqual(['café-screenshot.png']);
  });
});
