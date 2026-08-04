import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHECKER_VERSION } from '../repo-template/pdlc/okf-check.mjs';
import { GateRedError, ScaffoldError, scaffoldValueStream, slugify, validateSlug } from '../src/bootstrap/scaffold.js';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));
const packageRoot = fileURLToPath(new URL('..', import.meta.url));

const fixedAnswers = {
  streamName: 'Payments',
  streamDesc: 'One value stream for every payments product.',
  productName: 'Checkout',
  productDesc: 'The checkout product.',
};

const fixedOpts = {
  author: { name: 'PM Test', email: 'pm@example.com' },
  env: {
    ...process.env,
    GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
  },
};

let workDir: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-scaffold-'));
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

function collectAllFiles(dir: string): string[] {
  const files: string[] = [];
  function walk(d: string) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  }
  walk(dir);
  return files;
}

function snapshotTree(dir: string): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const f of collectAllFiles(dir)) {
    snap[path.relative(dir, f).split(path.sep).join('/')] = fs.readFileSync(f, 'utf8');
  }
  return snap;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

describe('scaffoldValueStream — golden repo', () => {
  it('produces the exact 14-file skeleton, checker-green, one commit, clean tree', () => {
    const target = path.join(workDir, 'payments');
    const { repoRoot } = scaffoldValueStream({ ...fixedAnswers, targetDir: target }, fixedOpts);
    expect(repoRoot).toBe(target);

    const okfCheckSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'okf-check.mjs'), 'utf8');
    const syncYamlSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'sync.yaml'), 'utf8');
    const sessionInitSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'hooks', 'session-init.sh'), 'utf8');
    const pdlcSyncSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'pdlc-sync.mjs'), 'utf8');
    const hooksJsonSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'hooks.json'), 'utf8');
    const typesYamlSrc = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'schema', 'types.yaml'), 'utf8');
    const gitignoreSrc = fs.readFileSync(path.join(repoTemplateDir, 'value-stream', 'dot.gitignore'), 'utf8');
    const gitattributesSrc = fs.readFileSync(path.join(repoTemplateDir, 'value-stream', 'dot.gitattributes'), 'utf8');
    const pkgVersion = (JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { version: string })
      .version;

    const expected: Record<string, string> = {
      'index.md':
        '---\nokf_version: "0.1"\npdlc_schema: 1\n---\n' +
        '* [Payments](./stream.md) - One value stream for every payments product.\n' +
        '* [Products](./products/index.md) - product bundles in this value stream\n',
      'stream.md':
        '---\ntype: ValueStream\ntitle: "Payments"\ndescription: "One value stream for every payments product."\n---\n\n' +
        'One value stream for every payments product.\n',
      'products/index.md': '* [Checkout](./checkout/index.md) - The checkout product.\n',
      'products/checkout/index.md':
        '---\nokf_version: "0.1"\npdlc_schema: 1\n---\n* [Checkout](./product.md) - The checkout product.\n',
      'products/checkout/product.md':
        '---\ntype: Product\ntitle: "Checkout"\ndescription: "The checkout product."\nstatus: active\ncode_repos: []\n---\n\n' +
        'The checkout product.\n',
      '.pdlc/schema/types.yaml': typesYamlSrc,
      '.pdlc/okf-check.mjs': okfCheckSrc,
      '.pdlc/pdlc-sync.mjs': pdlcSyncSrc,
      '.pdlc/hooks.json': hooksJsonSrc,
      '.pdlc/sync.yaml': syncYamlSrc,
      '.pdlc/hooks/session-init.sh': sessionInitSrc,
      '.gitignore': gitignoreSrc,
      '.gitattributes': gitattributesSrc,
      '.pdlc/manifest.yaml':
        'manifest_version: 1\n' +
        `dist_version: ${pkgVersion}\n` +
        `checker_version: ${CHECKER_VERSION}\n` +
        'schema_version: 1\n' +
        'assets:\n' +
        `  - { path: .pdlc/okf-check.mjs, sha256: ${sha256(okfCheckSrc)} }\n` +
        `  - { path: .pdlc/pdlc-sync.mjs, sha256: ${sha256(pdlcSyncSrc)} }\n` +
        `  - { path: .pdlc/hooks.json, sha256: ${sha256(hooksJsonSrc)} }\n` +
        `  - { path: .pdlc/hooks/session-init.sh, sha256: ${sha256(sessionInitSrc)} }\n`,
    };

    expect(snapshotTree(repoRoot)).toEqual(expected);

    // checker-green
    execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: repoRoot });

    // exactly one commit with the ratified bootstrap verb
    const log = execFileSync('git', ['log', '--format=%s'], { cwd: repoRoot }).toString().trim().split('\n');
    expect(log).toEqual(['pdlc(stream): bootstrap valuestream payments']);

    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString();
    expect(status).toBe('');

    // executable bit survives stamping
    const mode = fs.statSync(path.join(repoRoot, '.pdlc/hooks/session-init.sh')).mode;
    expect(mode & 0o111).not.toBe(0);
  });

  it('contains no dangling tokens, no empty dirs, no seed prose', () => {
    const target = path.join(workDir, 'payments');
    const { repoRoot } = scaffoldValueStream({ ...fixedAnswers, targetDir: target }, fixedOpts);
    const files = collectAllFiles(repoRoot);
    const allText = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    expect(allText).not.toMatch(/__[A-Z_]+__/);

    const rel = files.map((f) => path.relative(repoRoot, f));
    expect(rel.filter((f) => /README|CONTRIBUTING|LICENSE/i.test(f) || f.endsWith('log.md'))).toEqual([]);
    expect(fs.existsSync(path.join(repoRoot, '.pdlc/migrations'))).toBe(false);

    function walkDirs(dir: string): string[] {
      const dirs: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git') continue;
        if (entry.isDirectory()) {
          const full = path.join(dir, entry.name);
          dirs.push(full, ...walkDirs(full));
        }
      }
      return dirs;
    }
    for (const dir of walkDirs(repoRoot)) {
      expect(fs.readdirSync(dir).length, `${dir} must not be empty`).toBeGreaterThan(0);
    }
  });
});

