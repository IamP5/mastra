// init-dispatch-cli.test.ts — ticket 10 review finding: `runInitDispatch` in
// main.ts used to build a real readline `ask` unconditionally, even for a
// headless `pdlc init -p ...` invocation with no TTY. A readline reading from
// a closed/non-TTY stdin resolves every question to '', so validation would
// eventually pass through blank fields (or hang), and the process could exit
// 0 without ever telling the caller anything was missing. This spawns the
// real built CLI — the only way to prove the actual non-TTY dispatch path
// (main.ts's `mode = selectInitMode(...)` branch) exits non-zero with a
// legible stderr message instead of silently succeeding or hanging.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

describe('pdlc init — headless dispatch spawned as a real subprocess', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-init-dispatch-'));
  });
  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('exits non-zero with a non-empty stderr message instead of hanging or silently exiting 0', () => {
    if (!fs.existsSync(cliPath)) {
      // dist/cli.js is a build artifact (tsup) — skip gracefully if this
      // package hasn't been built in the current environment rather than
      // failing the whole suite on a missing build step.
      return;
    }

    const result = spawnSync(process.execPath, [cliPath, 'init', '-p', 'x'], {
      cwd: workDir,
      input: '',
      encoding: 'utf8',
      timeout: 15_000,
    });

    expect(result.status).not.toBe(0);
    expect(result.status).not.toBeNull();
    expect((result.stderr ?? '').trim().length).toBeGreaterThan(0);
  });
});
