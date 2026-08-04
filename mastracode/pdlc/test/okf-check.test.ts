import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCheck, CHECKER_VERSION } from '../repo-template/pdlc/okf-check.mjs';
import { writeConformantRepo } from './fixtures/conformant-repo';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));
const checkerPath = path.join(repoTemplateDir, 'pdlc', 'okf-check.mjs');

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'okf-check-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function corrupt(mutate: (dir: string) => void) {
  writeConformantRepo(tmpDir, repoTemplateDir);
  mutate(tmpDir);
}

describe('okf-check: CHECKER_VERSION', () => {
  it('is exported as a semver string', () => {
    expect(CHECKER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('okf-check: conformant fixture', () => {
  it('is green (no errors) at root scope', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);
  });

  it('is green (no errors) scoped to the product mount', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const findings = runCheck(tmpDir, 'products/checkout');
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);
  });

  it('exits 0 via the CLI at root scope', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    expect(() => execFileSync('node', [checkerPath], { cwd: tmpDir, stdio: 'pipe' })).not.toThrow();
  });

  it('exits 0 via the CLI scoped to the product mount', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    expect(() =>
      execFileSync('node', [checkerPath, '--scope', 'products/checkout'], { cwd: tmpDir, stdio: 'pipe' }),
    ).not.toThrow();
  });
});

describe('okf-check: L0 base OKF', () => {
  it('fails when a doc has no frontmatter', () => {
    corrupt((dir) => {
      fs.writeFileSync(path.join(dir, 'products/checkout/evidence/trial-stalls.md'), 'Just prose, no frontmatter.\n');
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((f: any) => f.layer === 0)).toBe(true);
  });

  it('fails when a non-bundle-root index.md carries frontmatter', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/evidence/index.md');
      fs.writeFileSync(p, '---\ntype: Evidence\n---\n' + fs.readFileSync(p, 'utf8'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 0 && f.severity === 'error')).toBe(true);
  });

  it('fails on a banned log.md', () => {
    corrupt((dir) => {
      fs.writeFileSync(path.join(dir, 'products/checkout/log.md'), '# log\n');
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 0 && f.severity === 'error' && f.path.endsWith('log.md'))).toBe(true);
  });
});

describe('okf-check: L1 registry', () => {
  it('fails on an unregistered type', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/evidence/trial-stalls.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('type: Evidence', 'type: Nonsense'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 1 && f.severity === 'error' && /unregistered type/.test(f.msg))).toBe(true);
  });

  it('fails when a doc sits outside its registered dirs', () => {
    corrupt((dir) => {
      const from = path.join(dir, 'products/checkout/evidence/trial-stalls.md');
      const to = path.join(dir, 'products/checkout/research/trial-stalls.md');
      fs.renameSync(from, to);
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 1 && f.severity === 'error')).toBe(true);
  });

  it('fails on a non-kebab filename outside discovery/research/interview dirs', () => {
    corrupt((dir) => {
      const from = path.join(dir, 'products/checkout/evidence/trial-stalls.md');
      const to = path.join(dir, 'products/checkout/evidence/TrialStalls.md');
      fs.renameSync(from, to);
      // fix the index bullet so this stays an L1-only failure
      const idx = path.join(dir, 'products/checkout/evidence/index.md');
      fs.writeFileSync(idx, fs.readFileSync(idx, 'utf8').replace('trial-stalls.md', 'TrialStalls.md'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 1 && f.severity === 'error' && /kebab-case/.test(f.msg))).toBe(true);
  });

  it('fails when a Spec is placed in the root (stream) bundle', () => {
    corrupt((dir) => {
      fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'specs/rogue.md'),
        [
          '---',
          'type: Spec',
          'title: "Rogue spec"',
          'description: "A spec that should never live at root"',
          'status: draft',
          'discovery: ../discoveries/cross-product-thing/discovery.md',
          'opportunity: ../opportunities/root-opp.md',
          'solution: ../discoveries/cross-product-thing/discovery.md',
          '---',
          '',
        ].join('\n'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 1 && f.severity === 'error')).toBe(true);
  });

  it('fails when "stream" is used as a product directory name', () => {
    corrupt((dir) => {
      fs.mkdirSync(path.join(dir, 'products/stream'), { recursive: true });
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 1 && f.severity === 'error' && /reserved word/.test(f.msg)),
    ).toBe(true);
  });

  it('fails when the root bundle contains a backlog/ directory', () => {
    corrupt((dir) => {
      fs.mkdirSync(path.join(dir, 'backlog'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'backlog/index.md'), '');
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 1 && f.severity === 'error' && /backlog/.test(f.msg)),
    ).toBe(true);
  });
});

