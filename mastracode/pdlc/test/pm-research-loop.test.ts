// pm-research-loop.test.ts — ticket 08's lifecycle proof for the pm-research
// skill: a `question_type: research` ticket on the frontier resolves through
// a Research trail + distilled Evidence, landed as one `kb_commit` transaction
// with `intent: resolve:Question:<id>` (a research run stages resolve + add +
// add — three primary verbs — so the commit needs a selector). Mirrors
// test/pm-discovery-loop.test.ts's fixture/commit style exactly; never a raw
// `git commit` outside the fixture's own bootstrap commit.
import { describe, expect, it, afterEach } from 'vitest';

import { cmdCommit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { runCheck } from '../repo-template/pdlc/okf-check.mjs';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, writeFile, type SyncRepo } from './fixtures/sync-repo';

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

function opportunity(opts: { title: string; status: string }) {
  return [
    '---',
    'type: Opportunity',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    'parent: ../outcomes/activation.md',
    'evidence: []',
    '---',
    '',
    '## Opportunity',
    '',
    opts.title,
    '',
  ].join('\n');
}

function discovery(opts: { title: string; opportunityRel: string }) {
  return [
    '---',
    'type: Discovery',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    'status: active',
    `opportunity: ${opts.opportunityRel}`,
    'resolved_into: []',
    '---',
    '',
    '## Destination',
    '',
    `A promote / kill / pivot verdict on ${opts.title}.`,
    '',
    '## Notes',
    '',
    '## Decisions so far',
    '',
    '## Not yet specified',
    '',
    '## Out of scope',
    '',
  ].join('\n');
}

function researchQuestion(opts: { title: string; status: string; resolution?: string[] }) {
  return [
    '---',
    'type: Question',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    'question_type: research',
    `status: ${opts.status}`,
    'blocked_by: []',
    '---',
    '',
    '## Question',
    '',
    opts.title,
    '',
    ...(opts.resolution ? ['## Resolution', '', ...opts.resolution, ''] : []),
  ].join('\n');
}

function researchDoc(opts: { title: string; date: string; body: string[] }) {
  return [
    '---',
    'type: Research',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `date: ${opts.date}`,
    '---',
    '',
    ...opts.body,
    '',
  ].join('\n');
}

function evidenceDoc(opts: { title: string; sourceRef: string; strength: string; body: string[] }) {
  return [
    '---',
    'type: Evidence',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    'source: research',
    `source_ref: ${opts.sourceRef}`,
    `strength: ${opts.strength}`,
    '---',
    '',
    ...opts.body,
    '',
  ].join('\n');
}

describe('pm-research loop: a frontier research question resolves into a Research trail + distilled Evidence', () => {
  it('lands the whole run as one conformant commit with intent selecting the resolved question', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/pricing-tiers';

    // --- Charter a discovery whose frontier holds one open research question ---
    writeFile(root, 'products/checkout/opportunities/pricing-tiers.md', opportunity({ title: 'Pricing tiers unclear', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Pricing tiers unclear](./pricing-tiers.md) - opportunity');
    writeFile(root, `${discoveryDir}/discovery.md`, discovery({ title: 'Pricing tiers unclear', opportunityRel: '../../opportunities/pricing-tiers.md' }));
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Pricing tiers unclear](./pricing-tiers/discovery.md) - active discovery');
    writeFile(
      root,
      `${discoveryDir}/questions/01-competitor-pricing-scan.md`,
      researchQuestion({ title: 'What do competitors charge for team tiers?', status: 'open' }),
    );

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    // --- pm-research runs: research trail + distilled Evidence + resolve ---
    writeFile(
      root,
      'products/checkout/research/2026-08-02-team-tier-pricing-scan.md',
      researchDoc({
        title: 'Team-tier pricing scan',
        date: '2026-08-02',
        body: [
          'Surveyed three competitor pricing pages for team-tier pricing.',
          '',
          'Sources:',
          '- https://example-competitor-a.test/pricing',
          '- https://example-competitor-b.test/pricing',
        ],
      }),
    );
    appendBullet(root, 'products/checkout/research/index.md', '* [Team-tier pricing scan](./2026-08-02-team-tier-pricing-scan.md) - competitor pricing scan');

    writeFile(
      root,
      'products/checkout/evidence/team-tier-pricing-anchors-at-10-seats.md',
      evidenceDoc({
        title: 'Team tiers anchor at 10 seats',
        sourceRef: '../research/2026-08-02-team-tier-pricing-scan.md',
        strength: 'anecdotal',
        body: ['Both surveyed competitors break their team tier at 10 seats.'],
      }),
    );
    appendBullet(root, 'products/checkout/evidence/index.md', '* [Team tiers anchor at 10 seats](./team-tier-pricing-anchors-at-10-seats.md) - evidence');

    writeFile(
      root,
      `${discoveryDir}/questions/01-competitor-pricing-scan.md`,
      researchQuestion({
        title: 'What do competitors charge for team tiers?',
        status: 'resolved',
        resolution: [
          'Competitors anchor team tiers at 10 seats — see research/2026-08-02-team-tier-pricing-scan.md and evidence/team-tier-pricing-anchors-at-10-seats.md.',
        ],
      }),
    );

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'resolve:Question:01-competitor-pricing-scan' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): resolve question 01-competitor-pricing-scan');
    expect(result.message).toContain('- add research 2026-08-02-team-tier-pricing-scan');
    expect(result.message).toContain('- add evidence team-tier-pricing-anchors-at-10-seats');
    assertGreen(root);

    const subjects = gitLogSubjects(root);
    expect(subjects).toContain('pdlc(checkout): resolve question 01-competitor-pricing-scan');
  });
});

describe('pm-research loop: negative — a broken source_ref is an L3 error', () => {
  it('refuses the commit when Evidence.source_ref points at a missing file', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;

    writeFile(
      root,
      'products/checkout/evidence/dangling-source-ref.md',
      evidenceDoc({
        title: 'Dangling source ref',
        sourceRef: '../research/does-not-exist.md',
        strength: 'anecdotal',
        body: ['This evidence points at a research doc that was never written.'],
      }),
    );
    appendBullet(root, 'products/checkout/evidence/index.md', '* [Dangling source ref](./dangling-source-ref.md) - evidence');

    const findings = runCheck(root, 'products/checkout');
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((f: any) => f.layer === 3)).toBe(true);

    const result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
  });
});

describe('pm-research loop: immutability — editing a landed Research doc is a warning, not a block', () => {
  it('runCheck reports "immutable but modified" as a warning after the doc is edited post-landing', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;

    writeFile(
      root,
      'products/checkout/research/2026-08-02-immutability-check.md',
      researchDoc({ title: 'Immutability check', date: '2026-08-02', body: ['Original findings.'] }),
    );
    appendBullet(root, 'products/checkout/research/index.md', '* [Immutability check](./2026-08-02-immutability-check.md) - research doc');

    let result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    // Hand-edit the landed, supposedly-immutable doc — not through pm-research
    // — and land the edit through the same kb_commit path a real session uses.
    writeFile(
      root,
      'products/checkout/research/2026-08-02-immutability-check.md',
      researchDoc({ title: 'Immutability check', date: '2026-08-02', body: ['Original findings.', '', 'A later hand-edit.'] }),
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    const findings = runCheck(root, 'products/checkout');
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
    const immutabilityWarning = findings.find(
      (f: any) => f.severity === 'warning' && /immutable but has been modified/.test(f.msg),
    );
    expect(immutabilityWarning, JSON.stringify(findings, null, 2)).toBeTruthy();
  });
});
