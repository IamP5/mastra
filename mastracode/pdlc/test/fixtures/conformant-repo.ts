// Builds an in-memory conformant value-stream repo exercising all 15 OKF
// types plus both flavors of cross-bundle link named in the ticket brief:
//   - product Outcome `parent:` → root Outcome
//   - product Spec `discovery:`/`opportunity:` → root discovery/opportunity
//
// Corrupted-fixture tests copy this base, mutate exactly one file, and assert
// the checker fails at the expected layer.

import fs from 'node:fs';
import path from 'node:path';

/** relPath (posix) -> file content */
export function conformantRepoFiles(): Record<string, string> {
  const files: Record<string, string> = {};

  files['index.md'] = [
    '---',
    'okf_version: "0.1"',
    'pdlc_schema: 1',
    '---',
    '* [Payments](./stream.md) - one value stream, several products',
    '* [Products](./products/index.md) - product bundles in this value stream',
    '',
  ].join('\n');

  files['stream.md'] = [
    '---',
    'type: ValueStream',
    'title: "Payments"',
    'description: "One value stream, several products"',
    '---',
    '',
    'One value stream, several products.',
    '',
  ].join('\n');

  files['outcomes/index.md'] = ['* [Increase weekly activation](./activation.md) - VS-level activation outcome', ''].join('\n');
  files['outcomes/activation.md'] = [
    '---',
    'type: Outcome',
    'title: "Increase weekly activation"',
    'description: "Move weekly activation from 12% to 20% by Q2"',
    'metric: "weekly_activated_teams_pct"',
    'target: "20% by 2026-06-30"',
    'status: active',
    '---',
    '',
    '## Assessment',
    '',
    'Placeholder assessment prose.',
    '',
  ].join('\n');

  files['opportunities/index.md'] = ['* [Cross-line pricing confusion](./root-opp.md) - stream-wide opportunity', ''].join('\n');
  files['opportunities/root-opp.md'] = [
    '---',
    'type: Opportunity',
    'title: "Cross-line pricing confusion"',
    'description: "Customers cannot compare pricing across products"',
    'status: identified',
    'parent: ../outcomes/activation.md',
    'evidence: []',
    '---',
    '',
    '## Opportunity',
    '',
    'Customers want one comparable price list across every product.',
    '',
  ].join('\n');

  files['discoveries/index.md'] = ['* [Cross-product pricing](./cross-product-thing/discovery.md) - portfolio-wide discovery', ''].join('\n');
  files['discoveries/cross-product-thing/discovery.md'] = [
    '---',
    'type: Discovery',
    'title: "Cross-product pricing"',
    'description: "Explore a unified pricing page across products"',
    'status: active',
    'opportunity: ../../opportunities/root-opp.md',
    'resolved_into: []',
    '---',
    '',
    '## Destination',
    '',
    'A coherent cross-product pricing story.',
    '',
    '## Notes',
    '',
    '## Decisions so far',
    '',
    '## Not yet specified',
    '',
    'Still exploring.',
    '',
    '## Out of scope',
    '',
  ].join('\n');

  files['products/index.md'] = ['* [Checkout](./checkout/index.md) - the checkout product', ''].join('\n');

  files['products/checkout/index.md'] = [
    '---',
    'okf_version: "0.1"',
    'pdlc_schema: 1',
    '---',
    '* [Checkout](./product.md) - the checkout product',
    '',
  ].join('\n');

  files['products/checkout/product.md'] = [
    '---',
    'type: Product',
    'title: "Checkout"',
    'description: "The checkout product"',
    'status: active',
    'code_repos: []',
    '---',
    '',
    '## Target customers',
    '',
    'Mid-market e-commerce teams.',
    '',
  ].join('\n');

  files['products/checkout/outcomes/index.md'] = ['* [Increase weekly activated teams](./activation.md) - product activation outcome', ''].join(
    '\n',
  );
  files['products/checkout/outcomes/activation.md'] = [
    '---',
    'type: Outcome',
    'title: "Increase weekly activated teams"',
    'description: "Move weekly activation from 12% to 20% by Q2"',
    'metric: "weekly_activated_teams_pct"',
    'target: "20% by 2026-06-30"',
    'status: active',
    'parent: ../../../outcomes/activation.md',
    '---',
    '',
    '## Assessment',
    '',
    'Placeholder assessment prose.',
    '',
  ].join('\n');

  files['products/checkout/opportunities/index.md'] = [
    '* [PMs lose competitor changes between quarterly reviews](./competitor-blindness.md) - opportunity',
    '',
  ].join('\n');
  files['products/checkout/opportunities/competitor-blindness.md'] = [
    '---',
    'type: Opportunity',
    'title: "PMs lose competitor changes between quarterly reviews"',
    'description: "Competitor moves go unnoticed between quarterly reviews"',
    'status: targeted',
    'parent: ../outcomes/activation.md',
    'evidence: []',
    '---',
    '',
    '## Opportunity',
    '',
    'When a competitor changes pricing, PMs want to know within a week.',
    '',
  ].join('\n');

  files['products/checkout/discoveries/index.md'] = [
    '* [Competitor tracking](./competitor-tracking/discovery.md) - resolved discovery',
    '',
  ].join('\n');

  files['products/checkout/discoveries/competitor-tracking/discovery.md'] = [
    '---',
    'type: Discovery',
    'title: "Competitor tracking"',
    'description: "Should we build automated competitor tracking?"',
    'status: resolved',
    'opportunity: ../../opportunities/competitor-blindness.md',
    'resolved_into: [../../specs/benchmark-sweeps.md]',
    'outcome: promoted',
    'superseded_by: ""',
    '---',
    '',
    '## Destination',
    '',
    'Decide whether to build scheduled competitor sweeps.',
    '',
    '## Notes',
    '',
    '## Decisions so far',
    '',
    '- Scheduled sweeps beat manual reviews — see 01-should-we-track-competitors.md',
    '',
    '## Not yet specified',
    '',
    '## Out of scope',
    '',
  ].join('\n');

  files['products/checkout/discoveries/competitor-tracking/questions/01-should-we-track-competitors.md'] = [
    '---',
    'type: Question',
    'title: "Should we track competitors automatically?"',
    'description: "Decide whether automated tracking beats manual review"',
    'question_type: grilling',
    'status: resolved',
    'blocked_by: []',
    '---',
    '',
    '## Question',
    '',
    'Should we build automated competitor tracking?',
    '',
    '## Resolution',
    '',
    'Yes — scheduled sweeps.',
    '',
  ].join('\n');

  files['products/checkout/discoveries/competitor-tracking/solutions/01-scheduled-sweep.md'] = [
    '---',
    'type: Solution',
    'title: "Scheduled competitor sweep"',
    'description: "A monthly automated re-scan of each competitor"',
    'status: promoted',
    '---',
    '',
    'Re-run the benchmark file monthly; diff is the deliverable.',
    '',
  ].join('\n');

  files['products/checkout/discoveries/competitor-tracking/assumptions/01-digest-readable.md'] = [
    '---',
    'type: Assumption',
    'title: "PMs will read a monthly diff digest"',
    'description: "PMs open and act on the monthly digest email"',
    'category: desirability',
    'importance: high',
    'evidence_strength: strong',
    'status: refuted',
    'solution: ../solutions/01-scheduled-sweep.md',
    '---',
    '',
    'Refuted by the prototype test — see experiments/01-prototype-test.md.',
    '',
  ].join('\n');

  files['products/checkout/discoveries/competitor-tracking/experiments/01-prototype-test.md'] = [
    '---',
    'type: Experiment',
    'title: "Digest prototype test"',
    'description: "Test whether PMs read a mocked digest email"',
    'method: prototype-test',
    'assumptions: [../assumptions/01-digest-readable.md]',
    'status: concluded',
    'run_at: "2026-07-20"',
    'result: refuted',
    '---',
    '',
    '## Success criteria',
    '',
    '3 of 5 PMs open and act on the digest within 48h.',
    '',
    '## Findings',
    '',
    '1 of 5 opened it.',
    '',
  ].join('\n');

  files['products/checkout/research/index.md'] = ['* [Market scan](./2026-08-01-market-scan.md) - competitor pricing scan', ''].join('\n');
  files['products/checkout/research/2026-08-01-market-scan.md'] = [
    '---',
    'type: Research',
    'title: "Market scan"',
    'description: "A survey of competitor pricing pages"',
    'date: 2026-08-01',
    '---',
    '',
    'Sources: (links go here).',
    '',
  ].join('\n');

  files['products/checkout/interviews/index.md'] = [
    '* [Acme ops manager](./2026-07-14-ops-manager.md) - onboarding story',
    '',
  ].join('\n');
  files['products/checkout/interviews/2026-07-14-ops-manager.md'] = [
    '---',
    'type: Interview',
    'title: "Acme ops manager — onboarding story"',
    'description: "Trial admin walkthrough of SSO setup"',
    'date: 2026-07-14',
    'participant: "ops manager, mid-market"',
    '---',
    '',
    '## Quick facts',
    '',
    '## Memorable quote',
    '',
    '## Story',
    '',
    '## Push / Pull / Anxiety / Habit',
    '',
    '## Extracted opportunities',
    '',
  ].join('\n');

  files['products/checkout/evidence/index.md'] = ['* [Enterprise trials stall at SSO setup](./trial-stalls.md) - evidence', ''].join('\n');
  files['products/checkout/evidence/trial-stalls.md'] = [
    '---',
    'type: Evidence',
    'title: "Enterprise trials stall at SSO setup"',
    'description: "4 of 6 interviewed trial admins abandoned setup at the SSO step"',
    'source: interview',
    'source_ref: ../interviews/2026-07-14-ops-manager.md',
    'strength: emerging',
    '---',
    '',
    'Provenance: 2026-07-14 ops manager interview.',
    '',
  ].join('\n');

  files['products/checkout/benchmarks/index.md'] = ['* [Linear](./linear.md) - competitor benchmark', ''].join('\n');
  files['products/checkout/benchmarks/linear.md'] = [
    '---',
    'type: Benchmark',
    'title: "Linear"',
    'description: "Linear competitor benchmark"',
    'competitor_url: "https://linear.app"',
    'cadence: monthly',
    'last_run: 2026-08-02',
    '---',
    '',
    '## Positioning',
    '',
    '## Pricing',
    '',
    '## Capabilities',
    '',
    '## Changelog watch',
    '',
    '## Threat read',
    '',
  ].join('\n');

  files['products/checkout/specs/index.md'] = [
    '* [Competitor benchmark sweeps](./benchmark-sweeps.md) - opportunity spec',
    '* [Cross-product pricing adoption](./cross-product-adoption.md) - opportunity spec',
    '',
  ].join('\n');

  files['products/checkout/specs/benchmark-sweeps.md'] = [
    '---',
    'type: Spec',
    'title: "Competitor benchmark sweeps"',
    'description: "Automate monthly competitor benchmark sweeps"',
    'status: ready',
    'discovery: ../discoveries/competitor-tracking/discovery.md',
    'opportunity: ../opportunities/competitor-blindness.md',
    'solution: ../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
    '---',
    '',
    '## Problem',
    '',
    '## Chosen solution',
    '',
    '## Risk table',
    '',
    '## Scope',
    '',
    '## Backlog slices',
    '',
  ].join('\n');

  files['products/checkout/specs/cross-product-adoption.md'] = [
    '---',
    'type: Spec',
    'title: "Cross-product pricing adoption"',
    'description: "Adopt the cross-product pricing recommendation locally"',
    'status: draft',
    'discovery: ../../../discoveries/cross-product-thing/discovery.md',
    'opportunity: ../../../opportunities/root-opp.md',
    'solution: ../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
    '---',
    '',
    '## Problem',
    '',
    '## Chosen solution',
    '',
    '## Risk table',
    '',
    '## Scope',
    '',
    '## Backlog slices',
    '',
  ].join('\n');

  files['products/checkout/backlog/index.md'] = [
    '* [Benchmark sweeps slice](./benchmark-sweeps-slice.md) - tracer-bullet backlog item',
    '',
  ].join('\n');
  files['products/checkout/backlog/benchmark-sweeps-slice.md'] = [
    '---',
    'type: BacklogItem',
    'title: "Benchmark sweeps slice"',
    'description: "Ship the first automated sweep for one competitor"',
    'status: pushed',
    'spec: ../specs/benchmark-sweeps.md',
    'tracker_url: "https://github.com/example/checkout/issues/42"',
    '---',
    '',
    '## What to build',
    '',
    '## Acceptance criteria',
    '',
    '## Blocked by',
    '',
  ].join('\n');

  files['.gitignore'] = ['.pdlc/local/', ''].join('\n');

  return files;
}

/** Write the conformant fixture (files above + a copy of the shipped .pdlc/) into destDir. */
export function writeConformantRepo(destDir: string, repoTemplateDir: string): void {
  const files = conformantRepoFiles();
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(destDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  copyDir(path.join(repoTemplateDir, 'pdlc'), path.join(destDir, '.pdlc'));
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
