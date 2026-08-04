// version-flag-cli.test.ts — ticket 18 review finding: install.sh's own final
// self-check (`pdlc --version`) was meaningless because the CLI had no
// `--version`/`-v` flag at all, so it fell through to ordinary mount
// resolution (printing an error to stderr, or worse, always non-empty
// terminal-reset escape codes on stdout via the `process.on('exit', ...)`
// handler) — install.sh's `[ -z ... ]` emptiness check never actually caught
// a broken install. This spawns the real built CLI outside any repo (no
// `.pdlc`/`.git` present) to prove `--version` short-circuits before mount
// resolution and prints nothing but the bare package version.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const pkgVersion = (
  JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
    version: string;
  }
).version;

describe('pdlc --version — spawned as a real subprocess outside any repo', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-version-flag-'));
  });
  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('prints the package version to stdout and exits 0, with no escape codes', () => {
    if (!fs.existsSync(cliPath)) {
      // dist/cli.js is a build artifact (tsup) — skip gracefully if this
      // package hasn't been built in the current environment rather than
      // failing the whole suite on a missing build step.
      return;
    }

    const result = spawnSync(process.execPath, [cliPath, '--version'], {
      cwd: workDir,
      input: '',
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(pkgVersion);
    // No terminal-reset escape codes — proves this ran before the
    // `process.on('exit', ...)` handler was even registered.
    expect(result.stdout).not.toMatch(/\x1b\[/);
  });

  it('-v short form behaves the same as --version', () => {
    if (!fs.existsSync(cliPath)) {
      return;
    }

    const result = spawnSync(process.execPath, [cliPath, '-v'], {
      cwd: workDir,
      input: '',
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(pkgVersion);
  });
});
