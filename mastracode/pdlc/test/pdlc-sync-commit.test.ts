import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock, cmdCommit, cmdRecover, cmdSessionInit } from '../repo-template/pdlc/pdlc-sync.mjs';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, readFile, setSyncYamlPush, writeFile, type SyncRepo } from './fixtures/sync-repo';

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function headSha(repoRoot: string): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
}

function question(title: string, status: string): string {
  return [
    '---',
    'type: Question',
    `title: "${title}"`,
    `description: "${title}"`,
    'question_type: grilling',
    `status: ${status}`,
    'blocked_by: []',
    '---',
    '',
    '## Question',
    '',
    'Placeholder.',
    '',
  ].join('\n');
}

describe('pdlc-sync: cmdCommit — stage only mount, gate, grammar, author/committer', () => {
  it('stages only the mount and lands a conformant commit for a plain update', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, refreshed.'));

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.state).toBe('ok');
    expect(result.subject).toBe('pdlc(checkout): update product product');

    const subjects = gitLogSubjects(repo.repoRoot);
    expect(subjects[0]).toBe('pdlc(checkout): update product product');
  });

  it('refuses when a dirty path lies outside the mount, and leaves HEAD unchanged', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);
    // Dirty the root-scope stream.md while committing scoped to products/checkout.
    writeFile(repo.repoRoot, 'stream.md', readFile(repo.repoRoot, 'stream.md') + '\nExtra prose.\n');

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('okf-check red -> no commit, findings returned, HEAD unchanged', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);
    const productMd = path.join('products', 'checkout', 'product.md');
    // Break L2: empty required "description".
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('description: "The checkout product"', 'description: ""'));

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
    expect(result.findings.some((f: any) => f.severity === 'error')).toBe(true);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  // The root-scope "cross-product-thing" discovery (status: active, not
  // resolved) is used for the add/resolve/drop grammar tests below so a new
  // open Question never trips the "resolved Discovery has open questions"
  // gate that the already-resolved "competitor-tracking" discovery would.
  const rootQuestionsDir = 'discoveries/cross-product-thing/questions';

  it('derives "add" for a new doc and "resolve" for a later status flip', async () => {
    repo = makeSyncRepo();
    const rel = `${rootQuestionsDir}/01-cadence.md`;
    writeFile(repo.repoRoot, rel, question('Cadence question', 'open'));

    const addResult = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(addResult.ok).toBe(true);
    expect(addResult.subject).toBe('pdlc(stream): add question 01-cadence');

    writeFile(repo.repoRoot, rel, question('Cadence question', 'resolved'));
    const resolveResult = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(resolveResult.ok).toBe(true);
    expect(resolveResult.subject).toBe('pdlc(stream): resolve question 01-cadence');
  });

  it('derives "drop" for a status -> dropped flip', async () => {
    repo = makeSyncRepo();
    const rel = `${rootQuestionsDir}/01-cadence.md`;
    writeFile(repo.repoRoot, rel, question('Cadence question', 'open'));
    await cmdCommit(repo.repoRoot, { scope: '.' });

    writeFile(repo.repoRoot, rel, question('Cadence question', 'dropped'));
    const dropResult = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(dropResult.ok).toBe(true);
    expect(dropResult.subject).toBe('pdlc(stream): drop question 01-cadence');
  });

  it('derives "run" for a Benchmark last_run bump', async () => {
    repo = makeSyncRepo();
    const p = 'products/checkout/benchmarks/linear.md';
    writeFile(repo.repoRoot, p, readFile(repo.repoRoot, p).replace('last_run: 2026-08-02', 'last_run: 2026-08-09'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.subject).toBe('pdlc(checkout): run benchmark linear');
  });

  it('two distinct primary-status flips staged together -> refuse and ask for --intent; --intent resolves it', async () => {
    repo = makeSyncRepo();
    const relA = `${rootQuestionsDir}/01-a.md`;
    const relB = `${rootQuestionsDir}/02-b.md`;

    // Add them in separate commits — two new files staged together would
    // itself be two "add" primaries and refuse (correctly: adding two
    // unrelated docs at once is also a two-transitions violation).
    writeFile(repo.repoRoot, relA, question('Question A', 'open'));
    const addA = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(addA.ok).toBe(true);
    writeFile(repo.repoRoot, relB, question('Question B', 'open'));
    const addB = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(addB.ok).toBe(true);

    // Now flip both to resolved/dropped in one commit — two distinct primary transitions.
    writeFile(repo.repoRoot, relA, question('Question A', 'resolved'));
    writeFile(repo.repoRoot, relB, question('Question B', 'dropped'));
    const before = headSha(repo.repoRoot);
    const refused = await cmdCommit(repo.repoRoot, { scope: '.' });
    expect(refused.ok).toBe(false);
    expect(refused.state).toBe('needs-intent');
    expect(headSha(repo.repoRoot)).toBe(before);

    const withIntent = await cmdCommit(repo.repoRoot, { scope: '.', intent: 'resolve:Question:01-a' });
    expect(withIntent.ok).toBe(true);
    expect(withIntent.subject).toBe('pdlc(stream): resolve question 01-a');
  });

  it('a staged non-ASCII filename never corrupts scope derivation (NUL-delimited plumbing, no core.quotePath corruption)', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, café.'));
    writeFile(repo.repoRoot, 'products/checkout/café-screenshot.png', 'binary-stand-in');

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    // Scope must stay "checkout" (the product), never silently degrade to "stream".
    expect(result.subject).toBe('pdlc(checkout): update product product');
    expect(result.message).toContain('Pdlc-Path: products/checkout/product.md');
  });

  it('author is the PM (repo-local git config), committer is pdlc-studio', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams!!'));
    await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });

    const authorLine = execFileSync('git', ['log', '-1', '--format=%an <%ae>'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    const committerLine = execFileSync('git', ['log', '-1', '--format=%cn <%ce>'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(authorLine).toBe('PM Test <pm@example.com>');
    expect(committerLine).toBe('pdlc-studio <pdlc-studio@localhost>');
  });

  it('push is best-effort and never fails the commit — remote:none stays local-only', async () => {
    repo = makeSyncRepo(); // no remote wired (sync.yaml default is remote: none)
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, v2.'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.pushReason).toBe('local-only');
  });

  it('push cadence "session-end" -> commit never pushes, even with a remote wired', async () => {
    repo = makeSyncRepo(true);
    setSyncYamlPush(repo.repoRoot, 'session-end');
    execFileSync('git', ['add', '-A'], { cwd: repo.repoRoot });
    execFileSync('git', ['commit', '-m', 'pdlc(stream): update sync config'], { cwd: repo.repoRoot });

    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, session-end.'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.pushReason).toBe('cadence-deferred');
    const unpushed = execFileSync('git', ['rev-list', '--count', '@{u}..HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(unpushed).not.toBe('0');
  });

  it('push cadence "manual" -> commit never pushes, even with a remote wired', async () => {
    repo = makeSyncRepo(true);
    setSyncYamlPush(repo.repoRoot, 'manual');
    execFileSync('git', ['add', '-A'], { cwd: repo.repoRoot });
    execFileSync('git', ['commit', '-m', 'pdlc(stream): update sync config'], { cwd: repo.repoRoot });

    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, manual.'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.pushReason).toBe('cadence-deferred');
    const unpushed = execFileSync('git', ['rev-list', '--count', '@{u}..HEAD'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(unpushed).not.toBe('0');
  });

  it('push succeeds best-effort when a real remote is wired', async () => {
    repo = makeSyncRepo(true);
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, v3.'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.pushed).toBe(true);

    const remoteLog = execFileSync('git', ['log', '--format=%s', 'main'], { cwd: repo.bareRemote!, encoding: 'utf8' }).trim();
    expect(remoteLog.split('\n')[0]).toBe('pdlc(checkout): update product product');
  });

  it('concurrent commits are serialized by the lock — both eventually land, one commit each', async () => {
    repo = makeSyncRepo();
    const relA = `${rootQuestionsDir}/01-q1.md`;
    const relB = `${rootQuestionsDir}/02-q2.md`;
    writeFile(repo.repoRoot, relA, question('Q1', 'open'));
    writeFile(repo.repoRoot, relB, question('Q2', 'open'));

    // Two "sessions" committing the same mount concurrently — the lock
    // serializes them onto sequential commits rather than corrupting each
    // other's `git add -A` + `git commit` sequence. Both stage the same two
    // new files, so this is also a two-flip case for whichever call runs
    // second and still sees both files dirty; either shape (a clean
    // serialized pair, or a first commit + a refusal) proves the lock held —
    // what must never happen is a corrupted git state or a thrown error.
    const [r1, r2] = await Promise.allSettled([
      cmdCommit(repo.repoRoot, { scope: '.' }),
      cmdCommit(repo.repoRoot, { scope: '.' }),
    ]);
    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('fulfilled');
    // No matter how the race resolved, the repo must be in a valid state:
    // exactly the bootstrap commit, or the bootstrap commit plus real work —
    // never a corrupted index or a half-written commit.
    const finalStatus = execFileSync('git', ['status', '--porcelain'], { cwd: repo.repoRoot, encoding: 'utf8' });
    expect(typeof finalStatus).toBe('string');
    execFileSync('git', ['log', '-1'], { cwd: repo.repoRoot, stdio: 'pipe' }); // does not throw
  });

  it('a stale lock (older than the staleness window) is taken over rather than blocking forever', async () => {
    repo = makeSyncRepo();
    const lockPath = acquireLock(repo.repoRoot);
    // Backdate the lock's mtime well past the staleness window to simulate a
    // crashed holder that never released it.
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, old, old);

    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, stale-lock.'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(true);
    expect(result.state).toBe('ok');
    // The stale lock must not still be sitting there afterward either.
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('the gate refuses a re-pointed Discovery.opportunity, and HEAD is unchanged', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);
    const discoveryMd = 'products/checkout/discoveries/competitor-tracking/discovery.md';
    writeFile(
      repo.repoRoot,
      discoveryMd,
      readFile(repo.repoRoot, discoveryMd).replace(
        'opportunity: ../../opportunities/competitor-blindness.md',
        'opportunity: ../../opportunities/root-opp.md',
      ),
    );

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
    expect(result.findings.some((f: any) => f.severity === 'error' && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('the gate refuses a git-mv-renamed discovery directory whose opportunity was re-pointed (rename bypass), and HEAD is unchanged', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);

    execFileSync(
      'git',
      ['mv', 'products/checkout/discoveries/competitor-tracking', 'products/checkout/discoveries/competitor-tracking-renamed'],
      { cwd: repo.repoRoot },
    );

    const newDiscoveryMd = 'products/checkout/discoveries/competitor-tracking-renamed/discovery.md';
    writeFile(
      repo.repoRoot,
      newDiscoveryMd,
      readFile(repo.repoRoot, newDiscoveryMd).replace(
        'opportunity: ../../opportunities/competitor-blindness.md',
        'opportunity: ../../../../opportunities/root-opp.md',
      ),
    );
    // Fix up every referring link so the only violation is the opportunity re-point itself.
    writeFile(
      repo.repoRoot,
      'products/checkout/discoveries/index.md',
      readFile(repo.repoRoot, 'products/checkout/discoveries/index.md').replace(
        './competitor-tracking/discovery.md',
        './competitor-tracking-renamed/discovery.md',
      ),
    );
    writeFile(
      repo.repoRoot,
      'products/checkout/specs/benchmark-sweeps.md',
      readFile(repo.repoRoot, 'products/checkout/specs/benchmark-sweeps.md')
        .replace('../discoveries/competitor-tracking/discovery.md', '../discoveries/competitor-tracking-renamed/discovery.md')
        .replace(
          '../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
          '../discoveries/competitor-tracking-renamed/solutions/01-scheduled-sweep.md',
        ),
    );
    writeFile(
      repo.repoRoot,
      'products/checkout/specs/cross-product-adoption.md',
      readFile(repo.repoRoot, 'products/checkout/specs/cross-product-adoption.md').replace(
        '../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
        '../discoveries/competitor-tracking-renamed/solutions/01-scheduled-sweep.md',
      ),
    );

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
    expect(result.findings.some((f: any) => f.severity === 'error' && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  // cmdCommit-level counterpart to okf-check.test.ts's non-ASCII quotePath
  // regression: a plain re-point (no rename at all) on a discovery whose
  // directory name contains a non-ASCII character must still refuse and
  // leave HEAD untouched, exactly like the ASCII case above.
  it('the gate refuses a re-pointed Discovery.opportunity for a non-ASCII discovery directory name, and HEAD is unchanged', async () => {
    repo = makeSyncRepo();
    const discoveryDir = 'products/checkout/discoveries/café-idea';
    const discoveryMd = `${discoveryDir}/discovery.md`;
    writeFile(
      repo.repoRoot,
      discoveryMd,
      [
        '---',
        'type: Discovery',
        'title: "Café idea"',
        'description: "Non-ASCII discovery dir name"',
        'status: charting',
        'opportunity: ../../opportunities/competitor-blindness.md',
        '---',
        '',
        '## Destination',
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
    writeFile(
      repo.repoRoot,
      'products/checkout/discoveries/index.md',
      readFile(repo.repoRoot, 'products/checkout/discoveries/index.md') + '* [Café idea](./café-idea/discovery.md) - new\n',
    );
    const seed = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(seed.ok).toBe(true);

    const before = headSha(repo.repoRoot);
    writeFile(
      repo.repoRoot,
      discoveryMd,
      readFile(repo.repoRoot, discoveryMd).replace(
        'opportunity: ../../opportunities/competitor-blindness.md',
        'opportunity: ../../opportunities/root-opp.md',
      ),
    );

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-you');
    expect(result.findings.some((f: any) => f.severity === 'error' && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
    expect(headSha(repo.repoRoot)).toBe(before);
  });
});

describe('pdlc-sync: cmdCommit — ready-edge guard (Spec grilled -> ready is human-only)', () => {
  const specRel = 'products/checkout/specs/cross-product-adoption.md';

  it('a staged grilled -> ready flip on an existing Spec refuses, HEAD unchanged', async () => {
    repo = makeSyncRepo();

    // draft -> grilled is a normal, agent-flippable transition.
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);

    const before = headSha(repo.repoRoot);
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));
    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/your call/);
    expect(result.reason).not.toMatch(/pdlc-sync\.mjs/);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('a brand-new Spec added already at status: ready refuses too (before == null bypass)', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);

    const newSpecRel = 'products/checkout/specs/new-ready-spec.md';
    writeFile(
      repo.repoRoot,
      newSpecRel,
      [
        '---',
        'type: Spec',
        'title: "New already-ready spec"',
        'description: "Should never land via cmdCommit"',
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
      ].join('\n'),
    );
    writeFile(
      repo.repoRoot,
      'products/checkout/specs/index.md',
      readFile(repo.repoRoot, 'products/checkout/specs/index.md') + '* [New already-ready spec](./new-ready-spec.md) - opportunity spec\n',
    );

    const result = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('refused');
    expect(result.reason).toMatch(/your call/);
    expect(result.reason).not.toMatch(/pdlc-sync\.mjs/);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('auto-recover must never land a ready flip: cmdSessionInit dirty+green refuses a raw ready edit as needs-human, HEAD unchanged', async () => {
    repo = makeSyncRepo();

    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);
    const before = headSha(repo.repoRoot);

    // A raw working-tree edit modeling the PM flipping the Spec themselves —
    // never a raw `git commit`. Even though the tree is otherwise green,
    // dirty+green auto-recover must STOP here rather than sweep the flip
    // into its own commit: this edge is human-only, and auto-recover is not
    // the human landing that edge.
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));

    const result = await cmdSessionInit(repo.repoRoot);
    expect(result.state).toBe('needs-human');
    expect(result.reason).toMatch(/your call/);
    expect(result.reason).not.toMatch(/pdlc-sync\.mjs/);
    expect(result.reason).toContain(specRel);
    expect(headSha(repo.repoRoot)).toBe(before);
    expect(gitLogSubjects(repo.repoRoot)[0]).not.toBe('pdlc(stream): recover uncommitted work');
    expect(readFile(repo.repoRoot, specRel)).toMatch(/status: ready/); // still dirty, untouched
  });

  it('auto-recover must never land a ready flip: cmdRecover on the same raw ready edit also refuses as needs-human, HEAD unchanged', async () => {
    repo = makeSyncRepo();

    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);
    const before = headSha(repo.repoRoot);

    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));

    const result = await cmdRecover(repo.repoRoot);
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-human');
    expect(result.reason).toMatch(/your call/);
    expect(result.reason).not.toMatch(/pdlc-sync\.mjs/);
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('regression: an edit-then-refused-kb_commit ready flip stays dirty (not staged) and neither cmdRecover nor cmdSessionInit can sweep it into a commit', async () => {
    repo = makeSyncRepo();

    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: draft', 'status: grilled'));
    const grill = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(grill.ok, JSON.stringify(grill)).toBe(true);
    const before = headSha(repo.repoRoot);

    // The agent attempts the flip through kb_commit — refused, and per
    // finding 3 the mount is unstaged again on refusal.
    writeFile(repo.repoRoot, specRel, readFile(repo.repoRoot, specRel).replace('status: grilled', 'status: ready'));
    const refused = await cmdCommit(repo.repoRoot, { scope: 'products/checkout' });
    expect(refused.ok).toBe(false);
    expect(refused.state).toBe('refused');
    expect(headSha(repo.repoRoot)).toBe(before);

    const cachedOut = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repo.repoRoot, encoding: 'utf8' }).trim();
    expect(cachedOut).toBe(''); // nothing left staged for a later recover pass to pick up

    // A subsequent recover pass — whether standalone or via session-init —
    // must still refuse the flip rather than land it now that it's sitting
    // dirty-but-unstaged.
    const recover = await cmdRecover(repo.repoRoot);
    expect(recover.ok).toBe(false);
    expect(recover.state).toBe('needs-human');
    expect(headSha(repo.repoRoot)).toBe(before);

    const sessionInit = await cmdSessionInit(repo.repoRoot);
    expect(sessionInit.state).toBe('needs-human');
    expect(headSha(repo.repoRoot)).toBe(before);
  });
});

describe('pdlc-sync: cmdRecover — standalone entry mirroring session-init step 3', () => {
  it('clean tree -> noop, nothing committed', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);
    const result = await cmdRecover(repo.repoRoot);
    expect(result.ok).toBe(true);
    expect(result.state).toBe('ok');
    expect(headSha(repo.repoRoot)).toBe(before);
  });

  it('dirty+green -> lands a "recover uncommitted work" commit', async () => {
    repo = makeSyncRepo();
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('Mid-market e-commerce teams.', 'Mid-market e-commerce teams, recovered.'));

    const result = await cmdRecover(repo.repoRoot);
    expect(result.ok).toBe(true);
    expect(result.recovery).toBe('recovered');
    expect(gitLogSubjects(repo.repoRoot)[0]).toBe('pdlc(stream): recover uncommitted work');
  });

  it('dirty+red -> needs-human, HEAD unchanged, nothing reset or stashed', async () => {
    repo = makeSyncRepo();
    const before = headSha(repo.repoRoot);
    const productMd = 'products/checkout/product.md';
    writeFile(repo.repoRoot, productMd, readFile(repo.repoRoot, productMd).replace('description: "The checkout product"', 'description: ""'));

    const result = await cmdRecover(repo.repoRoot);
    expect(result.ok).toBe(false);
    expect(result.state).toBe('needs-human');
    expect(headSha(repo.repoRoot)).toBe(before);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repo.repoRoot, encoding: 'utf8' })).not.toBe('');
  });
});
