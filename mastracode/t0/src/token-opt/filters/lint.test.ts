import { describe, expect, it } from 'vitest';

import type { FilterContext } from '../types.js';
import { eslintFilter, tscFilter } from './lint.js';

const ctx: FilterContext = { level: 'on' };

const TSC_RAW = `src/token-opt/processor.ts(42,11): error TS2322: Type 'string' is not assignable to type 'number'.
src/token-opt/processor.ts(58,3): error TS2304: Cannot find name 'levl'.
src/tools/token-mode-tool.ts(12,7): error TS7006: Parameter 'ctx' implicitly has an 'any' type.
`;

describe('tsc filter', () => {
  it('matches tsc and check invocations', () => {
    expect(tscFilter.match('tsc --noEmit')).toBe(true);
    expect(tscFilter.match('npx tsc -p tsconfig.json')).toBe(true);
    expect(tscFilter.match('pnpm check')).toBe(true);
    expect(tscFilter.match('pnpm checkout')).toBe(false);
  });

  it('groups diagnostics by file and keeps every coordinate', () => {
    const lines = tscFilter.apply(TSC_RAW, ctx).split('\n');
    expect(lines[0]).toBe('3 errors in 2 files:');
    expect(lines).toContain(
      "src/token-opt/processor.ts(42,11) — TS2322 Type 'string' is not assignable to type 'number'.",
    );
    expect(lines).toContain("src/token-opt/processor.ts(58,3) — TS2304 Cannot find name 'levl'.");
    expect(lines).toContain("src/tools/token-mode-tool.ts(12,7) — TS7006 Parameter 'ctx' implicitly has an 'any' type.");
  });

  it('caps errors per file with a marker, never dropping them silently', () => {
    const raw = Array.from(
      { length: 7 },
      (_, i) => `src/big.ts(${i + 1},1): error TS2304: Cannot find name 'x${i}'.`,
    ).join('\n');
    const lines = tscFilter.apply(raw, ctx).split('\n');
    expect(lines[0]).toBe('7 errors in 1 file:');
    expect(lines).toContain("src/big.ts(5,1) — TS2304 Cannot find name 'x4'.");
    expect(lines.join('\n')).not.toContain("'x5'");
    expect(lines.at(-1)).toBe(
      '[t0 token-opt: +2 more errors in src/big.ts omitted — re-run without token mode or ask to expand]',
    );
  });

  it('truncates long messages to 120 chars', () => {
    const message = `Type '{ ${'a: number; '.repeat(20)}}' is not assignable to type 'never'.`;
    const out = tscFilter.apply(`src/a.ts(1,1): error TS2322: ${message}`, ctx);
    expect(out).toContain(message.slice(0, 120));
    expect(out).not.toContain(message);
  });

  it('never drops global diagnostics that have no file(line,col) prefix', () => {
    const raw = `error TS2688: Cannot find type definition file for 'vitest/globals'.
src/token-opt/processor.ts(42,11): error TS2322: Type 'string' is not assignable to type 'number'.
`;
    const out = tscFilter.apply(raw, ctx);
    expect(out).toContain("error TS2688: Cannot find type definition file for 'vitest/globals'.");
    expect(out).toContain('TS2322');
    expect(out.split('\n')[0]).toContain('2 errors');
  });

  it('passes unparseable output through unchanged (clean runs, other errors)', () => {
    expect(tscFilter.apply('', ctx)).toBe('');
    const other = 'Build failed with a webpack error\nModule not found: ./missing.ts\n';
    expect(tscFilter.apply(other, ctx)).toBe(other);
  });

  it('is pure: same input twice gives the same output', () => {
    expect(tscFilter.apply(TSC_RAW, ctx)).toBe(tscFilter.apply(TSC_RAW, ctx));
  });
});

const ESLINT_RAW = `
/repo/src/components/button.tsx
   12:7   error    'useState' is not defined                     no-undef
   48:13  warning  Unexpected console statement                  no-console

/repo/src/lib/api.ts
    5:1   error    'axios' is defined but never used             @typescript-eslint/no-unused-vars
   22:9   error    'res' is never reassigned. Use 'const'        prefer-const

✖ 4 problems (3 errors, 1 warning)
  2 errors and 0 warnings potentially fixable with the \`--fix\` option.
`;

describe('eslint filter', () => {
  it('matches eslint and lint invocations', () => {
    expect(eslintFilter.match('npx eslint src/')).toBe(true);
    expect(eslintFilter.match('pnpm lint')).toBe(true);
    expect(eslintFilter.match('pnpm build')).toBe(false);
  });

  it('aggregates by rule and file and keeps the problem summary', () => {
    const out = eslintFilter.apply(ESLINT_RAW, ctx);
    expect(out).toContain('no-undef (1x)');
    expect(out).toContain('no-console (1x)');
    expect(out).toContain('@typescript-eslint/no-unused-vars (1x)');
    expect(out).toContain('prefer-const (1x)');
    expect(out).toContain('/repo/src/components/button.tsx: 2');
    expect(out).toContain('/repo/src/lib/api.ts: 2');
    expect(out).toContain('✖ 4 problems (3 errors, 1 warning)');
    expect(out.length).toBeLessThan(ESLINT_RAW.length);
  });

  it('never drops problem lines that have no rule id (parsing errors)', () => {
    const raw = `
/repo/src/a.ts
  1:10  error  'foo' is defined but never used  @typescript-eslint/no-unused-vars

/repo/src/broken.ts
  3:5  error  Parsing error: Unexpected token )

✖ 2 problems (2 errors, 0 warnings)
`;
    const out = eslintFilter.apply(raw, ctx);
    expect(out).toContain('Parsing error: Unexpected token )');
    expect(out).toContain('/repo/src/broken.ts');
    expect(out).toContain('@typescript-eslint/no-unused-vars (1x)');
    expect(out).toContain('✖ 2 problems (2 errors, 0 warnings)');
  });

  it('caps rule groups with a marker', () => {
    const problems = Array.from({ length: 12 }, (_, i) => `  ${i + 1}:1  error  Message ${i}  rule-${i}`);
    const raw = ['/repo/src/many.ts', ...problems, '', '✖ 12 problems (12 errors, 0 warnings)'].join('\n');
    const out = eslintFilter.apply(raw, ctx);
    expect(out).toContain('rule-0 (1x)');
    expect(out).toContain('rule-9 (1x)');
    expect(out).not.toContain('rule-10 (1x)');
    expect(out).toContain('[t0 token-opt: +2 more rules omitted — re-run without token mode or ask to expand]');
    expect(out).toContain('✖ 12 problems (12 errors, 0 warnings)');
  });

  it('passes unrecognized output through unchanged', () => {
    expect(eslintFilter.apply('', ctx)).toBe('');
    const crash = 'Oops! Something went wrong! :(\nESLint: 9.5.0\nError: Failed to load config "missing"\n';
    expect(eslintFilter.apply(crash, ctx)).toBe(crash);
  });

  it('is pure: same input twice gives the same output', () => {
    expect(eslintFilter.apply(ESLINT_RAW, ctx)).toBe(eslintFilter.apply(ESLINT_RAW, ctx));
  });
});
