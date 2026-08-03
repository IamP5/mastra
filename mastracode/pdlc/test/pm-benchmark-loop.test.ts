// pm-benchmark-loop.test.ts — ticket 08's lifecycle proof for the
// pm-benchmark skill: one living `benchmarks/<slug>.md` file, re-run in
// place under fixed lens headings so the git diff between runs is the
// deliverable. Mirrors test/pm-discovery-loop.test.ts's fixture/commit
// style; never a raw `git commit` outside the fixture's own bootstrap.
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdCommit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { refreshTrigger, runCheck } from '../repo-template/pdlc/okf-check.mjs';
import { cleanupSyncRepo, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function assertGreen(root: string) {
  const findings = runCheck(root, undefined);
  const errors = findings.filter((f: any) => f.severity === 'error');
  expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
}

function appendBullet(root: string, indexRel: string, bullet: string) {
  const prior = readFile(root, indexRel);
  const sep = prior.length === 0 || prior.endsWith('\n') ? '' : '\n';
  writeFile(root, indexRel, `${prior}${sep}${bullet}\n`);
}

const LENS_HEADINGS = ['## Positioning', '## Pricing', '## Capabilities', '## Changelog watch', '## Threat read'];

function extractHeadings(body: string): string[] {
  return body.split('\n').filter(line => line.startsWith('## '));
}

function benchmarkDoc(opts: {
  title: string;
  competitorUrl: string;
  cadence: string;
  lastRun: string;
  lenses: [string, string, string, string, string];
}) {
  return [
    '---',
    'type: Benchmark',
    `title: "${opts.title}"`,
    `description: "${opts.title} competitor benchmark"`,
    `competitor_url: "${opts.competitorUrl}"`,
    `cadence: ${opts.cadence}`,
    `last_run: ${opts.lastRun}`,
    '---',
    '',
    LENS_HEADINGS[0]!,
    '',
    opts.lenses[0],
    '',
    LENS_HEADINGS[1]!,
    '',
    opts.lenses[1],
    '',
    LENS_HEADINGS[2]!,
    '',
    opts.lenses[2],
    '',
    LENS_HEADINGS[3]!,
    '',
    opts.lenses[3],
    '',
    LENS_HEADINGS[4]!,
    '',
    opts.lenses[4],
    '',
  ].join('\n');
}

function evidenceDoc(opts: { title: string; sourceRef: string; body: string[] }) {
  return [
    '---',
    'type: Evidence',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    'source: benchmark',
    `source_ref: ${opts.sourceRef}`,
    'strength: emerging',
    '---',
    '',
    ...opts.body,
    '',
  ].join('\n');
}

describe('pm-benchmark loop: first run creates the living file, second run rewrites it in place', () => {
  it('first run lands verb add; second run bumps last_run, rewrites lenses, and graduates a delta to Evidence', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const benchmarkRel = 'products/checkout/benchmarks/acme-crm.md';

    // --- First run: new competitor ---
    writeFile(
      root,
      benchmarkRel,
      benchmarkDoc({
        title: 'Acme CRM',
        competitorUrl: 'https://acme-crm.test',
        cadence: 'monthly',
        lastRun: '2026-08-01',
        lenses: [
          'Positions as the enterprise CRM for regulated industries.',
          'Three tiers: Starter $29/seat, Growth $59/seat, Enterprise custom.',
          'Pipeline management, email sync, no native billing.',
          'No changes observed yet — first run.',
          'Not yet competitive in our segment; watch the Growth tier.',
        ],
      }),
    );
    appendBullet(root, 'products/checkout/benchmarks/index.md', '* [Acme CRM](./acme-crm.md) - competitor benchmark');

    const firstRun = await cmdCommit(root, { scope: 'products/checkout' });
    expect(firstRun.ok, JSON.stringify(firstRun)).toBe(true);
    expect(firstRun.subject).toBe('pdlc(checkout): add benchmark acme-crm');
    assertGreen(root);

    const firstBody = readFile(root, benchmarkRel);
    expect(extractHeadings(firstBody)).toEqual(LENS_HEADINGS);

    // --- Second run: rewrite lenses, bump last_run, graduate a delta to Evidence ---
    writeFile(
      root,
      benchmarkRel,
      benchmarkDoc({
        title: 'Acme CRM',
        competitorUrl: 'https://acme-crm.test',
        cadence: 'monthly',
        lastRun: '2026-09-01',
        lenses: [
          'Positions as the enterprise CRM for regulated industries.',
          'Growth tier price dropped from $59/seat to $49/seat.',
          'Pipeline management, email sync, native billing shipped this month.',
          'Shipped native billing — closes a gap our Enterprise tier used to own.',
          'Now directly competitive on billing; Growth-tier price drop pressures our mid-market pricing.',
        ],
      }),
    );

    writeFile(
      root,
      'products/checkout/evidence/acme-crm-shipped-native-billing.md',
      evidenceDoc({
        title: 'Acme CRM shipped native billing',
        sourceRef: '../benchmarks/acme-crm.md',
        body: ['Acme CRM added native billing this run — closes a gap we used to own on Enterprise.'],
      }),
    );
    appendBullet(root, 'products/checkout/evidence/index.md', '* [Acme CRM shipped native billing](./acme-crm-shipped-native-billing.md) - evidence');

    const secondRun = await cmdCommit(root, { scope: 'products/checkout', intent: 'run:Benchmark:acme-crm' });
    expect(secondRun.ok, JSON.stringify(secondRun)).toBe(true);
    expect(secondRun.subject).toBe('pdlc(checkout): run benchmark acme-crm');
    expect(secondRun.message).toContain('- add evidence acme-crm-shipped-native-billing');
    assertGreen(root);

    const secondBody = readFile(root, benchmarkRel);
    expect(extractHeadings(secondBody)).toEqual(LENS_HEADINGS);
    expect(extractHeadings(secondBody)).toEqual(extractHeadings(firstBody));

    // --- The diff between runs touches only lens-body lines, never the headings ---
    const patch = execFileSync('git', ['log', '-p', '-1', '--', benchmarkRel], { cwd: root, encoding: 'utf8' });
    const changedLines = patch
      .split('\n')
      .filter(line => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'));
    for (const line of changedLines) {
      const content = line.slice(1);
      expect(content.startsWith('## ')).toBe(false);
    }
    expect(changedLines.some(line => line.includes('last_run: 2026-09-01'))).toBe(true);
  });
});

describe('pm-benchmark loop: refreshTrigger counts the graduated Evidence commit', () => {
  it('a benchmark-run Evidence commit increases the count refreshTrigger sees for an active discovery', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/competitor-tracking';

    const before = refreshTrigger(root, discoveryDir);

    writeFile(
      root,
      'products/checkout/benchmarks/globex.md',
      benchmarkDoc({
        title: 'Globex',
        competitorUrl: 'https://globex.test',
        cadence: 'monthly',
        lastRun: '2026-08-01',
        lenses: [
          'Positions as the lightweight alternative for SMB teams.',
          'Single tier at $19/seat.',
          'Basic pipeline tracking only.',
          'No changes observed yet — first run.',
          'Low threat — SMB-only, no enterprise ambitions visible.',
        ],
      }),
    );
    appendBullet(root, 'products/checkout/benchmarks/index.md', '* [Globex](./globex.md) - competitor benchmark');
    const seed = await cmdCommit(root, { scope: 'products/checkout' });
    expect(seed.ok, JSON.stringify(seed)).toBe(true);

    writeFile(
      root,
      'products/checkout/benchmarks/globex.md',
      benchmarkDoc({
        title: 'Globex',
        competitorUrl: 'https://globex.test',
        cadence: 'monthly',
        lastRun: '2026-09-01',
        lenses: [
          'Positions as the lightweight alternative for SMB teams.',
          'Added a $39/seat mid tier with reporting.',
          'Basic pipeline tracking plus new reporting dashboard.',
          'Shipped a reporting dashboard and a new mid tier.',
          'Starting to reach up-market; worth re-checking next quarter.',
        ],
      }),
    );
    writeFile(
      root,
      'products/checkout/evidence/globex-added-mid-tier.md',
      evidenceDoc({
        title: 'Globex added a mid tier with reporting',
        sourceRef: '../benchmarks/globex.md',
        body: ['Globex shipped a $39/seat mid tier and a reporting dashboard this run.'],
      }),
    );
    appendBullet(root, 'products/checkout/evidence/index.md', '* [Globex added a mid tier with reporting](./globex-added-mid-tier.md) - evidence');

    const run = await cmdCommit(root, { scope: 'products/checkout', intent: 'run:Benchmark:globex' });
    expect(run.ok, JSON.stringify(run)).toBe(true);
    assertGreen(root);

    const after = refreshTrigger(root, discoveryDir);
    expect(after.count).toBeGreaterThan(before.count);
  });
});