describe('okf-check: L2 fields', () => {
  it('fails on a missing required field', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/outcomes/activation.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('metric: "weekly_activated_teams_pct"\n', ''));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /metric/.test(f.msg))).toBe(true);
  });

  it('fails on a value outside the closed status enum', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/product.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('status: active', 'status: bogus'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /closed set/.test(f.msg))).toBe(true);
  });

  it('fails when a concluded Experiment is missing result/run_at', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/experiments/01-prototype-test.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('result: refuted\n', ''));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /result/.test(f.msg))).toBe(true);
  });

  it('fails when a concluded Experiment has a result outside the closed set', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/experiments/01-prototype-test.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('result: refuted\n', 'result: bogus-value\n'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some(
        (f: any) =>
          f.layer === 2 &&
          f.severity === 'error' &&
          f.msg === '"result: bogus-value" is not in the closed set [supported, refuted, inconclusive]',
      ),
    ).toBe(true);
  });

  it('is green when a concluded Experiment has result: refuted', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);
  });

  it('fails when a resolved Discovery has an open question', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/questions/01-should-we-track-competitors.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('status: resolved', 'status: open'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /open question/.test(f.msg))).toBe(true);
  });

  it('fails when a resolved Discovery leaves "## Not yet specified" non-empty', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/discovery.md');
      fs.writeFileSync(
        p,
        fs.readFileSync(p, 'utf8').replace('## Not yet specified\n\n## Out of scope', '## Not yet specified\n\nStill fuzzy on rollout.\n\n## Out of scope'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /Not yet specified/.test(f.msg))).toBe(true);
  });

  it('fails when outcome: pivoted is missing superseded_by', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/discovery.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('outcome: promoted', 'outcome: pivoted'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /superseded_by/.test(f.msg))).toBe(true);
  });

  it('fails when a resolved Discovery has a value outside the closed outcome enum', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/discovery.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('outcome: promoted', 'outcome: bogus'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /closed set/.test(f.msg))).toBe(true);
  });

  it('fails when an Evidence doc has a value outside the closed strength enum', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/evidence/trial-stalls.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('strength: emerging', 'strength: bogus'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /closed set/.test(f.msg))).toBe(true);
  });

  it('fails when a pushed BacklogItem is missing tracker_url', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/backlog/benchmark-sweeps-slice.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('tracker_url: "https://github.com/example/checkout/issues/42"\n', ''));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /tracker_url/.test(f.msg))).toBe(true);
  });

  it('fails when a promoted Solution has no linking Spec', () => {
    corrupt((dir) => {
      // both fixture Specs reference the same Solution — unlink it from both so no Spec links it
      for (const rel of ['products/checkout/specs/benchmark-sweeps.md', 'products/checkout/specs/cross-product-adoption.md']) {
        const specPath = path.join(dir, rel);
        fs.writeFileSync(
          specPath,
          fs
            .readFileSync(specPath, 'utf8')
            .replace('solution: ../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md', 'solution: ""'),
        );
      }
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /promoted Solution/.test(f.msg)),
    ).toBe(true);
  });

  it('is a warning, not an error, when an immutable Research doc is modified after its creating commit', () => {
    corrupt((dir) => {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: dir });
      const p = path.join(dir, 'products/checkout/research/2026-08-01-market-scan.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8') + '\nA correction.\n');
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'edit research'], { cwd: dir });
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);
    expect(
      findings.some((f: any) => f.layer === 2 && f.severity === 'warning' && /immutable/.test(f.msg)),
    ).toBe(true);
  });

  it('silently skips the immutability check when there is no git history', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/research/2026-08-01-market-scan.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8') + '\nAn edit with no git repo present.\n');
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => /immutable/.test(f.msg))).toBe(false);
  });
});

