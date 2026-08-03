// pm-backlog-handoff-loop.test.ts — ticket 09's lifecycle proof: a Spec a
// human marks `ready` slices into tracer-bullet BacklogItems (pm-backlog),
// which pm-handoff then pushes external-effect-first. Mirrors
// test/pm-discovery-loop.test.ts's fixture/commit style; never a raw `git
// commit` outside the fixture's own bootstrap commit, and the one raw
// working-tree edit that models the PM's own `grilled -> ready` flip (landed
// via cmdSessionInit's dirty+green auto-recover, exactly like
// test/pdlc-sync-commit.test.ts's ready-edge guard tests).
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

import { cmdCommit, cmdRecover, cmdSessionInit } from '../repo-template/pdlc/pdlc-sync.mjs';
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

function headSha(root: string): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

/** Every `status: ready` Spec that has no BacklogItem linking it yet — mirrors pm-backlog step 2's grep-minus-backlink inbox exactly. */
function backlogInbox(root: string): string[] {
  const specFiles = execFileSync('git', ['ls-files', 'products/checkout/specs'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((f) => f.endsWith('.md') && !f.endsWith('index.md'));
  const readySpecs = specFiles.filter((relPath) => readFile(root, relPath).includes('status: ready'));
  const backlogFiles = execFileSync('git', ['ls-files', 'products/checkout/backlog'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((f) => f.endsWith('.md') && !f.endsWith('index.md'));
  const slicedSlugs = new Set(
    backlogFiles.map((relPath) => {
      const specLink = readFile(root, relPath).match(/^spec: (.+)$/m)?.[1] ?? '';
      return specLink.replace(/^\.\.\//, '').replace(/^specs\//, '');
    }),
  );
  return readySpecs.filter((relPath) => !slicedSlugs.has(relPath.replace(/^products\/checkout\/specs\//, '')));
}

function backlogItem(opts: {
  title: string;
  status: 'draft' | 'ready' | 'pushed' | 'dropped';
  specRel: string;
  trackerUrl?: string;
  whatToBuild?: string;
  acceptanceCriteria?: string[];
  blockedBy?: string;
  provenance?: string[];
}) {
  return [
    '---',
    'type: BacklogItem',
    `title: "${opts.title}"`,
    `description: "${opts.title}"`,
    `status: ${opts.status}`,
    `spec: ${opts.specRel}`,
    ...(opts.trackerUrl ? [`tracker_url: "${opts.trackerUrl}"`] : []),
    '---',
    '',
    '## What to build',
    '',
    opts.whatToBuild ?? opts.title,
    '',
    '## Acceptance criteria',
    '',
    ...(opts.acceptanceCriteria ?? ['- Works end to end.']),
    '',
    '## Blocked by',
    '',
    opts.blockedBy ?? 'Nothing.',
    '',
    '## Provenance',
    '',
    ...(opts.provenance ?? [`- ${opts.specRel}`]),
    '',
  ].join('\n');
}

const specRel = 'products/checkout/specs/cross-product-adoption.md';
const sliceARel = 'products/checkout/backlog/cross-slice-locale.md';
const sliceBRel = 'products/checkout/backlog/cross-slice-currency.md';

/**
 * Lands the fixture's cross-product-adoption Spec at status: ready via the
 * human-only path (grilled by cmdCommit, then the PM's own ready flip).
 * Neither kb_commit (cmdCommit step 4b) nor recover/session-init's
 * dirty+green auto-recover can land a ready flip (see
 * pdlc-sync-commit.test.ts's ready-edge guard tests) — the only real path
 * is pdlc-sync.mjs's `approve-ready <spec-id>` subcommand, gated on an
 * interactive TTY that a vitest worker process never has. A direct git
 * commit here stands in for that same human action, exactly the way a PM
 * would land it by hand if they skipped the CLI convenience entirely.
 */
async function landReadySpec(root: string) {
  writeFile(root, specRel, readFile(root, specRel).replace('status: draft', 'status: grilled'));
  const grill = await cmdCommit(root, { scope: 'products/checkout' });
  expect(grill.ok, JSON.stringify(grill)).toBe(true);
  assertGreen(root);

  writeFile(root, specRel, readFile(root, specRel).replace('status: grilled', 'status: ready'));
  execFileSync('git', ['add', '--', specRel], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'pdlc(checkout): update spec cross-product-adoption'], { cwd: root, stdio: 'pipe' });
  assertGreen(root);
}

describe('pm-backlog + pm-handoff loop: ready spec -> tracer-bullet slices -> external-effect-first push -> handed-off', () => {
  it('runs the whole pipeline tail as a sequence of conformant commits', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;

    // --- Spec lands at ready via the human-only edge ----------------------
    await landReadySpec(root);
    expect(backlogInbox(root)).toContain(specRel);

    // --- pm-backlog: slice into two tracer-bullet BacklogItems, one add commit each ---
    writeFile(
      root,
      sliceARel,
      backlogItem({
        title: 'Locale-aware pricing display',
        status: 'draft',
        specRel: '../specs/cross-product-adoption.md',
        whatToBuild: 'Render the cross-product pricing recommendation using the checkout locale.',
        provenance: [`- ${specRel}`, `- ${sliceARel}`],
      }),
    );
    writeFile(
      root,
      'products/checkout/backlog/index.md',
      readFile(root, 'products/checkout/backlog/index.md') + '* [Locale-aware pricing display](./cross-slice-locale.md) - tracer-bullet backlog item\n',
    );
    let result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): add backlogitem cross-slice-locale');
    assertGreen(root);

    writeFile(
      root,
      sliceBRel,
      backlogItem({
        title: 'Currency-aware pricing display',
        status: 'draft',
        specRel: '../specs/cross-product-adoption.md',
        whatToBuild: 'Render the cross-product pricing recommendation converted to the checkout currency.',
        blockedBy: `${sliceARel} (locale must land first).`,
        provenance: [`- ${specRel}`, `- ${sliceBRel}`],
      }),
    );
    writeFile(
      root,
      'products/checkout/backlog/index.md',
      readFile(root, 'products/checkout/backlog/index.md') + '* [Currency-aware pricing display](./cross-slice-currency.md) - tracer-bullet backlog item\n',
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): add backlogitem cross-slice-currency');
    assertGreen(root);

    // A spec whose slices already exist drops out of the inbox.
    expect(backlogInbox(root)).not.toContain(specRel);

    // --- PM accepts each item, one commit each, verb "update" -------------
    writeFile(root, sliceARel, readFile(root, sliceARel).replace('status: draft', 'status: ready'));
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): update backlogitem cross-slice-locale');
    assertGreen(root);

    writeFile(root, sliceBRel, readFile(root, sliceBRel).replace('status: draft', 'status: ready'));
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): update backlogitem cross-slice-currency');
    assertGreen(root);

    // --- pm-handoff: external-effect-first push, one item per commit ------
    // Simulated `gh issue create` already happened; the one write flips
    // both status and tracker_url together, in the same transaction.
    writeFile(
      root,
      sliceARel,
      readFile(root, sliceARel)
        .replace('status: ready', 'status: pushed')
        .replace('spec: ../specs/cross-product-adoption.md', 'spec: ../specs/cross-product-adoption.md\ntracker_url: "https://github.com/acme/checkout/issues/101"'),
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): push backlogitem cross-slice-locale');
    assertGreen(root);
    expect(readFile(root, sliceARel)).toContain('tracker_url: "https://github.com/acme/checkout/issues/101"');
    expect(result.message).toMatch(/Pdlc-Path: products\/checkout\/backlog\/cross-slice-locale\.md/);

    writeFile(
      root,
      sliceBRel,
      readFile(root, sliceBRel).replace('status: ready', 'status: pushed').replace('spec: ../specs/cross-product-adoption.md', 'spec: ../specs/cross-product-adoption.md\ntracker_url: "https://github.com/acme/checkout/issues/102"'),
    );
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): push backlogitem cross-slice-currency');
    assertGreen(root);

    // --- All slices pushed -> spec flips to handed-off, one commit --------
    writeFile(root, specRel, readFile(root, specRel).replace('status: ready', 'status: handed-off'));
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): update spec cross-product-adoption');
    assertGreen(root);

    const subjects = gitLogSubjects(root);
    expect(subjects).toContain('pdlc(checkout): add backlogitem cross-slice-locale');
    expect(subjects).toContain('pdlc(checkout): add backlogitem cross-slice-currency');
    expect(subjects).toContain('pdlc(checkout): push backlogitem cross-slice-locale');
    expect(subjects).toContain('pdlc(checkout): push backlogitem cross-slice-currency');
    expect(subjects).toContain('pdlc(checkout): update spec cross-product-adoption');
  });
});

describe('pm-backlog + pm-handoff loop: crash honesty around the external-effect-first push', () => {
  it('a pushed BacklogItem with no tracker_url is an L2 error — the crash-between-push-and-write window is never silently accepted', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    await landReadySpec(root);

    writeFile(
      root,
      sliceARel,
      backlogItem({ title: 'Locale-aware pricing display', status: 'draft', specRel: '../specs/cross-product-adoption.md' }),
    );
    writeFile(
      root,
      'products/checkout/backlog/index.md',
      readFile(root, 'products/checkout/backlog/index.md') + '* [Locale-aware pricing display](./cross-slice-locale.md) - tracer-bullet backlog item\n',
    );
    let result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    // gh issue create ran, but the crash landed BEFORE the tracker_url write
    // — never a real pm-handoff shape, but exactly the dishonest state the
    // gate must catch if it ever happened.
    writeFile(root, sliceARel, readFile(root, sliceARel).replace('status: draft', 'status: pushed'));
    const findings = runCheck(root, 'products/checkout');
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => /pushed BacklogItem requires "tracker_url"/.test(f.msg))).toBe(true);

    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
  });

  it('crash before the KB write: the item is still "ready" and still shows up by grep — nothing was silently lost', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    await landReadySpec(root);

    writeFile(
      root,
      sliceARel,
      backlogItem({ title: 'Locale-aware pricing display', status: 'draft', specRel: '../specs/cross-product-adoption.md' }),
    );
    writeFile(
      root,
      'products/checkout/backlog/index.md',
      readFile(root, 'products/checkout/backlog/index.md') + '* [Locale-aware pricing display](./cross-slice-locale.md) - tracer-bullet backlog item\n',
    );
    let result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    writeFile(root, sliceARel, readFile(root, sliceARel).replace('status: draft', 'status: ready'));
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    // "gh issue create" was never reached — no working-tree write at all.
    // The item is exactly where the inbox grep would find it.
    expect(readFile(root, sliceARel)).toContain('status: ready');
    const readyItems = execFileSync('git', ['grep', '-l', '^status: ready', '--', 'products/checkout/backlog'], { cwd: root, encoding: 'utf8' }).trim();
    expect(readyItems.split('\n')).toContain(sliceARel);
  });

  it('crash after the write but before the commit recovers via cmdSessionInit, exactly like the ready-edge human path', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;
    await landReadySpec(root);

    writeFile(
      root,
      sliceARel,
      backlogItem({ title: 'Locale-aware pricing display', status: 'draft', specRel: '../specs/cross-product-adoption.md' }),
    );
    writeFile(
      root,
      'products/checkout/backlog/index.md',
      readFile(root, 'products/checkout/backlog/index.md') + '* [Locale-aware pricing display](./cross-slice-locale.md) - tracer-bullet backlog item\n',
    );
    let result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    writeFile(root, sliceARel, readFile(root, sliceARel).replace('status: draft', 'status: ready'));
    result = await cmdCommit(root, { scope: 'products/checkout' });
    expect(result.ok, JSON.stringify(result)).toBe(true);

    // The push + write happened, but the process died before `git commit`.
    writeFile(
      root,
      sliceARel,
      readFile(root, sliceARel).replace('status: ready', 'status: pushed').replace('spec: ../specs/cross-product-adoption.md', 'spec: ../specs/cross-product-adoption.md\ntracker_url: "https://github.com/acme/checkout/issues/201"'),
    );

    const recover = await cmdSessionInit(root);
    expect(recover.recovery).toBe('recovered');
    assertGreen(root);
    expect(readFile(root, sliceARel)).toContain('status: pushed');
    expect(readFile(root, sliceARel)).toContain('tracker_url: "https://github.com/acme/checkout/issues/201"');
  });
});

