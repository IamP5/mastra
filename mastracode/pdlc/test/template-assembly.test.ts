import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCheck, parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';
import { copyDir, stampTree } from '../src/bootstrap/template.js';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-template-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function assemble(destDir: string, tokens: Record<string, string>) {
  copyDir(path.join(repoTemplateDir, 'value-stream'), destDir);
  copyDir(path.join(repoTemplateDir, 'product'), path.join(destDir, 'products', tokens.__PRODUCT_SLUG__));
  copyDir(path.join(repoTemplateDir, 'pdlc'), path.join(destDir, '.pdlc'));
  stampTree(destDir, tokens);
}

function listAllDirs(root: string): string[] {
  const dirs: string[] = [];
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(full);
        walk(full);
      }
    }
  }
  walk(root);
  return dirs;
}

describe('repo-template assembly', () => {
  const tokens = {
    __STREAM_TITLE__: 'Payments',
    __STREAM_DESC__: 'One value stream for every payments product.',
    __PRODUCT_TITLE__: 'Checkout',
    __PRODUCT_SLUG__: 'checkout',
    __PRODUCT_DESC__: 'The checkout product.',
  };

  it('stamps to a green, checker-passing repo with no dangling tokens', () => {
    const registry = parseYamlSubset(
      fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'schema', 'types.yaml'), 'utf8'),
    );
    const schemaVersion = String(registry.schema_version);
    assemble(tmpDir, { ...tokens, __SCHEMA_VERSION__: schemaVersion });

    const findings = runCheck(tmpDir, undefined);
    const errors = findings.filter((f: any) => f.severity === 'error');
    expect(errors).toEqual([]);

    // no leftover __TOKENS__ anywhere in the assembled tree
    const allText = collectAllText(tmpDir);
    expect(allText).not.toMatch(/__[A-Z_]+__/);
  });

  it('contains no empty directories', () => {
    assemble(tmpDir, { ...tokens, __SCHEMA_VERSION__: '1' });
    for (const dir of listAllDirs(tmpDir)) {
      const entries = fs.readdirSync(dir);
      expect(entries.length, `${dir} must not be empty`).toBeGreaterThan(0);
    }
  });

  it('produces byte-stable output for the same tokens across two assemblies', () => {
    const destA = path.join(tmpDir, 'a');
    const destB = path.join(tmpDir, 'b');
    assemble(destA, { ...tokens, __SCHEMA_VERSION__: '1' });
    assemble(destB, { ...tokens, __SCHEMA_VERSION__: '1' });
    expect(snapshotTree(destA)).toEqual(snapshotTree(destB));
  });

  it('contains no seed concept docs, README, or log.md — only the minimal skeleton', () => {
    assemble(tmpDir, { ...tokens, __SCHEMA_VERSION__: '1' });
    const files = collectAllFiles(tmpDir).map((f) => path.relative(tmpDir, f));
    const forbidden = files.filter(
      (f) => /README|CONTRIBUTING|LICENSE/i.test(f) || f.endsWith('log.md') || f.endsWith('schema.md'),
    );
    expect(forbidden).toEqual([]);
    expect(fs.existsSync(path.join(tmpDir, '.pdlc/migrations'))).toBe(false);
    // ticket 06: the git-sync script and its hooks config are real shipped assets now.
    expect(files).toContain('.pdlc/pdlc-sync.mjs');
    expect(files).toContain('.pdlc/hooks.json');
  });

  it('renames dot.-prefixed masters to real dotfiles and leaks no dot. names', () => {
    assemble(tmpDir, { ...tokens, __SCHEMA_VERSION__: '1' });
    const files = collectAllFiles(tmpDir).map((f) => path.relative(tmpDir, f));
    expect(files).toContain('.gitignore');
    expect(files).toContain('.gitattributes');
    const leaked = files.filter((f) => path.basename(f).startsWith('dot.'));
    expect(leaked).toEqual([]);
    expect(fs.readFileSync(path.join(tmpDir, '.gitignore'), 'utf8')).toContain('.pdlc/local/');
    expect(fs.readFileSync(path.join(tmpDir, '.gitattributes'), 'utf8')).toContain('**/index.md merge=union');
  });

  it('leaves the checked-in .pdlc/hooks/session-init.sh executable', () => {
    assemble(tmpDir, { ...tokens, __SCHEMA_VERSION__: '1' });
    const mode = fs.statSync(path.join(tmpDir, '.pdlc/hooks/session-init.sh')).mode;
    expect(mode & 0o111).not.toBe(0);
  });
});

function collectAllFiles(dir: string): string[] {
  const files: string[] = [];
  function walk(d: string) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  }
  walk(dir);
  return files;
}

function collectAllText(dir: string): string {
  return collectAllFiles(dir)
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
}

function snapshotTree(dir: string): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const f of collectAllFiles(dir)) {
    snap[path.relative(dir, f)] = fs.readFileSync(f, 'utf8');
  }
  return snap;
}
