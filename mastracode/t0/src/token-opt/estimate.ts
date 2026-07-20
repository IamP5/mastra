/**
 * Token estimation for the token optimization mode. Uses the chars/4
 * convention (RTK-style) — figures derived from it are always inferred
 * estimates, never verified provider counts. No tokenizer dependencies.
 */

/** Inferred token count: `ceil(chars / 4)`; empty text estimates to 0. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Never-worse guard: a filter result is only used when it estimates strictly
 * cheaper than the raw text; otherwise the raw text wins.
 */
export function neverWorse(raw: string, filtered: string): string {
  return estimateTokens(filtered) < estimateTokens(raw) ? filtered : raw;
}
