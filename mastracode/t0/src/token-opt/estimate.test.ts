import { describe, expect, it } from 'vitest';
import { estimateTokens, neverWorse } from './estimate.js';

describe('estimateTokens', () => {
  it('returns 0 for the empty string', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('rounds chars/4 up', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });
});

describe('neverWorse', () => {
  it('keeps the filtered text when it is strictly cheaper', () => {
    const raw = 'x'.repeat(40);
    const filtered = 'x'.repeat(8);
    expect(neverWorse(raw, filtered)).toBe(filtered);
  });

  it('falls back to raw when the filter saves nothing', () => {
    const raw = 'abcdefgh'; // 2 tokens
    expect(neverWorse(raw, 'abcdefg')).toBe(raw); // still 2 tokens
    expect(neverWorse(raw, raw)).toBe(raw);
  });

  it('falls back to raw when the filter is more expensive', () => {
    const raw = 'short';
    expect(neverWorse(raw, 'much longer filtered output')).toBe(raw);
  });

  it('handles empty inputs', () => {
    expect(neverWorse('', '')).toBe('');
    expect(neverWorse('abcd', '')).toBe('');
  });
});