describe('pm-backlog + pm-handoff loop: negative — a guarded ready-edge refusal keeps the spec out of the backlog inbox', () => {
  it('a refused agent-side grilled -> ready flip leaves the spec at grilled, invisible to the "status: ready" inbox grep', async () => {
    repo = makeSyncRepo();
    const root = repo.repoRoot;

    writeFile(root, specRel, readFile(root, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(root, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);

    const before = headSha(root);
    writeFile(root, specRel, readFile(root, specRel).replace('status: grilled', 'status: ready'));
    const refused = await cmdCommit(root, { scope: 'products/checkout' });
    expect(refused.ok).toBe(false);
    expect(refused.state).toBe('refused');
    expect(headSha(root)).toBe(before);

    // cmdCommit staged the mount (step 2) before the 4b guard refused it, but
    // per finding 3 it unstages the mount again on refusal — nothing is left
    // staged for a later recover pass to pick up. HEAD — what pm-backlog's
    // inbox grep actually reads over a clean checkout — never moved either:
    // this spec specifically never shows up as ready at HEAD.
    const cachedOut = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }).trim();
    expect(cachedOut).toBe('');

    let specAtHeadIsReady = true;
    try {
      execFileSync('git', ['grep', '-q', '^status: ready', 'HEAD', '--', specRel], { cwd: root, stdio: 'pipe' });
    } catch {
      specAtHeadIsReady = false;
    }
    expect(specAtHeadIsReady).toBe(false);

    // Regression: the refused flip is still sitting dirty (unstaged) in the
    // working tree. Neither cmdRecover nor cmdSessionInit's dirty+green
    // auto-recover may sweep it into a commit on the next pass — both must
    // refuse as needs-human, and HEAD must still not move.
    const recover = await cmdRecover(root);
    expect(recover.ok).toBe(false);
    expect(recover.state).toBe('needs-human');
    expect(headSha(root)).toBe(before);

    const sessionInit = await cmdSessionInit(root);
    expect(sessionInit.state).toBe('needs-human');
    expect(headSha(root)).toBe(before);
    expect(readFile(root, specRel)).toMatch(/status: ready/); // still dirty, untouched
  });
});
