/**
 * Shared types for the t0-code token optimization mode.
 *
 * `TokenOptLevel` mirrors the `tokenOptLevel` session-state key exposed by the
 * SDK; command filters (see `filters/`) and the wire-compression processor
 * consume these contracts.
 */

export type TokenOptLevel = 'off' | 'on' | 'ultra';

export interface FilterContext {
  level: Exclude<TokenOptLevel, 'off'>;
}

export interface CommandFilter {
  /** Stable identifier, e.g. 'git-status', 'vitest', 'log-dedupe'. */
  id: string;
  /** Tested against a single normalized command segment. */
  match(command: string): boolean;
  /** Pure text→text transform; the caller applies the never-worse guard. */
  apply(output: string, ctx: FilterContext): string;
}

export interface SavingsRecord {
  category: string;
  before: number;
  after: number;
}
