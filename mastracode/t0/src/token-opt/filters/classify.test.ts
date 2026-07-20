import { describe, expect, it } from 'vitest';

import { normalizeCommand, truncationMarker } from './classify.js';
import { matchFilter } from './index.js';

describe('normalizeCommand', () => {
  it('returns a single trimmed segment for a plain command', () => {
    expect(normalizeCommand('  git status  ')).toEqual(['git status']);
  });

  it('splits on &&, || and ;', () => {
    expect(normalizeCommand('cd /tmp && git status; echo done || true')).toEqual([
      'cd /tmp',
      'git status',
      'echo done',
      'true',
    ]);
  });

  it('strips leading env assignments including quoted values', () => {
    expect(normalizeCommand('CI=1 NODE_OPTIONS="--max-old-space-size=4096" git status')).toEqual(['git status']);
  });

  it('strips trailing redirects and 2>&1', () => {
    expect(normalizeCommand('git status > /tmp/out.txt 2>&1')).toEqual(['git status']);
    expect(normalizeCommand('pnpm test >> log.txt')).toEqual(['pnpm test']);
  });

  it('collapses absolute tool paths to the tool name', () => {
    expect(normalizeCommand('/usr/bin/git status')).toEqual(['git status']);
    expect(normalizeCommand('/opt/homebrew/bin/tail -n 200 app.log')).toEqual(['tail -n 200 app.log']);
  });

  it('returns no segments for empty input', () => {
    expect(normalizeCommand('')).toEqual([]);
    expect(normalizeCommand('   ')).toEqual([]);
  });
});

describe('matchFilter', () => {
  it('matches a plain git status command', () => {
    expect(matchFilter('git status')?.id).toBe('git-status');
  });

  it('matches through env prefix, tool path, and redirects', () => {
    expect(matchFilter('GIT_PAGER=cat /usr/bin/git status 2>&1')?.id).toBe('git-status');
  });

  it('matches when the only other segments are trivial', () => {
    expect(matchFilter('cd packages/core && git status')?.id).toBe('git-status');
    expect(matchFilter('git diff HEAD~1; echo done')?.id).toBe('git-diff');
  });

  it('never matches piped commands', () => {
    expect(matchFilter('git status | head -n 5')).toBeUndefined();
    expect(matchFilter('docker logs api | grep error')).toBeUndefined();
  });

  it('still splits on || without treating it as a pipe', () => {
    expect(matchFilter('git status || true')?.id).toBe('git-status');
  });

  it('returns undefined when two non-trivial segments match different filters', () => {
    expect(matchFilter('git status && git diff')).toBeUndefined();
  });

  it('never matches when any non-trivial segment has no filter (its output would be rewritten too)', () => {
    expect(matchFilter('git checkout main && ./run-tests.sh')).toBeUndefined();
    expect(matchFilter('git status && node scripts/build.js')).toBeUndefined();
  });

  it('splits multi-line command bodies on newlines', () => {
    expect(normalizeCommand('git checkout main\n./run-tests.sh')).toEqual(['git checkout main', './run-tests.sh']);
    expect(matchFilter('git checkout main\n./run-tests.sh')).toBeUndefined();
  });

  it('matches when every non-trivial segment matches the same filter', () => {
    expect(matchFilter('git add . && git commit -m "msg"')?.id).toBe('git-ok');
  });

  it('returns undefined for unknown or trivial-only commands', () => {
    expect(matchFilter('cargo build')).toBeUndefined();
    expect(matchFilter('cd /tmp && echo hi')).toBeUndefined();
    expect(matchFilter('')).toBeUndefined();
  });

  it('matches test, lint, tsc and log commands', () => {
    expect(matchFilter('npx vitest run src/foo.test.ts')?.id).toBe('vitest');
    expect(matchFilter('pnpm test')?.id).toBe('vitest');
    expect(matchFilter('pnpm check')?.id).toBe('tsc');
    expect(matchFilter('tsc --noEmit')?.id).toBe('tsc');
    expect(matchFilter('npx eslint src/')?.id).toBe('eslint');
    expect(matchFilter('docker logs api-container')?.id).toBe('log-dedupe');
    expect(matchFilter('kubectl logs pod/api-6f7d')?.id).toBe('log-dedupe');
    expect(matchFilter('tail -n 500 server.log')?.id).toBe('log-dedupe');
  });
});

describe('truncationMarker', () => {
  it('is a single short line naming the omitted count', () => {
    const marker = truncationMarker(7);
    expect(marker).toContain('+7 more lines omitted');
    expect(marker).not.toContain('\n');
    expect(marker.startsWith('[t0 token-opt:')).toBe(true);
  });
});
