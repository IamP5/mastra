// pm-discovery-loop.test.ts — ticket 07's lifecycle proof: the pm-discovery
// skill's mechanics (write-order -> kb_commit, derived phase/frontier, the
// promote/kill/pivot/park verdict branches) exercised over a real git repo,
// landing every transition through `cmdCommit` exactly like `kb_commit`
// would (never a raw `git commit` — the fixture's own bootstrap commit,
// mirroring makeSyncRepo, is the sole exception).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdCommit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { deriveDiscoveryState, refreshTrigger, runCheck } from '../repo-template/pdlc/okf-check.mjs';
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

function opportunity(opts: { title: string; status: string; evidence?: string }) {
  return [
    '---',
    'type: Opportunity',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    'parent: ../outcomes/activation.md',
    `evidence: ${opts.evidence ?? '[]'}`,
    '---',
    '',
    '## Opportunity',
    '',
    opts.title,
    '',
  ].join('\n');
}

function discovery(opts: {
  title: string;
  status: string;
  opportunityRel: string;
  outcome?: string;
  resolvedInto?: string;
  supersededBy?: string;
  decisions?: string[];
  notYetSpecified?: string[];
}) {
  return [
    '---',
    'type: Discovery',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    `opportunity: ${opts.opportunityRel}`,
    `resolved_into: ${opts.resolvedInto ?? '[]'}`,
    ...(opts.outcome ? [`outcome: ${opts.outcome}`] : []),
    ...(opts.supersededBy ? [`superseded_by: ${opts.supersededBy}`] : []),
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
    ...(opts.decisions ?? []),
    '',
    '## Not yet specified',
    '',
    ...(opts.notYetSpecified ?? []),
    '',
    '## Out of scope',
    '',
  ].join('\n');
}

function question(opts: { title: string; type: string; status: string; blockedBy?: string; resolution?: string }) {
  return [
    '---',
    'type: Question',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `question_type: ${opts.type}`,
    `status: ${opts.status}`,
    `blocked_by: ${opts.blockedBy ?? '[]'}`,
    '---',
    '',
    '## Question',
    '',
    opts.title,
    '',
    ...(opts.resolution ? ['## Resolution', '', opts.resolution, ''] : []),
  ].join('\n');
}

function solution(opts: { title: string; status: string; coverage?: string[] }) {
  return [
    '---',
    'type: Solution',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    '---',
    '',
    opts.title,
    '',
    ...(opts.coverage ? ['## Coverage', '', ...opts.coverage, ''] : []),
  ].join('\n');
}

function assumption(opts: {
  title: string;
  category: string;
  importance: string;
  evidenceStrength: string;
  status: string;
  solutionRel: string;
}) {
  return [
    '---',
    'type: Assumption',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `category: ${opts.category}`,
    `importance: ${opts.importance}`,
    `evidence_strength: ${opts.evidenceStrength}`,
    `status: ${opts.status}`,
    `solution: ${opts.solutionRel}`,
    '---',
    '',
    opts.title,
    '',
  ].join('\n');
}

function experiment(opts: { title: string; method: string; status: string; runAt?: string; result?: string; assumptionsRel: string }) {
  return [
    '---',
    'type: Experiment',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `method: ${opts.method}`,
    `assumptions: [${opts.assumptionsRel}]`,
    `status: ${opts.status}`,
    ...(opts.runAt ? [`run_at: "${opts.runAt}"`] : []),
    ...(opts.result ? [`result: ${opts.result}`] : []),
    '---',
    '',
    '## Success criteria',
    '',
    opts.title,
    '',
  ].join('\n');
}