// Per ticket 06's own precedent (test/pdlc-sync-commit.test.ts's "two
// distinct primary-status flips ... --intent resolves it"), `intent` selects
// which staged doc is the commit's PRIMARY transition (subject/trailers) —
// it does not partition the staged diff. `cmdCommit`'s `git add -A` already
// staged the whole mount before the primary/companion split is computed, and
// the eventual `git commit` commits everything staged in one shot. So once
// `needs-intent` is resolved, the whole staged diff (question resolve +
// benchmark run) lands in that SAME commit, with the non-primary transition
// listed as a companion line and nothing left dirty afterward.
describe('pm-benchmark loop: concurrency — a question-resolve and a benchmark-run staged together need an intent', () => {
  it('needs-intent lists both candidates; intent lands both together as primary + companion, tree clean after', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/vendor-watch';
    const questionRel = `${discoveryDir}/questions/02-follow-up.md`;

    // Charter a small active discovery with one open question, so resolving
    // it alongside the benchmark run below has something legal to stage.
    writeFile(
      root,
      'products/checkout/opportunities/vendor-watch.md',
      [
        '---',
        'type: Opportunity',
        'title: "Vendor watch"',
        'description: "Vendor watch"',
        'status: targeted',
        'parent: ../outcomes/activation.md',
        'evidence: []',
        '---',
        '',
        '## Opportunity',
        '',
        'Vendor watch',
        '',
      ].join('\n'),
    );
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Vendor watch](./vendor-watch.md) - opportunity');
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      [
        '---',
        'type: Discovery',
        'title: "Vendor watch"',
        'description: "Vendor watch"',
        'status: active',
        'opportunity: ../../opportunities/vendor-watch.md',
        'resolved_into: []',
        '---',
        '',
        '## Destination',
        '',
        'A promote / kill / pivot verdict on vendor watch.',
        '',
        '## Notes',
        '',
        '## Decisions so far',
        '',
        '## Not yet specified',
        '',
        '## Out of scope',
        '',
      ].join('\n'),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Vendor watch](./vendor-watch/discovery.md) - active discovery');
    writeFile(
      root,
      questionRel,
      [
        '---',
        'type: Question',
        'title: "Should we re-check Globex next quarter?"',
        'description: "Follow-up question opened after a benchmark run"',
        'question_type: grilling',
        'status: open',
        'blocked_by: []',
        '---',
        '',
        '## Question',
        '',
        'Should we re-check Globex next quarter?',
        '',
      ].join('\n'),
    );
    const seed = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(seed.ok, JSON.stringify(seed)).toBe(true);

    // Stage two unrelated primary transitions at once: resolve the question, run the benchmark.
    writeFile(
      root,
      questionRel,
      [
        '---',
        'type: Question',
        'title: "Should we re-check Globex next quarter?"',
        'description: "Follow-up question opened after a benchmark run"',
        'question_type: grilling',
        'status: resolved',
        'blocked_by: []',
        '---',
        '',
        '## Question',
        '',
        'Should we re-check Globex next quarter?',
        '',
        '## Resolution',
        '',
        'Yes — scheduled for next quarter.',
        '',
      ].join('\n'),
    );

    writeFile(
      root,
      'products/checkout/benchmarks/initech.md',
      benchmarkDoc({
        title: 'Initech',
        competitorUrl: 'https://initech.test',
        cadence: 'quarterly',
        lastRun: '2026-08-01',
        lenses: [
          'Positions as the compliance-first option.',
          'Enterprise-only, custom pricing.',
          'Audit trails, SSO, no team pricing tiers.',
          'No changes observed yet — first run.',
          'Different segment; low overlap today.',
        ],
      }),
    );
    appendBullet(root, 'products/checkout/benchmarks/index.md', '* [Initech](./initech.md) - competitor benchmark');

    const needsIntent = await cmdCommit(root, { scope: 'products/checkout' });
    expect(needsIntent.ok).toBe(false);
    expect(needsIntent.state).toBe('needs-intent');
    const candidateIds = (needsIntent.candidates ?? []).map((c: any) => c.id);
    expect(candidateIds).toEqual(expect.arrayContaining(['02-follow-up', 'initech']));

    const landed = await cmdCommit(root, { scope: 'products/checkout', intent: 'resolve:Question:02-follow-up' });
    expect(landed.ok, JSON.stringify(landed)).toBe(true);
    expect(landed.subject).toBe('pdlc(checkout): resolve question 02-follow-up');
    expect(landed.message).toContain('- add benchmark initech');
    assertGreen(root);

    // Nothing was left dirty — the follow-up commit is a genuine no-op.
    const followUp = await cmdCommit(root, { scope: 'products/checkout' });
    expect(followUp.ok, JSON.stringify(followUp)).toBe(true);
    expect(followUp.state).toBe('noop');
  });
});
