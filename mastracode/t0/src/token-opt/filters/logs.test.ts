import { describe, expect, it } from 'vitest';

import type { FilterContext } from '../types.js';
import { dedupeLogs, logDedupeFilter, looksLikeLog } from './logs.js';

const ctx: FilterContext = { level: 'on' };

function isoTs(i: number): string {
  return `2026-07-19T10:${String(i % 60).padStart(2, '0')}:00.123Z`;
}

/** 33 non-empty lines: 20 info, 8 repeated errors, 2 unique errors, 3 warnings. */
function noisyServerLog(): string {
  const lines: string[] = [];
  for (let i = 0; i < 20; i++) lines.push(`${isoTs(i)} INFO  request GET /api/agents/${i} 200 in 12ms`);
  for (let i = 0; i < 8; i++) {
    lines.push(`${isoTs(20 + i)} ERROR failed to connect to redis at cache:6379 (attempt ${1000 + i})`);
  }
  lines.push(`${isoTs(28)} ERROR uncaught exception: TypeError: Cannot read properties of undefined`);
  lines.push(`${isoTs(29)} FATAL out of memory, shutting down worker 7`);
  for (let i = 0; i < 3; i++) lines.push(`${isoTs(30 + i)} WARN  slow query on threads table took ${4500 + i} ms`);
  return lines.join('\n');
}

describe('dedupeLogs', () => {
  it('summarizes counts and buckets repeated errors across volatile tokens', () => {
    const raw = noisyServerLog();
    const out = dedupeLogs(raw);
    const lines = out.split('\n');
    expect(lines[0]).toBe('Log summary: 33 lines, 10 errors (3 unique), 3 warnings');
    expect(out).toContain('[×8]');
    expect(out).toContain('failed to connect to redis at cache:6379');
    expect(out).toContain('uncaught exception: TypeError: Cannot read properties of undefined');
    expect(out).toContain('FATAL out of memory');
    expect(out).toContain('[×3]');
    expect(out).toContain('slow query on threads table');
    expect(out).not.toContain('GET /api/agents');
    expect(out.length).toBeLessThan(raw.length);
  });

  it('caps unique errors with a marker, never dropping them silently', () => {
    const lines: string[] = [];
    for (let i = 0; i < 20; i++) lines.push(`${isoTs(i)} INFO  heartbeat ok seq ${i}`);
    for (let i = 0; i < 12; i++) lines.push(`${isoTs(20 + i)} ERROR unique failure kind ${i} occurred`);
    const out = dedupeLogs(lines.join('\n'));
    expect(out.split('\n')[0]).toBe('Log summary: 32 lines, 12 errors (12 unique), 0 warnings');
    expect(out).toContain('unique failure kind 0 occurred');
    expect(out).toContain('unique failure kind 9 occurred');
    expect(out).not.toContain('unique failure kind 10 occurred');
    expect(out).toContain('[t0 token-opt: +2 more unique errors omitted — re-run without token mode or ask to expand]');
  });

  it('truncates emitted lines to 160 chars but keeps the error visible', () => {
    const long = `ERROR request payload validation blew up: ${'field.name.too.deep '.repeat(20)}`;
    const lines = [long, ...Array.from({ length: 30 }, (_, i) => `${isoTs(i)} INFO  tick ${i}`)];
    const out = dedupeLogs(lines.join('\n'));
    const emitted = out.split('\n').find(line => line.startsWith('ERROR request payload'));
    expect(emitted).toBeDefined();
    expect(emitted).toHaveLength(160);
  });

  it('classifies exception names and traceback frames as errors, never dropping a crash', () => {
    const lines: string[] = [];
    for (let i = 0; i < 40; i++) lines.push(`${isoTs(i)} INFO  request handled ${i}`);
    lines.push('Traceback (most recent call last):');
    lines.push('  File "/app/main.py", line 42, in handle');
    lines.push('    val = int(payload["count"])');
    lines.push("ValueError: invalid literal for int() with base 10: 'abc'");
    const out = dedupeLogs(lines.join('\n'));
    expect(out.split('\n')[0]).toBe('Log summary: 44 lines, 4 errors (4 unique), 0 warnings');
    expect(out).toContain('Traceback (most recent call last):');
    expect(out).toContain('File "/app/main.py", line 42, in handle');
    expect(out).toContain("ValueError: invalid literal for int() with base 10: 'abc'");
  });

  it('classifies Java and Node crash shapes as errors', () => {
    const filler = Array.from({ length: 35 }, (_, i) => `${isoTs(i)} INFO  ok ${i}`);
    const java = dedupeLogs(
      [...filler, 'Exception in thread "main" java.lang.NullPointerException', '\tat com.example.App.run(App.java:12)'].join('\n'),
    );
    expect(java).toContain('java.lang.NullPointerException');
    expect(java).toContain('at com.example.App.run(App.java:12)');
    const node = dedupeLogs([...filler, 'UnhandledPromiseRejection: something broke'].join('\n'));
    expect(node).toContain('UnhandledPromiseRejection: something broke');
  });

  it('returns short output unchanged even when it contains errors', () => {
    const raw = 'ERROR boom\nERROR boom again\nWARN careful\ninfo line\n';
    expect(dedupeLogs(raw)).toBe(raw);
    expect(dedupeLogs('')).toBe('');
  });

  it('is pure: same input twice gives the same output', () => {
    const raw = noisyServerLog();
    expect(dedupeLogs(raw)).toBe(dedupeLogs(raw));
  });
});

describe('looksLikeLog', () => {
  it('accepts timestamped/severity-tagged output', () => {
    expect(looksLikeLog(noisyServerLog())).toBe(true);
  });

  it('rejects source-like or structured text and short output', () => {
    const source = Array.from({ length: 60 }, (_, i) => `export const value${i} = compute(${i});`).join('\n');
    expect(looksLikeLog(source)).toBe(false);
    const json = Array.from({ length: 60 }, (_, i) => `  "field${i}": "value ${i}",`).join('\n');
    expect(looksLikeLog(json)).toBe(false);
    expect(looksLikeLog('short\nlines')).toBe(false);
  });
});

describe('log-dedupe filter', () => {
  it('matches container/pod log and tail commands only', () => {
    expect(logDedupeFilter.match('docker logs api-container')).toBe(true);
    expect(logDedupeFilter.match('kubectl logs pod/api-6f7d')).toBe(true);
    expect(logDedupeFilter.match('tail -n 500 server.log')).toBe(true);
    expect(logDedupeFilter.match('docker ps')).toBe(false);
    expect(logDedupeFilter.match('head server.log')).toBe(false);
  });

  it('delegates to dedupeLogs', () => {
    const raw = noisyServerLog();
    expect(logDedupeFilter.apply(raw, ctx)).toBe(dedupeLogs(raw));
    expect(logDedupeFilter.apply('one line\n', ctx)).toBe('one line\n');
  });
});