describe('okf-check: L2 opportunity-link immutability (Discovery.opportunity)', () => {
  const discoveryRel = 'products/checkout/discoveries/competitor-tracking/discovery.md';

  function initGit(dir: string) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: dir });
  }

  it('errors when a committed Discovery.opportunity is re-pointed', () => {
    corrupt((dir) => {
      initGit(dir);
      const p = path.join(dir, discoveryRel);
      fs.writeFileSync(
        p,
        fs.readFileSync(p, 'utf8').replace('opportunity: ../../opportunities/competitor-blindness.md', 'opportunity: ../../opportunities/root-opp.md'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => f.layer === 2 && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
  });

  it('is green when opportunity is unchanged since its creating commit', () => {
    corrupt((dir) => {
      initGit(dir);
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => /opportunity link is a discovery's identity/.test(f.msg))).toBe(false);
  });

  // Renaming the discovery's directory and re-pointing `opportunity:` in the
  // same or a later step is the "rename bypass" of the immutability rule:
  // without `--follow` (and staged-rename resolution), `creatingCommitOf`
  // would see the renamed path as brand new (no creating commit yet) and
  // silently wave the re-point through.
  function renameCompetitorTrackingAndRepoint(dir: string) {
    execFileSync(
      'git',
      ['mv', 'products/checkout/discoveries/competitor-tracking', 'products/checkout/discoveries/competitor-tracking-renamed'],
      { cwd: dir },
    );
    const newDiscoveryMd = path.join(dir, 'products/checkout/discoveries/competitor-tracking-renamed/discovery.md');
    fs.writeFileSync(
      newDiscoveryMd,
      fs
        .readFileSync(newDiscoveryMd, 'utf8')
        .replace('opportunity: ../../opportunities/competitor-blindness.md', 'opportunity: ../../../../opportunities/root-opp.md'),
    );
    // Fix up every referring link so the only violation left is the
    // opportunity re-point itself.
    const discoveriesIndex = path.join(dir, 'products/checkout/discoveries/index.md');
    fs.writeFileSync(
      discoveriesIndex,
      fs.readFileSync(discoveriesIndex, 'utf8').replace('./competitor-tracking/discovery.md', './competitor-tracking-renamed/discovery.md'),
    );
    const benchmarkSweeps = path.join(dir, 'products/checkout/specs/benchmark-sweeps.md');
    fs.writeFileSync(
      benchmarkSweeps,
      fs
        .readFileSync(benchmarkSweeps, 'utf8')
        .replace('../discoveries/competitor-tracking/discovery.md', '../discoveries/competitor-tracking-renamed/discovery.md')
        .replace(
          '../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
          '../discoveries/competitor-tracking-renamed/solutions/01-scheduled-sweep.md',
        ),
    );
    const crossProductAdoption = path.join(dir, 'products/checkout/specs/cross-product-adoption.md');
    fs.writeFileSync(
      crossProductAdoption,
      fs
        .readFileSync(crossProductAdoption, 'utf8')
        .replace(
          '../discoveries/competitor-tracking/solutions/01-scheduled-sweep.md',
          '../discoveries/competitor-tracking-renamed/solutions/01-scheduled-sweep.md',
        ),
    );
  }

  it('errors when a rename+re-point already landed as a prior commit (creatingCommitOf --follow)', () => {
    corrupt((dir) => {
      initGit(dir);
      renameCompetitorTrackingAndRepoint(dir);
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'rename discovery dir and re-point opportunity'], { cwd: dir });
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => f.layer === 2 && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
  });

  it('errors when the rename is only staged (not yet committed) alongside the re-point', () => {
    corrupt((dir) => {
      initGit(dir);
      // git mv stages the rename; the frontmatter/link edits above are left
      // as uncommitted working-tree changes. --follow alone cannot see a
      // staged-only rename — this exercises the `git diff --cached -M`
      // staged-rename resolution.
      renameCompetitorTrackingAndRepoint(dir);
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => f.layer === 2 && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
  });

  it('skips uncommitted new discoveries (no creating commit yet)', () => {
    corrupt((dir) => {
      initGit(dir);
      const dsDir = path.join(dir, 'products/checkout/discoveries/fresh-one');
      fs.mkdirSync(dsDir, { recursive: true });
      fs.writeFileSync(
        path.join(dsDir, 'discovery.md'),
        [
          '---',
          'type: Discovery',
          'title: "Fresh"',
          'description: "Fresh discovery"',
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
      fs.writeFileSync(
        path.join(dir, 'products/checkout/discoveries/index.md'),
        fs.readFileSync(path.join(dir, 'products/checkout/discoveries/index.md'), 'utf8') +
          '* [Fresh](./fresh-one/discovery.md) - new\n',
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => /opportunity link is a discovery's identity/.test(f.msg))).toBe(false);
  });

  // Regression for the quotePath blindness: with core.quotePath left at its
  // git default (true), `--name-status` (no `-z`) octal-escapes any
  // non-ASCII path — e.g. "café-idea" becomes "caf\303\251-idea" in the
  // status line — which made creatingCommitOf/renameMapFromDiff hand
  // frontmatterAtCommit a garbled path, `git show` 404, and checkL2
  // short-circuit silently. These mirror the ASCII re-point case above and
  // the rename-bypass cases below with a non-ASCII discovery directory.
  function addCafeDiscovery(dir: string) {
    const dsDir = path.join(dir, 'products/checkout/discoveries/café-idea');
    fs.mkdirSync(dsDir, { recursive: true });
    fs.writeFileSync(
      path.join(dsDir, 'discovery.md'),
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
    fs.writeFileSync(
      path.join(dir, 'products/checkout/discoveries/index.md'),
      fs.readFileSync(path.join(dir, 'products/checkout/discoveries/index.md'), 'utf8') +
        '* [Café idea](./café-idea/discovery.md) - new\n',
    );
  }

  it('errors on a plain re-point (no rename) for a non-ASCII discovery directory name', () => {
    corrupt((dir) => {
      initGit(dir);
      addCafeDiscovery(dir);
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'add café-idea discovery'], { cwd: dir });
      const p = path.join(dir, 'products/checkout/discoveries/café-idea/discovery.md');
      fs.writeFileSync(
        p,
        fs.readFileSync(p, 'utf8').replace('opportunity: ../../opportunities/competitor-blindness.md', 'opportunity: ../../opportunities/root-opp.md'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => f.layer === 2 && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
  });

  it('errors when a git-mv rename + re-point lands for a non-ASCII discovery directory name (rename-bypass regression)', () => {
    corrupt((dir) => {
      initGit(dir);
      addCafeDiscovery(dir);
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'add café-idea discovery'], { cwd: dir });

      execFileSync(
        'git',
        ['mv', 'products/checkout/discoveries/café-idea', 'products/checkout/discoveries/café-idea-renamed'],
        { cwd: dir },
      );
      const newDiscoveryMd = path.join(dir, 'products/checkout/discoveries/café-idea-renamed/discovery.md');
      fs.writeFileSync(
        newDiscoveryMd,
        fs
          .readFileSync(newDiscoveryMd, 'utf8')
          .replace('opportunity: ../../opportunities/competitor-blindness.md', 'opportunity: ../../../../opportunities/root-opp.md'),
      );
      const discoveriesIndex = path.join(dir, 'products/checkout/discoveries/index.md');
      fs.writeFileSync(
        discoveriesIndex,
        fs.readFileSync(discoveriesIndex, 'utf8').replace('./café-idea/discovery.md', './café-idea-renamed/discovery.md'),
      );
      execFileSync('git', ['add', '-A'], { cwd: dir });
      execFileSync('git', ['commit', '-q', '-m', 'rename café-idea and re-point opportunity'], { cwd: dir });
    });
    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors.some((f: any) => f.layer === 2 && /opportunity link is a discovery's identity/.test(f.msg))).toBe(true);
  });
});

describe('okf-check: L3 index, link, and containment integrity', () => {
  it('fails when a doc is missing its index bullet', () => {
    corrupt((dir) => {
      const idx = path.join(dir, 'products/checkout/evidence/index.md');
      fs.writeFileSync(idx, '');
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /not listed in/.test(f.msg))).toBe(true);
  });

  it('fails when a frontmatter link does not resolve', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/opportunities/competitor-blindness.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('parent: ../outcomes/activation.md', 'parent: ../outcomes/does-not-exist.md'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /does not resolve/.test(f.msg))).toBe(true);
  });

  it('fails when a pivoted Discovery has a superseded_by link that does not resolve', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/discovery.md');
      fs.writeFileSync(
        p,
        fs
          .readFileSync(p, 'utf8')
          .replace('outcome: promoted', 'outcome: pivoted')
          .replace('superseded_by: ""', 'superseded_by: ../does-not-exist/discovery.md'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /does not resolve/.test(f.msg))).toBe(true);
  });

  it('fails a lateral product-to-product link at root scope', () => {
    corrupt((dir) => {
      fs.mkdirSync(path.join(dir, 'products/billing/outcomes'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'products/billing/index.md'),
        '---\nokf_version: "0.1"\npdlc_schema: 1\n---\n* [Billing](./product.md) - billing product\n',
      );
      fs.writeFileSync(
        path.join(dir, 'products/billing/product.md'),
        '---\ntype: Product\ntitle: "Billing"\ndescription: "Billing product"\nstatus: active\ncode_repos: []\n---\n\nBilling.\n',
      );
      fs.writeFileSync(path.join(dir, 'products/index.md'), '* [Checkout](./checkout/index.md) - the checkout product\n* [Billing](./billing/index.md) - the billing product\n');
      // checkout's Outcome laterally links into billing instead of its cross_bundle-sanctioned root ancestor
      const p = path.join(dir, 'products/checkout/outcomes/activation.md');
      fs.writeFileSync(
        p,
        fs.readFileSync(p, 'utf8').replace('parent: ../../../outcomes/activation.md', 'parent: ../../billing/product.md'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /escapes its home bundle/.test(f.msg)),
    ).toBe(true);
  });

  it('fails a non-whitelisted upward escape at root scope', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/opportunities/competitor-blindness.md');
      // "parent" on Opportunity is not a cross_bundle field — escaping the bundle via it must fail hard.
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('parent: ../outcomes/activation.md', 'parent: ../../../outcomes/activation.md'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /escapes its home bundle/.test(f.msg)),
    ).toBe(true);
  });

  it('is only a warning at product scope when a cross_bundle link escapes the mount, and the run still exits 0', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const findings = runCheck(tmpDir, 'products/checkout');
    const warning = findings.find((f: any) => f.layer === 3 && f.severity === 'warning' && /cross_bundle/.test(f.msg));
    expect(warning).toBeTruthy();
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);
    expect(() =>
      execFileSync('node', [checkerPath, '--scope', 'products/checkout'], { cwd: tmpDir, stdio: 'pipe' }),
    ).not.toThrow();
  });

  it('hard-fails the same cross_bundle escape at root scope when it does not resolve', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/outcomes/activation.md');
      fs.writeFileSync(
        p,
        fs.readFileSync(p, 'utf8').replace('parent: ../../../outcomes/activation.md', 'parent: ../../../outcomes/does-not-exist.md'),
      );
    });
    const findings = runCheck(tmpDir, undefined);
    expect(
      findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /cross_bundle link does not resolve/.test(f.msg)),
    ).toBe(true);
  });

  it('fails when a bundle root pdlc_schema does not match the registry schema_version', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/index.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('pdlc_schema: 1', 'pdlc_schema: 2'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 3 && f.severity === 'error' && /pdlc_schema/.test(f.msg))).toBe(true);
  });

  it('fails when blocked_by references a nonexistent sibling', () => {
    corrupt((dir) => {
      const p = path.join(dir, 'products/checkout/discoveries/competitor-tracking/questions/01-should-we-track-competitors.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('blocked_by: []', 'blocked_by: [99]'));
    });
    const findings = runCheck(tmpDir, undefined);
    expect(findings.some((f: any) => f.layer === 2 && f.severity === 'error' && /blocked_by/.test(f.msg))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// frontier subcommand — CLI dispatch + composer (ticket 03)
//
// The shared fixture's `discoveries/cross-product-thing/` discovery has no
// question children out of the box, so these tests add two question files on
// top of `writeConformantRepo` before exercising the CLI. This is the one
// deviation from the ticket brief's "it already contains an active discovery
// with questions" — the fixture as written does not; see the ticket summary.
// ---------------------------------------------------------------------------

function addFrontierFixtureQuestions(dir: string) {
  const questionsDir = path.join(dir, 'discoveries/cross-product-thing/questions');
  fs.mkdirSync(questionsDir, { recursive: true });
  fs.writeFileSync(
    path.join(questionsDir, '01-frame-opportunity.md'),
    [
      '---',
      'type: Question',
      'title: "Frame the opportunity"',
      "description: \"Walk Cagan's 10 questions against the target Opportunity\"",
      'question_type: grilling',
      'status: open',
      'blocked_by: []',
      '---',
      '',
      '## Question',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(questionsDir, '02-solution-divergence.md'),
    [
      '---',
      'type: Question',
      'title: "Generate candidate solutions"',
      'description: "Diverge on at least 3 candidate Solutions"',
      'question_type: grilling',
      'status: open',
      'blocked_by: ["01"]',
      '---',
      '',
      '## Question',
      '',
    ].join('\n'),
  );
}

describe('okf-check: frontier subcommand — default-path regression', () => {
  it('leaves the bare (no-subcommand) CLI output and exit code byte-identical', () => {
    corrupt((dir) => {
      fs.writeFileSync(path.join(dir, 'products/checkout/evidence/trial-stalls.md'), 'Just prose, no frontmatter.\n');
    });
    let stdout = '';
    let exitCode = 0;
    try {
      stdout = execFileSync('node', [checkerPath], { cwd: tmpDir, stdio: 'pipe' }).toString();
    } catch (err: any) {
      stdout = err.stdout.toString();
      exitCode = err.status;
    }
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/^okf-check: L0 error products\/checkout\/evidence\/trial-stalls\.md — missing frontmatter or empty type\n$/);
  });

  it('still exits 0 on a conformant repo with no arguments', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync('node', [checkerPath], { cwd: tmpDir, stdio: 'pipe' }).toString();
    expect(out).toBe('');
  });
});

describe('okf-check: frontier subcommand — plain mode', () => {
  it('requires a discovery-dir positional and exits nonzero without one', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    expect(() => execFileSync('node', [checkerPath, 'frontier'], { cwd: tmpDir, stdio: 'pipe' })).toThrow();
  });

  it('prints "NN <title> [question_type]" lines in NN order, exits 0', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    addFrontierFixtureQuestions(tmpDir);
    const out = execFileSync('node', [checkerPath, 'frontier', 'discoveries/cross-product-thing'], {
      cwd: tmpDir,
      stdio: 'pipe',
    }).toString();
    expect(out).toBe('01 Frame the opportunity [grilling]\n');
  });

  it('exits 0 even when the frontier is exhausted (a query, never a gate)', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync(
      'node',
      [checkerPath, 'frontier', 'products/checkout/discoveries/competitor-tracking'],
      { cwd: tmpDir, stdio: 'pipe' },
    ).toString();
    expect(out).toBe('');
  });
});

describe('okf-check: frontier subcommand — JSON mode + deriveDiscoveryState', () => {
  it('emits a single per-discovery object when a positional is given', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    addFrontierFixtureQuestions(tmpDir);
    const out = execFileSync('node', [checkerPath, 'frontier', 'discoveries/cross-product-thing', '--json'], {
      cwd: tmpDir,
      stdio: 'pipe',
    }).toString();
    const state = JSON.parse(out);
    expect(state.path).toBe('discoveries/cross-product-thing/discovery.md');
    expect(state.status).toBe('active');
    expect(state.phase).toBe('framing'); // open frame- question
    expect(state.frontier).toEqual([
      { nn: '01', path: 'discoveries/cross-product-thing/questions/01-frame-opportunity.md', title: 'Frame the opportunity', question_type: 'grilling' },
    ]);
    expect(state.frontier_exhausted).toBe(false);
    expect(state.refresh).toEqual({ fired: false, count: 0 });
  });

  it('reports frontier_exhausted: true for an active discovery with no open, unblocked questions', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync('node', [checkerPath, 'frontier', 'discoveries/cross-product-thing', '--json'], {
      cwd: tmpDir,
      stdio: 'pipe',
    }).toString();
    const state = JSON.parse(out);
    expect(state.frontier).toEqual([]);
    expect(state.frontier_exhausted).toBe(true);
  });

  it('emits a null phase for a resolved discovery', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync(
      'node',
      [checkerPath, 'frontier', 'products/checkout/discoveries/competitor-tracking', '--json'],
      { cwd: tmpDir, stdio: 'pipe' },
    ).toString();
    const state = JSON.parse(out);
    expect(state.status).toBe('resolved');
    expect(state.phase).toBeNull();
    expect(state.frontier).toEqual([]);
    expect(state.frontier_exhausted).toBe(false); // exhaustion only reported for charting|active
  });

  it('without a positional, emits an array of every discovery repo-wide', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync('node', [checkerPath, 'frontier', '--json'], { cwd: tmpDir, stdio: 'pipe' }).toString();
    const states = JSON.parse(out);
    const paths = states.map((s: any) => s.path).sort();
    expect(paths).toEqual(
      ['discoveries/cross-product-thing/discovery.md', 'products/checkout/discoveries/competitor-tracking/discovery.md'].sort(),
    );
  });

  it('--scope products/checkout narrows the repo-wide listing to that mount', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    const out = execFileSync('node', [checkerPath, 'frontier', '--scope', 'products/checkout', '--json'], {
      cwd: tmpDir,
      stdio: 'pipe',
    }).toString();
    const states = JSON.parse(out);
    expect(states.map((s: any) => s.path)).toEqual(['products/checkout/discoveries/competitor-tracking/discovery.md']);
  });

  it('exits nonzero for a discovery-dir that does not exist', () => {
    writeConformantRepo(tmpDir, repoTemplateDir);
    expect(() =>
      execFileSync('node', [checkerPath, 'frontier', 'discoveries/does-not-exist', '--json'], { cwd: tmpDir, stdio: 'pipe' }),
    ).toThrow();
  });
});
