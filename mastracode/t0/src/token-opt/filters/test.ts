/**
 * Test-runner output filter (vitest/jest and `pnpm test`-style wrappers):
 * drops passing noise, keeps every failure block byte-exact plus the final
 * summary lines. Failure blocks are capped (with marker) but never dropped
 * below the cap — masking failures is forbidden.
 *
 * `extractErrorBlocks` is the generic fallback error extractor other filters
 * may reuse; it is a helper, not a registered command filter.
 */
import type { CommandFilter } from '../types.js';
import { CAP_WARNINGS, truncationMarker } from './classify.js';

const FAILURE_START = [
  /^\s*[✗✖×❌●✘]/,
  /\bFAIL\b/,
  /\b(?:AssertionError|Error)\b\s*[:[]/,
  /⎯+\s*Failed/i,
  /Unhandled (?:Rejection|Error)/i,
  /\bELIFECYCLE\b/,
  /command not found/i,
  /^\s*not ok\b/,
  // mocha: "1) test title" failure headers and "N failing" summary
  /^\s*\d+\)\s/,
  /^\s*\d+ failing\b/,
];

const SUMMARY_LINE =
  /^\s*(?:Test Files|Tests|Snapshots|Duration|Start at|Time:|Ran all test suites)\b|^\s*\S.*\b\d+\s+(?:passed|failed|skipped|todo)\b|^Exit code: \d+/;

const PASSING_NOISE = /^\s*(?:✓|✔|PASS\b|stdout \|)/;

function isFailureStart(line: string): boolean {
  return FAILURE_START.some(pattern => pattern.test(line));
}

/** Indented lines, assertion diffs, and code-frame gutters continue a block. */
function isContinuation(line: string): boolean {
  return /^\s+\S/.test(line) || /^[-+|→›❯]/.test(line);
}

export const testRunnerFilter: CommandFilter = {
  id: 'vitest',
  match: command =>
    /^(?:npx\s+|pnpm\s+(?:exec\s+|dlx\s+)?|yarn\s+)?(?:vitest|jest)\b/.test(command) ||
    /^(?:pnpm|npm|yarn)\s+(?:run\s+)?test\b/.test(command),
  apply: raw => {
    const lines = raw.split('\n');
    const failures: string[] = [];
    const summary: string[] = [];
    let blockCount = 0;
    let inBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (isFailureStart(line)) {
        if (!inBlock) {
          blockCount += 1;
          inBlock = true;
        }
        if (blockCount <= CAP_WARNINGS) failures.push(line);
        continue;
      }
      if (inBlock) {
        const next = lines[i + 1] ?? '';
        const continues =
          isContinuation(line) || (line.trim() === '' && isContinuation(next) && !isFailureStart(next));
        if (continues) {
          if (blockCount <= CAP_WARNINGS) failures.push(line);
          continue;
        }
        inBlock = false;
      }
      if (PASSING_NOISE.test(line)) continue;
      if (SUMMARY_LINE.test(line)) summary.push(line.trimEnd());
    }
    // Nothing recognized at all (crashed run, non-vitest/jest runner behind
    // `pnpm test`, ...): unknown shape — return raw, never mask a failure
    // behind an empty result.
    if (failures.length === 0 && summary.length === 0) return raw;
    const out = [...failures];
    if (blockCount > CAP_WARNINGS) out.push(truncationMarker(blockCount - CAP_WARNINGS, 'failures'));
    out.push(...summary);
    return out.join('\n');
  },
};

const BLOCK_START = [/error[\s:[]/i, /\bfail(?:ed|ure)?\b/i, /exception/i, /panic/i, /^Traceback/];
const BLOCK_CONTINUATION = [/^\s+\S/, /^\s*at\s+\S+\s*\(/];

/**
 * Generic error-block extractor: returns each error/failure line together
 * with its indented or stack-frame continuation lines.
 */
export function extractErrorBlocks(output: string): string[] {
  const blocks: string[][] = [];
  let current: string[] | undefined;
  for (const line of output.split('\n')) {
    if (BLOCK_START.some(pattern => pattern.test(line))) {
      current = [line];
      blocks.push(current);
    } else if (current && BLOCK_CONTINUATION.some(pattern => pattern.test(line))) {
      current.push(line);
    } else {
      current = undefined;
    }
  }
  return blocks.map(block => block.join('\n'));
}