function spec(opts: { title: string; status: string; discoveryRel: string; opportunityRel: string; solutionRel: string }) {
  return [
    '---',
    'type: Spec',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    `discovery: ${opts.discoveryRel}`,
    `opportunity: ${opts.opportunityRel}`,
    `solution: ${opts.solutionRel}`,
    '---',
    '',
    '## Problem',
    '',
    '## Chosen solution',
    '',
    '## Risk table',
    '',
    '| Category | Assumption/Experiment | Result |',
    '|---|---|---|',
    '| desirability | ../discoveries/onboarding-drop/assumptions/01-desirability.md | supported |',
    '| usability | ../discoveries/onboarding-drop/assumptions/02-usability.md | accepted residual |',
    '| feasibility | ../discoveries/onboarding-drop/assumptions/03-feasibility.md | supported |',
    '| viability | ../discoveries/onboarding-drop/assumptions/04-viability.md | accepted residual |',
    '| ethical | ../discoveries/onboarding-drop/assumptions/05-ethical.md | supported |',
    '',
    '## Scope',
    '',
    '## Backlog slices',
    '',
  ].join('\n');
}

/** No committed markdown file, at any point in history, ever wrote a top-level `phase:` frontmatter key — phase is derived, never stored. */
function assertPhaseNeverCommitted(root: string) {
  const patch = execFileSync('git', ['log', '--all', '-p', '--', '*.md'], { cwd: root, encoding: 'utf8' });
  expect(/^\+phase:/m.test(patch)).toBe(false);
}

