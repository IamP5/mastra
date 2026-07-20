/**
 * Command classification for the token-opt output filters: splits a raw shell
 * command line into normalized segments and decides which registered filter
 * (if any) may compress that command's output.
 *
 * Conservative by design: piped commands never match (the pipe consumer has
 * already transformed the output shape), and a filter is only selected when
 * EVERY non-trivial segment matches that same filter — the raw output is the
 * combined output of all segments, so a single unmatched segment (a script, a
 * build step, ...) could otherwise have its failures rewritten away by a
 * filter meant for its neighbor. Never guess.
 *
 * Also hosts the shared truncation caps + marker so every filter truncates
 * the same way (RTK convention).
 */
import type { CommandFilter } from '../types.js';

/** Max error groups kept before truncation. */
export const CAP_ERRORS = 20;
/** Max warning-level entries kept before truncation. */
export const CAP_WARNINGS = 10;
/** Max list items (commits, files, ...) kept before truncation. */
export const CAP_LIST = 20;

/** One-line marker appended wherever a filter truncates output. */
export function truncationMarker(omitted: number, what = 'lines'): string {
  return `[t0 token-opt: +${omitted} more ${what} omitted — re-run without token mode or ask to expand]`;
}

/** Leading `FOO=bar BAZ="q x"` env assignments on a segment. */
const ENV_ASSIGNMENT = /^(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)+/;
/** Output redirects (`> f`, `>> f`, `2> f`, `2>&1`). */
const REDIRECT = /\s+\d?>>?\s*\S+/g;
/** Segments whose output never benefits from filtering. */
const TRIVIAL_COMMANDS = new Set(['cd', 'echo', 'true', 'pwd', 'export', ':']);

/** A single `|` pipe (not the `||` operator, which is a segment separator). */
function hasPipe(raw: string): boolean {
  return /(^|[^|])\|([^|]|$)/.test(raw);
}

/**
 * Split a shell command line into normalized segments for filter matching:
 * strips env-assignment prefixes and redirects, collapses absolute tool paths
 * (`/usr/bin/git` → `git`), and splits on `&&`, `||`, `;`, and newlines.
 */
export function normalizeCommand(raw: string): string[] {
  return raw
    .split(/&&|\|\||;|\n/)
    .map(segment => {
      let s = segment.trim().replace(ENV_ASSIGNMENT, '');
      s = s.replace(REDIRECT, ' ').replace(/\s{2,}/g, ' ').trim();
      s = s.replace(/^(?:\/[\w@.+-]+)+\/(?=[\w@.+-]+(?:\s|$))/, '');
      return s;
    })
    .filter(segment => segment.length > 0);
}

/**
 * Resolve the filter allowed to compress `command`'s output, out of the given
 * registry (the bound single-arg `matchFilter` lives in `index.ts` to keep
 * this module cycle-free). Returns undefined for piped commands and unless
 * EVERY non-trivial segment matches the same filter (any unmatched segment
 * contributes output the filter does not understand and must not rewrite).
 */
export function matchFilterIn(
  command: string,
  filters: readonly CommandFilter[],
): CommandFilter | undefined {
  if (hasPipe(command)) return undefined;
  let selected: CommandFilter | undefined;
  for (const segment of normalizeCommand(command)) {
    const word = segment.split(/\s+/, 1)[0] ?? '';
    if (TRIVIAL_COMMANDS.has(word)) continue;
    const filter = filters.find(f => f.match(segment));
    if (!filter || (selected && filter !== selected)) return undefined;
    selected = filter;
  }
  return selected;
}
