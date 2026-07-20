import { describe, expect, it } from 'vitest';

import type { FilterContext } from '../types.js';
import { extractErrorBlocks, testRunnerFilter } from './test.js';

const ctx: FilterContext = { level: 'on' };

const VITEST_FAILURE_RAW = ` RUN  v3.2.4 /Users/tuba/Dev/projects/mastra/mastracode/t0

 ✓ src/token-opt/estimate.test.ts (6 tests) 4ms
stdout | src/token-opt/filters/git.test.ts > git-status
some debug output from the test body

 ❯ src/token-opt/filters/git.test.ts (12 tests | 1 failed) 23ms
   ✓ git-status > keeps the branch line
   × git-status > drops hint lines
     → expected 'M src/main.ts' to contain 'use "git'

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/token-opt/filters/git.test.ts > git-status > drops hint lines
AssertionError: expected 'M src/main.ts' to contain 'use "git'
    at src/token-opt/filters/git.test.ts:42:31

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 11 passed (12)
   Duration  1.24s (transform 120ms, setup 0ms)
`;

const VITEST_SUCCESS_RAW = ` RUN  v3.2.4 /Users/tuba/Dev/projects/mastra/mastracode/t0

 ✓ src/token-opt/estimate.test.ts (6 tests) 4ms
 ✓ src/token-opt/filters/classify.test.ts (14 tests) 11ms
stdout | src/token-opt/filters/classify.test.ts
noise echoed by a passing test

 Test Files  2 passed (2)
      Tests  20 passed (20)
   Duration  812ms
`;

describe('vitest filter', () => {
  it('matches common test runner invocations', () => {
    expect(testRunnerFilter.match('npx vitest run src/foo.test.ts')).toBe(true);
    expect(testRunnerFilter.match('pnpm test')).toBe(true);
    expect(testRunnerFilter.match('yarn jest --ci')).toBe(true);
    expect(testRunnerFilter.match('pnpm build')).toBe(false);
  });

  it('keeps every failure line and the summary; drops passing noise', () => {
    const out = testRunnerFilter.apply(VITEST_FAILURE_RAW, ctx);
    expect(out).toContain('× git-status > drops hint lines');
    expect(out).toContain("→ expected 'M src/main.ts' to contain 'use \"git'");
    expect(out).toContain('FAIL  src/token-opt/filters/git.test.ts > git-status > drops hint lines');
    expect(out).toContain("AssertionError: expected 'M src/main.ts' to contain 'use \"git'");
    expect(out).toContain('at src/token-opt/filters/git.test.ts:42:31');
    expect(out).toContain('Test Files  1 failed | 1 passed (2)');
    expect(out).toContain('Duration');
    expect(out).not.toContain('✓ git-status > keeps the branch line');
    expect(out).not.toContain('stdout |');
    expect(out).not.toContain('some debug output from the test body');
    expect(out.length).toBeLessThan(VITEST_FAILURE_RAW.length);
  });

  it('reduces a fully passing run to its summary lines', () => {
    const out = testRunnerFilter.apply(VITEST_SUCCESS_RAW, ctx);
    expect(out).toContain('Test Files  2 passed (2)');
    expect(out).toContain('Tests  20 passed (20)');
    expect(out).toContain('Duration  812ms');
    expect(out).not.toContain('✓');
    expect(out).not.toContain('noise echoed by a passing test');
    expect(out.length).toBeLessThan(VITEST_SUCCESS_RAW.length);
  });

  it('caps failure blocks with a marker instead of dropping them silently', () => {
    const parts: string[] = [];
    for (let i = 1; i <= 12; i++) {
      parts.push(`× suite > test number ${i} fails`);
      parts.push('separator line ends the block');
    }
    parts.push(' Tests  12 failed (12)');
    const out = testRunnerFilter.apply(parts.join('\n'), ctx);
    expect(out).toContain('× suite > test number 10 fails');
    expect(out).not.toContain('× suite > test number 11 fails');
    expect(out).toContain('[t0 token-opt: +2 more failures omitted — re-run without token mode or ask to expand]');
    expect(out).toContain('Tests  12 failed (12)');
  });

  it('returns raw for unrecognized runner shapes instead of masking output', () => {
    const raw = 'custom runner: everything exploded silently\nno recognizable shape here\n';
    expect(testRunnerFilter.apply(raw, ctx)).toBe(raw);
  });

  it('keeps command-not-found failures and exit codes visible', () => {
    const raw = 'sh: vitest: command not found\nExit code: 127';
    const out = testRunnerFilter.apply(raw, ctx);
    expect(out).toContain('command not found');
    expect(out).toContain('Exit code: 127');
  });

  it('keeps killed/OOM run failure signals', () => {
    const raw = [
      '✓ src/a.test.ts (12 tests) 34ms',
      '✓ src/b.test.ts (8 tests) 21ms',
      'Killed',
      ' ELIFECYCLE  Command failed with exit code 137.',
      'Exit code: 137',
    ].join('\n');
    const out = testRunnerFilter.apply(raw, ctx);
    expect(out).toContain('ELIFECYCLE');
    expect(out).toContain('Exit code: 137');
    expect(out).not.toContain('✓ src/a.test.ts');
  });

  it('keeps mocha-style failures behind pnpm test', () => {
    const raw = [
      '',
      '  suite',
      '    ✓ works',
      '    1) breaks',
      '',
      '  1 passing (12ms)',
      '  1 failing',
      '',
      '  1) suite',
      '       breaks:',
      '',
      '      AssertionError [ERR_ASSERTION]: expected 1 to equal 2',
      '      + expected - actual',
      '      at Context.<anonymous> (test/suite.spec.js:9:12)',
      'Exit code: 1',
    ].join('\n');
    const out = testRunnerFilter.apply(raw, ctx);
    expect(out).toContain('1) breaks');
    expect(out).toContain('1 failing');
    expect(out).toContain('AssertionError [ERR_ASSERTION]: expected 1 to equal 2');
    expect(out).toContain('Exit code: 1');
  });

  it('handles empty input and is pure', () => {
    expect(testRunnerFilter.apply('', ctx)).toBe('');
    expect(testRunnerFilter.apply(VITEST_FAILURE_RAW, ctx)).toBe(testRunnerFilter.apply(VITEST_FAILURE_RAW, ctx));
  });
});

describe('extractErrorBlocks', () => {
  it('captures error lines together with stack and indented continuations', () => {
    const raw = `Building project...
Error: Cannot find module './token-opt/filters/index.js'
    at Function.Module._resolveFilename (node:internal/modules/cjs/loader:1145:15)
    at require (node:internal/modules/cjs/loader:1000:12)
Compiled 12 modules.
panic: runtime error: index out of range [3] with length 3
\tgoroutine 1 [running]:
main.main()
`;
    const blocks = extractErrorBlocks(raw);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain("Error: Cannot find module './token-opt/filters/index.js'");
    expect(blocks[0]).toContain('at Function.Module._resolveFilename');
    expect(blocks[0]).toContain('at require');
    expect(blocks[1]).toContain('panic: runtime error');
    expect(blocks[1]).toContain('goroutine 1 [running]:');
    expect(blocks[1]).not.toContain('main.main()');
  });

  it('returns no blocks for clean output or empty input', () => {
    expect(extractErrorBlocks('All good.\nDone in 2.1s\n')).toEqual([]);
    expect(extractErrorBlocks('')).toEqual([]);
  });
});
