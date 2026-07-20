/**
 * In-process accumulator for token savings inferred by the token optimization
 * mode. All figures are chars/4 estimates — any surface reporting them must
 * label them "inferred (chars/4 estimate)"; only provider usage fields count
 * as verified.
 */
import type { SavingsRecord } from './types.js';

export interface CategoryStats {
  before: number;
  after: number;
  saved: number;
  count: number;
}

export interface TokenOptStats {
  totalBefore: number;
  totalAfter: number;
  saved: number;
  byCategory: Record<string, CategoryStats>;
}

const records: SavingsRecord[] = [];

/** Record one rewrite's inferred token counts (before/after the rewrite). */
export function recordSaving(category: string, before: number, after: number): void {
  records.push({ category, before, after });
}

/** Snapshot of accumulated inferred savings; safe to mutate by callers. */
export function getStats(): TokenOptStats {
  const byCategory: Record<string, CategoryStats> = {};
  let totalBefore = 0;
  let totalAfter = 0;

  for (const { category, before, after } of records) {
    totalBefore += before;
    totalAfter += after;
    const entry = (byCategory[category] ??= { before: 0, after: 0, saved: 0, count: 0 });
    entry.before += before;
    entry.after += after;
    entry.saved += before - after;
    entry.count += 1;
  }

  return { totalBefore, totalAfter, saved: totalBefore - totalAfter, byCategory };
}

export function resetStats(): void {
  records.length = 0;
}