describe('pm-discovery loop: full charter -> frame -> solutioning -> decomposing -> testing -> deciding -> promote', () => {
  it('lands every transition as one conformant commit, phase derives correctly at each stage, and the verdict promotes', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/onboarding-drop';

    // --- Charter ---------------------------------------------------------
    writeFile(root, 'products/checkout/opportunities/onboarding-drop.md', opportunity({ title: 'Onboarding drop-off', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Onboarding drop-off](./onboarding-drop.md) - opportunity');

    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Onboarding drop-off',
        status: 'active',
        opportunityRel: '../../opportunities/onboarding-drop.md',
        notYetSpecified: ['- Whether onboarding drop-off is a solvable UX problem or a pricing problem.'],
      }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Onboarding drop-off](./onboarding-drop/discovery.md) - active discovery');

    writeFile(root, `${discoveryDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));
    writeFile(
      root,
      `${discoveryDir}/questions/02-solution-divergence.md`,
      question({ title: 'Diverge on candidate solutions', type: 'grilling', status: 'open', blockedBy: '[01]' }),
    );

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): add discovery discovery');
    assertGreen(root);

    let state = deriveDiscoveryState(root, discoveryDir);
    expect(state.phase).toBe('framing');
    expect(state.frontier.map((q: any) => q.nn)).toEqual(['01']);

    // --- Frame (accept-speculative — evidence stays empty, PM decision recorded) ---
    writeFile(
      root,
      `${discoveryDir}/questions/01-frame-opportunity.md`,
      question({
        title: 'Frame the opportunity',
        type: 'grilling',
        status: 'resolved',
        resolution: 'Accepted working speculatively — no interview evidence yet, PM wants to move now.',
      }),
    );
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Onboarding drop-off',
        status: 'active',
        opportunityRel: '../../opportunities/onboarding-drop.md',
        decisions: ['- Accepted working speculatively on an evidence-free opportunity — see 01-frame-opportunity.md'],
        notYetSpecified: ['- Whether onboarding drop-off is a solvable UX problem or a pricing problem.'],
      }),
    );

    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): resolve question 01-frame-opportunity');
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.phase).toBe('solutioning');

    // --- Solution divergence: 3 candidates, two carry a Coverage waiver ---
    writeFile(root, `${discoveryDir}/solutions/01-guided-checklist.md`, solution({ title: 'Guided setup checklist', status: 'candidate' }));
    writeFile(
      root,
      `${discoveryDir}/solutions/02-concierge-onboarding.md`,
      solution({
        title: 'Concierge onboarding',
        status: 'candidate',
        coverage: [
          '- desirability: waived — accepted as residual risk; this candidate is a fallback, not the lead.',
          '- usability: waived — accepted as residual risk.',
          '- feasibility: waived — accepted as residual risk.',
          '- viability: waived — accepted as residual risk.',
          '- ethical: waived — accepted as residual risk.',
        ],
      }),
    );
    writeFile(
      root,
      `${discoveryDir}/solutions/03-in-app-nudges.md`,
      solution({
        title: 'In-app nudges',
        status: 'candidate',
        coverage: [
          '- desirability: waived — accepted as residual risk; this candidate is a fallback, not the lead.',
          '- usability: waived — accepted as residual risk.',
          '- feasibility: waived — accepted as residual risk.',
          '- viability: waived — accepted as residual risk.',
          '- ethical: waived — accepted as residual risk.',
        ],
      }),
    );
    writeFile(
      root,
      `${discoveryDir}/questions/02-solution-divergence.md`,
      question({
        title: 'Diverge on candidate solutions',
        type: 'grilling',
        status: 'resolved',
        blockedBy: '[01]',
        resolution: 'Three candidates diverged: guided checklist, concierge onboarding, in-app nudges.',
      }),
    );
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Onboarding drop-off',
        status: 'active',
        opportunityRel: '../../opportunities/onboarding-drop.md',
        decisions: [
          '- Accepted working speculatively on an evidence-free opportunity — see 01-frame-opportunity.md',
          '- Diverged to 3 candidates — see 02-solution-divergence.md',
        ],
        notYetSpecified: ['- Whether onboarding drop-off is a solvable UX problem or a pricing problem.'],
      }),
    );

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'resolve:Question:02-solution-divergence' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): resolve question 02-solution-divergence');
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.phase).toBe('decomposing');

    // --- Decompose the lead candidate into the five assumption categories ---
    const solRel = '../solutions/01-guided-checklist.md';
    writeFile(root, `${discoveryDir}/assumptions/01-desirability.md`, assumption({ title: 'PMs want a guided checklist', category: 'desirability', importance: 'high', evidenceStrength: 'strong', status: 'supported', solutionRel: solRel }));
    writeFile(root, `${discoveryDir}/assumptions/02-usability.md`, assumption({ title: 'New admins can complete it unassisted', category: 'usability', importance: 'medium', evidenceStrength: 'weak', status: 'testing', solutionRel: solRel }));
    writeFile(root, `${discoveryDir}/assumptions/03-feasibility.md`, assumption({ title: 'Checklist state is cheap to track', category: 'feasibility', importance: 'high', evidenceStrength: 'none', status: 'untested', solutionRel: solRel }));
    writeFile(root, `${discoveryDir}/assumptions/04-viability.md`, assumption({ title: 'Support load drops enough to pay for it', category: 'viability', importance: 'low', evidenceStrength: 'weak', status: 'untested', solutionRel: solRel }));
    writeFile(root, `${discoveryDir}/assumptions/05-ethical.md`, assumption({ title: 'No dark-pattern nudging', category: 'ethical', importance: 'medium', evidenceStrength: 'strong', status: 'supported', solutionRel: solRel }));

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Assumption:03-feasibility' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.phase).toBe('testing');

    // --- Test the remaining high-importance/none-or-weak gap (03-feasibility) ---
    writeFile(
      root,
      `${discoveryDir}/experiments/01-feasibility-test.md`,
      experiment({
        title: 'Checklist-state feasibility spike',
        method: 'prototype-test',
        status: 'concluded',
        runAt: '2026-08-02',
        result: 'supported',
        assumptionsRel: '../assumptions/03-feasibility.md',
      }),
    );
    writeFile(
      root,
      `${discoveryDir}/assumptions/03-feasibility.md`,
      assumption({ title: 'Checklist state is cheap to track', category: 'feasibility', importance: 'high', evidenceStrength: 'strong', status: 'supported', solutionRel: solRel }),
    );

    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): add experiment 01-feasibility-test');
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.phase).toBe('deciding');

    // --- Verdict: promote (spec-first, two kb_commit calls) --------------
    writeFile(
      root,
      'products/checkout/specs/onboarding-drop.md',
      spec({
        title: 'Onboarding drop-off — guided checklist',
        status: 'draft',
        discoveryRel: '../discoveries/onboarding-drop/discovery.md',
        opportunityRel: '../opportunities/onboarding-drop.md',
        solutionRel: '../discoveries/onboarding-drop/solutions/01-guided-checklist.md',
      }),
    );
    appendBullet(root, 'products/checkout/specs/index.md', '* [Onboarding drop-off — guided checklist](./onboarding-drop.md) - promote spec');
    writeFile(root, `${discoveryDir}/solutions/01-guided-checklist.md`, solution({ title: 'Guided setup checklist', status: 'promoted' }));
    writeFile(
      root,
      `${discoveryDir}/solutions/02-concierge-onboarding.md`,
      solution({ title: 'Concierge onboarding', status: 'killed', coverage: ['Waived — superseded by the promoted candidate.'] }),
    );
    writeFile(
      root,
      `${discoveryDir}/solutions/03-in-app-nudges.md`,
      solution({ title: 'In-app nudges', status: 'killed', coverage: ['Waived — superseded by the promoted candidate.'] }),
    );

    const specCommit = await cmdCommit(root, { scope: 'products/checkout' });
    expect(specCommit.ok, JSON.stringify(specCommit)).toBe(true);
    expect(specCommit.subject).toBe('pdlc(checkout): add spec onboarding-drop');
    assertGreen(root);

    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Onboarding drop-off',
        status: 'resolved',
        opportunityRel: '../../opportunities/onboarding-drop.md',
        outcome: 'promoted',
        resolvedInto: '[../../specs/onboarding-drop.md]',
        decisions: [
          '- Accepted working speculatively on an evidence-free opportunity — see 01-frame-opportunity.md',
          '- Diverged to 3 candidates — see 02-solution-divergence.md',
          '- Promoted the guided checklist — see specs/onboarding-drop.md',
        ],
      }),
    );
    writeFile(root, 'products/checkout/opportunities/onboarding-drop.md', opportunity({ title: 'Onboarding drop-off', status: 'addressed' }));

    const resolveCommit = await cmdCommit(root, { scope: 'products/checkout' });
    expect(resolveCommit.ok, JSON.stringify(resolveCommit)).toBe(true);
    expect(resolveCommit.subject).toBe('pdlc(checkout): resolve discovery discovery');
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.status).toBe('resolved');
    expect(state.phase).toBeNull();

    // --- Whole-history invariants -----------------------------------------
    assertPhaseNeverCommitted(root);
    const subjects = gitLogSubjects(root);
    expect(subjects).toContain('pdlc(checkout): add discovery discovery');
    expect(subjects).toContain('pdlc(checkout): resolve question 01-frame-opportunity');
    expect(subjects).toContain('pdlc(checkout): resolve question 02-solution-divergence');
    expect(subjects).toContain('pdlc(checkout): add experiment 01-feasibility-test');
    expect(subjects).toContain('pdlc(checkout): add spec onboarding-drop');
    expect(subjects).toContain('pdlc(checkout): resolve discovery discovery');
  });
});

describe('pm-discovery loop: verdict — kill the opportunity', () => {
  it('resolves outcome: killed, dismisses the opportunity, and the gate stays green', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/dead-end';

    writeFile(root, 'products/checkout/opportunities/dead-end.md', opportunity({ title: 'Dead-end opportunity', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Dead-end opportunity](./dead-end.md) - opportunity');
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({ title: 'Dead-end opportunity', status: 'active', opportunityRel: '../../opportunities/dead-end.md' }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Dead-end opportunity](./dead-end/discovery.md) - active discovery');
    writeFile(root, `${discoveryDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    // Kill: no viable solution space — drop the open question, resolve the discovery, dismiss the opportunity.
    writeFile(
      root,
      `${discoveryDir}/questions/01-frame-opportunity.md`,
      question({ title: 'Frame the opportunity', type: 'grilling', status: 'dropped' }),
    );
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Dead-end opportunity',
        status: 'resolved',
        opportunityRel: '../../opportunities/dead-end.md',
        outcome: 'killed',
        decisions: ['- Killed — evidence says this is not worth solving; see 01-frame-opportunity.md'],
      }),
    );
    writeFile(root, 'products/checkout/opportunities/dead-end.md', opportunity({ title: 'Dead-end opportunity', status: 'dismissed' }));

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'resolve:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): resolve discovery discovery');
    assertGreen(root);

    const state = deriveDiscoveryState(root, discoveryDir);
    expect(state.status).toBe('resolved');
    expect(state.phase).toBeNull();
    assertPhaseNeverCommitted(root);
  });
});