describe('scaffoldValueStream — determinism', () => {
  it('produces byte-identical trees across two runs (excluding .git)', () => {
    const targetA = path.join(workDir, 'a', 'payments');
    const targetB = path.join(workDir, 'b', 'payments');
    fs.mkdirSync(path.dirname(targetA), { recursive: true });
    fs.mkdirSync(path.dirname(targetB), { recursive: true });

    const a = scaffoldValueStream({ ...fixedAnswers, targetDir: targetA }, fixedOpts);
    const b = scaffoldValueStream({ ...fixedAnswers, targetDir: targetB }, fixedOpts);

    expect(snapshotTree(a.repoRoot)).toEqual(snapshotTree(b.repoRoot));
  });
});

describe('scaffoldValueStream — atomicity', () => {
  it('leaves no partial repo behind when git is unavailable', () => {
    const target = path.join(workDir, 'payments');
    const brokenEnv = { ...fixedOpts.env, PATH: '' };

    expect(() => scaffoldValueStream({ ...fixedAnswers, targetDir: target }, { ...fixedOpts, env: brokenEnv })).toThrow();

    expect(fs.existsSync(target)).toBe(false);
    const siblings = fs.readdirSync(workDir);
    expect(siblings.some((s) => s.includes('.tmp-'))).toBe(false);
  });
});

describe('scaffoldValueStream — refusals', () => {
  it('rejects a non-empty target dir before any write', () => {
    const target = path.join(workDir, 'payments');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'sentinel.txt'), 'do-not-touch');

    expect(() => scaffoldValueStream({ ...fixedAnswers, targetDir: target }, fixedOpts)).toThrow(ScaffoldError);

    expect(fs.readFileSync(path.join(target, 'sentinel.txt'), 'utf8')).toBe('do-not-touch');
    expect(fs.readdirSync(target)).toEqual(['sentinel.txt']);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });

  it('rejects the reserved slug "stream"', () => {
    const target = path.join(workDir, 'stream-repo');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, streamName: 'Stream', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('rejects a product slug that duplicates the stream slug', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, productName: 'Payments', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('rejects a streamDesc containing an embedded frontmatter-injection newline', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream(
        { ...fixedAnswers, streamDesc: 'Legit desc.\n---\ntype: Hacked\n', targetDir: target },
        fixedOpts,
      ),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });

  it('rejects a productDesc containing a double quote', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, productDesc: 'The "checkout" product.', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });

  it('rejects any wizard answer with an embedded newline', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, streamName: 'Payments\nExtra', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });

  it('rejects a productName containing "]" as a clean ScaffoldError, not a GateRedError', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, productName: 'Foo] Bar', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });

  it('rejects a streamName containing "]" as a clean ScaffoldError, not a GateRedError, and leaves no tmp dir', () => {
    const target = path.join(workDir, 'payments');
    expect(() =>
      scaffoldValueStream({ ...fixedAnswers, streamName: 'Pay]ments', targetDir: target }, fixedOpts),
    ).toThrow(ScaffoldError);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(workDir).some((s) => s.includes('.tmp-'))).toBe(false);
  });
});

describe('slug helpers', () => {
  it('slugify kebab-cases names', () => {
    expect(slugify('Payments')).toBe('payments');
    expect(slugify('  My  Cool Product! ')).toBe('my-cool-product');
  });

  it('validateSlug rejects empty, reserved, and duplicate slugs', () => {
    expect(() => validateSlug('')).toThrow(ScaffoldError);
    expect(() => validateSlug('stream')).toThrow(ScaffoldError);
    expect(() => validateSlug('index')).toThrow(ScaffoldError);
    expect(() => validateSlug('checkout', { existing: ['checkout'] })).toThrow(ScaffoldError);
    expect(() => validateSlug('checkout', { existing: ['other'] })).not.toThrow();
  });
});

describe('scaffoldValueStream — Gate 1', () => {
  it('exports GateRedError distinct from ScaffoldError', () => {
    expect(GateRedError.prototype).toBeInstanceOf(Error);
    expect(Object.getPrototypeOf(GateRedError) === ScaffoldError).toBe(false);
  });
});
