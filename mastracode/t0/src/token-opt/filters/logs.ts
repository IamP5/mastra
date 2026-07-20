/**
 * Log deduplication filter: normalizes volatile tokens (timestamps, UUIDs,
 * hex, big integers, absolute paths) to bucket repeated lines, then emits a
 * severity summary plus the top unique error/warning lines. Errors are always
 * surfaced first and never dropped below the cap; info lines are only
 * counted. Short outputs (<30 lines) pass through untouched.
 */
import type { CommandFilter } from '../types.js';
import { CAP_WARNINGS, truncationMarker } from './classify.js';

const MIN_LINES = 30;
const WARNING_TOP = 5;
const LINE_TRUNC = 160;

const ERROR_LINE = /\b(?:error|err|fatal|panic|critical|exception|traceback|unhandled)\b/i;
/** CamelCase exception names (`ValueError`, `NullPointerException`, `UnhandledPromiseRejection`). */
const ERROR_NAME = /[A-Z]\w*(?:Error|Exception|Rejection)\b/;
/** Indented or stack-frame lines that continue the error above them. */
const ERROR_CONTINUATION = /^\s+\S|^\s*at\s+\S/;
const WARN_LINE = /\bwarn(?:ing)?\b/i;

function isErrorLine(line: string): boolean {
  return ERROR_LINE.test(line) || ERROR_NAME.test(line);
}

function normalizeLine(line: string): string {
  return line
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<ts>')
    .replace(/\b[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\b/g, '<ts>')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<ts>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-fA-F]+\b/g, '<hex>')
    .replace(/(?:\/[\w.-]+){2,}\/?/g, '<path>')
    .replace(/\b\d{4,}\b/g, '<n>');
}

interface Bucket {
  first: string;
  count: number;
}

function topBuckets(buckets: Map<string, Bucket>, limit: number): Bucket[] {
  return [...buckets.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

function formatBucket(bucket: Bucket): string {
  const prefix = bucket.count > 1 ? `[×${bucket.count}] ` : '';
  return `${prefix}${bucket.first.trim().slice(0, LINE_TRUNC)}`;
}

/** Summarize noisy log output; returns the input unchanged when it is small. */
export function dedupeLogs(output: string): string {
  const lines = output.split('\n').filter(line => line.trim() !== '');
  if (lines.length < MIN_LINES) return output;
  const errors = new Map<string, Bucket>();
  const warnings = new Map<string, Bucket>();
  let errorCount = 0;
  let warningCount = 0;
  let inErrorBlock = false;
  for (const line of lines) {
    let target: Map<string, Bucket> | undefined;
    if (isErrorLine(line) || (inErrorBlock && ERROR_CONTINUATION.test(line))) {
      // Continuations (traceback frames, indented assertion detail) belong to
      // the error above — they must never be counted away as info.
      errorCount += 1;
      target = errors;
      inErrorBlock = true;
    } else if (WARN_LINE.test(line)) {
      warningCount += 1;
      target = warnings;
      inErrorBlock = false;
    } else {
      inErrorBlock = false;
    }
    if (!target) continue;
    const key = normalizeLine(line);
    const bucket = target.get(key);
    if (bucket) bucket.count += 1;
    else target.set(key, { first: line, count: 1 });
  }
  const out = [
    `Log summary: ${lines.length} lines, ${errorCount} errors (${errors.size} unique), ${warningCount} warnings`,
  ];
  for (const bucket of topBuckets(errors, CAP_WARNINGS)) out.push(formatBucket(bucket));
  if (errors.size > CAP_WARNINGS) out.push(truncationMarker(errors.size - CAP_WARNINGS, 'unique errors'));
  for (const bucket of topBuckets(warnings, WARNING_TOP)) out.push(formatBucket(bucket));
  return out.join('\n');
}

/** Line shape that suggests machine log output: a timestamp or a severity tag. */
const LOG_SHAPED_LINE =
  /\d{2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}|\b(?:error|err|fatal|panic|critical|warn(?:ing)?|info|debug|trace)\b/i;

/**
 * Heuristic guard for the processor's generic dedupe fallback: only genuinely
 * log-shaped text (mostly timestamped or severity-tagged lines) may be
 * replaced by a summary. Source files, JSON payloads, and other structured
 * tool results must never collapse to a "Log summary" line.
 */
export function looksLikeLog(output: string): boolean {
  const lines = output.split('\n').filter(line => line.trim() !== '');
  if (lines.length < MIN_LINES) return false;
  let shaped = 0;
  for (const line of lines) if (LOG_SHAPED_LINE.test(line)) shaped += 1;
  return shaped / lines.length >= 0.5;
}

export const logDedupeFilter: CommandFilter = {
  id: 'log-dedupe',
  match: command =>
    /^(?:docker|podman)\s+logs\b/.test(command) ||
    /^kubectl\s+logs\b/.test(command) ||
    /^tail\b/.test(command),
  apply: raw => dedupeLogs(raw),
};