describe('pm-discovery loop: verdict — pivot', () => {
  it('charters the successor first, then supersedes the old discovery', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const oldDir = 'products/checkout/discoveries/wrong-frame';
    const newDir = 'products/checkout/discoveries/right-frame';

    writeFile(root, 'products/checkout/opportunities/wrong-frame.md', opportunity({ title: 'Wrong frame opportunity', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Wrong frame opportunity](./wrong-frame.md) - opportunity');
    writeFile(
      root,
      `${oldDir}/discovery.md`,
      discovery({ title: 'Wrong frame opportunity', status: 'active', opportunityRel: '../../opportunities/wrong-frame.md' }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Wrong frame opportunity](./wrong-frame/discovery.md) - active discovery');
    writeFile(root, `${oldDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    // Pivot step 1: charter the successor FIRST (a fresh discovery.md, so the
    // "discovery" id is unambiguous — the old one hasn't flipped yet).
    writeFile(root, 'products/checkout/opportunities/right-frame.md', opportunity({ title: 'Right frame opportunity', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Right frame opportunity](./right-frame.md) - opportunity');
    writeFile(
      root,
      `${newDir}/discovery.md`,
      discovery({ title: 'Right frame opportunity', status: 'active', opportunityRel: '../../opportunities/right-frame.md' }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Right frame opportunity](./right-frame/discovery.md) - active discovery');
    writeFile(root, `${newDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    // Pivot step 2: old discovery -> resolved/pivoted/superseded_by, old question dropped.
    writeFile(root, `${oldDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'dropped' }));
    writeFile(
      root,
      `${oldDir}/discovery.md`,
      discovery({
        title: 'Wrong frame opportunity',
        status: 'resolved',
        opportunityRel: '../../opportunities/wrong-frame.md',
        outcome: 'pivoted',
        supersededBy: '[../right-frame/discovery.md]',
        decisions: ['- Pivoted — the opportunity as framed dissolved; see right-frame/discovery.md'],
      }),
    );

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'resolve:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): resolve discovery discovery');
    assertGreen(root);

    const oldState = deriveDiscoveryState(root, oldDir);
    expect(oldState.status).toBe('resolved');
    const newState = deriveDiscoveryState(root, newDir);
    expect(newState.status).toBe('active');
    expect(newState.phase).toBe('framing');
    assertPhaseNeverCommitted(root);
  });
});

describe('pm-discovery loop: an AFK session that exhausts its frontier parks', () => {
  it('frontier_exhausted flips true once every question is resolved/dropped, then the discovery parks', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/quiet-quarter';

    writeFile(root, 'products/checkout/opportunities/quiet-quarter.md', opportunity({ title: 'Quiet quarter opportunity', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Quiet quarter opportunity](./quiet-quarter.md) - opportunity');
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({ title: 'Quiet quarter opportunity', status: 'active', opportunityRel: '../../opportunities/quiet-quarter.md' }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Quiet quarter opportunity](./quiet-quarter/discovery.md) - active discovery');
    writeFile(root, `${discoveryDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    let state = deriveDiscoveryState(root, discoveryDir);
    expect(state.frontier_exhausted).toBe(false);

    // The AFK session resolves the only open question but the verdict is the PM's — no promote/kill/pivot lands.
    writeFile(
      root,
      `${discoveryDir}/questions/01-frame-opportunity.md`,
      question({ title: 'Frame the opportunity', type: 'grilling', status: 'resolved', resolution: 'Framed — evidence is thin but real.' }),
    );
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Quiet quarter opportunity',
        status: 'active',
        opportunityRel: '../../opportunities/quiet-quarter.md',
        decisions: ['- Framed — see 01-frame-opportunity.md'],
      }),
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.frontier).toEqual([]);
    expect(state.frontier_exhausted).toBe(true);

    // Park with a Decisions line — the verdict waits for the PM.
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({
        title: 'Quiet quarter opportunity',
        status: 'parked',
        opportunityRel: '../../opportunities/quiet-quarter.md',
        decisions: ['- Framed — see 01-frame-opportunity.md', '- Parked — AFK session exhausted the frontier; needs the PM for the next question.'],
      }),
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    state = deriveDiscoveryState(root, discoveryDir);
    expect(state.status).toBe('parked');
    assertPhaseNeverCommitted(root);
  });
});

describe('pm-discovery loop: refresh trigger', () => {
  it('fires once >=3 interviews/evidence commits land since discovery.md last changed', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    const discoveryDir = 'products/checkout/discoveries/refresh-me';

    writeFile(root, 'products/checkout/opportunities/refresh-me.md', opportunity({ title: 'Refresh-me opportunity', status: 'targeted' }));
    appendBullet(root, 'products/checkout/opportunities/index.md', '* [Refresh-me opportunity](./refresh-me.md) - opportunity');
    writeFile(
      root,
      `${discoveryDir}/discovery.md`,
      discovery({ title: 'Refresh-me opportunity', status: 'active', opportunityRel: '../../opportunities/refresh-me.md' }),
    );
    appendBullet(root, 'products/checkout/discoveries/index.md', '* [Refresh-me opportunity](./refresh-me/discovery.md) - active discovery');
    writeFile(root, `${discoveryDir}/questions/01-frame-opportunity.md`, question({ title: 'Frame the opportunity', type: 'grilling', status: 'open' }));

    let result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Discovery:discovery' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    assertGreen(root);

    let refresh = refreshTrigger(root, discoveryDir);
    expect(refresh.fired).toBe(false);

    for (let i = 0; i < 3; i++) {
      writeFile(
        root,
        `products/checkout/evidence/refresh-signal-${i}.md`,
        [
          '---',
          'type: Evidence',
          `title: "Refresh signal ${i}"`,
          `description: "Refresh signal ${i}"`,
          'source: interview',
          'source_ref: ../interviews/2026-07-14-ops-manager.md',
          'strength: emerging',
          '---',
          '',
          `Provenance: signal ${i}.`,
          '',
        ].join('\n'),
      );
      appendBullet(root, 'products/checkout/evidence/index.md', `* [Refresh signal ${i}](./refresh-signal-${i}.md) - evidence`);
      const r = await cmdCommit(root, { scope: 'products/checkout' });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      assertGreen(root);
    }

    refresh = refreshTrigger(root, discoveryDir);
    expect(refresh.fired).toBe(true);
    expect(refresh.count).toBeGreaterThanOrEqual(3);

    const state = deriveDiscoveryState(root, discoveryDir);
    expect(state.refresh.fired).toBe(true);
    // The refresh trigger having fired is what the skill uses to insert
    // NN-refresh-opportunity-space.md at the head of the frontier — the
    // checker only reports the signal, it never writes anything itself.
    assertPhaseNeverCommitted(root);
  });
});
