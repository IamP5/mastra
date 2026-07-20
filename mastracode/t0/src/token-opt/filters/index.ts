/**
 * Command output filter registry for the token optimization mode. Order
 * matters: specific filters come before generic ones. `matchFilter` is the
 * bound single-arg entry point the wire-compression processor uses.
 */
import type { CommandFilter } from '../types.js';
import { matchFilterIn } from './classify.js';
import { gitStatusFilter, gitDiffFilter, gitLogFilter, gitOkFilter } from './git.js';
import { testRunnerFilter } from './test.js';
import { tscFilter, eslintFilter } from './lint.js';
import { logDedupeFilter } from './logs.js';

export const commandFilters: CommandFilter[] = [
  gitStatusFilter,
  gitDiffFilter,
  gitLogFilter,
  gitOkFilter,
  testRunnerFilter,
  tscFilter,
  eslintFilter,
  logDedupeFilter,
];

/** Resolve the filter (if any) allowed to compress `command`'s output. */
export function matchFilter(command: string): CommandFilter | undefined {
  return matchFilterIn(command, commandFilters);
}

export { normalizeCommand, CAP_ERRORS, CAP_WARNINGS, CAP_LIST, truncationMarker } from './classify.js';
export { dedupeLogs, looksLikeLog } from './logs.js';
export { extractErrorBlocks } from './test.js';
