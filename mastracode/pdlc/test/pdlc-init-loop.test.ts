// pdlc-init-loop.test.ts — ticket 10's lifecycle proof: the mechanics the
// pdlc-init skill's prose instructs (charter rewrite, product vision,
// simulated benchmark landing), each landed through `cmdCommit` exactly like
// `kb_commit` would — never a raw `git commit` outside `scaffoldValueStream`'s
// own bootstrap commit. Mirrors test/pm-discovery-loop.test.ts's style, but
// scaffolds a real repo via scaffoldValueStream (ticket 04) instead of the
// richer conformant-repo fixture, since pdlc-init operates on the true
// minimal skeleton scaffold produces.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { scaffoldValueStream } from '../src/bootstrap/scaffold.js';
import { cmdCommit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { runCheck } from '../repo-template/pdlc/okf-check.mjs';

const fixedOpts = {
  author: { name: 'PM Test', email: 'pm@example.com' },
  env: {
    ...process.env,
    GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
  },
};

let workDir: string | undefined;

afterEach(() => {
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

function assertGreen(root: string) {
  const findings = runCheck(root, undefined);
  const errors = findings.filter((f: any) => f.severity === 'error');
  expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
}

function readFile(root: string, rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function gitLogSubjects(root: string): string[] {
  const out = execFileSync('git', ['log', '--format=%s'], { cwd: root }).toString().trim();
  return out === '' ? [] : out.split('\n');
}

function scaffoldFixtureRepo(dirName: string) {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-init-loop-'));
  const { repoRoot } = scaffoldValueStream(
    {
      streamName: 'Payments',
      streamDesc: 'One value stream for every payments product.',
      productName: 'Checkout',
      productDesc: 'The checkout product.',
      targetDir: path.join(workDir, dirName),
    },
    fixedOpts,
  );
  return repoRoot;
}

describe('pdlc-init loop: charter -> product vision -> benchmark first win', () => {
  it('lands each step as one conformant commit with the derived grammar the skill prose relies on', async () => {
    const root = scaffoldFixtureRepo('payments');
    assertGreen(root);
    expect(gitLogSubjects(root)).toEqual(['pdlc(stream): bootstrap valuestream payments']);

    // --- (a) Charter — rewritten strictly from the PM's words -----------
    writeFile(
      root,
      'stream.md',
      [
        '---',
        'type: ValueStream',
        'title: "Payments"',
        'description: "One value stream for every payments product."',
        '---',
        '',
        'One value stream for every payments product.',
        '',
        '## Charter',
        '',
        'We exist so every payments product in the company shares one checkout experience instead of five.',
        '',
        '## North-star metrics',
        '',
        'Checkout completion rate across every product using the shared flow.',
        '',
      ].join('\n'),
    );

    let result = await cmdCommit(root, { scope: '.' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(stream): update valuestream stream');
    assertGreen(root);
    expect(readFile(root, 'stream.md')).toContain('## Charter');
    expect(readFile(root, 'stream.md')).toContain('## North-star metrics');

    // --- (b) Product vision — only written because the PM supplied content ---
    writeFile(
      root,
      'products/checkout/product.md',
      [
        '---',
        'type: Product',
        'title: "Checkout"',
        'description: "The checkout product."',
        'status: active',
        'code_repos: []',
        '---',
        '',
        'The checkout product.',
        '',
        '## Vision',
        '',
        'One checkout flow every payments product embeds instead of building its own.',
        '',
        '## Target customers',
        '',
        'Mid-market teams selling through more than one product surface.',
        '',
      ].join('\n'),
    );

    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): update product product');
    assertGreen(root);
    expect(readFile(root, 'products/checkout/product.md')).toContain('## Vision');

    // --- (c) Benchmark first win — a ticketless subagent landing, simulated here ---
    const benchmarkDoc = [
      '---',
      'type: Benchmark',
      'title: "Acme Pay"',
      'description: "Acme Pay competitor benchmark"',
      'competitor_url: "https://acmepay.test"',
      'cadence: monthly',
      'last_run: 2026-08-02',
      '---',
      '',
      '## Positioning',
      '',
      'Positions as the all-in-one payments platform for SMBs.',
      '',
      '## Pricing',
      '',
      'Flat 2.9% + 30c per transaction, no tiers.',
      '',
      '## Capabilities',
      '',
      'Checkout, invoicing, basic subscriptions.',
      '',
      '## Changelog watch',
      '',
      'No changes observed yet — first run.',
      '',
      '## Threat read',
      '',
      'Adjacent today; watch for a shared-checkout feature.',
      '',
    ].join('\n');
    writeFile(root, 'products/checkout/benchmarks/acme-pay.md', benchmarkDoc);
    writeFile(root, 'products/checkout/benchmarks/index.md', '* [Acme Pay](./acme-pay.md) - competitor benchmark\n');

    result = await cmdCommit(root, { scope: 'products/checkout', intent: 'add:Benchmark:acme-pay' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): add benchmark acme-pay');
    assertGreen(root);

    // --- whole-history check: every step landed its own commit -----------
    const subjects = gitLogSubjects(root);
    expect(subjects).toEqual([
      'pdlc(checkout): add benchmark acme-pay',
      'pdlc(checkout): update product product',
      'pdlc(stream): update valuestream stream',
      'pdlc(stream): bootstrap valuestream payments',
    ]);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString();
    expect(status).toBe('');
  });
});

describe('pdlc-init loop: declining every optional step', () => {
  it('leaves the repo exactly as scaffolded — one commit, checker-green, clean tree', () => {
    const root = scaffoldFixtureRepo('payments-declined');
    assertGreen(root);
    expect(gitLogSubjects(root)).toEqual(['pdlc(stream): bootstrap valuestream payments']);
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString();
    expect(status).toBe('');

    // Anti-invention: no charter/vision headings and no benchmarks dir exist
    // anywhere in the scaffolded tree — nothing was pre-seeded to decline.
    expect(readFile(root, 'stream.md')).not.toMatch(/## Charter|## North-star/);
    expect(readFile(root, 'products/checkout/product.md')).not.toMatch(/## Vision|## Target customers/);
    expect(fs.existsSync(path.join(root, 'products/checkout/benchmarks'))).toBe(false);
  });
});
