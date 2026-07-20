/**
 * Lint/typecheck output filters: tsc diagnostics grouped by file and eslint
 * stylish output aggregated by rule + file counts. Every error keeps its
 * file/line coordinates or an aggregate count — errors are summarized under
 * caps, never silently dropped.
 */
import type { CommandFilter } from '../types.js';
import { CAP_ERRORS, CAP_WARNINGS, truncationMarker } from './classify.js';

const TSC_ERROR = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.*)$/;
const PER_FILE_ERROR_CAP = 5;
const MESSAGE_TRUNC = 120;

export const tscFilter: CommandFilter = {
  id: 'tsc',
  match: command =>
    /^(?:npx\s+|pnpm\s+(?:exec\s+|dlx\s+)?|yarn\s+)?tsc\b/.test(command) ||
    /^(?:pnpm|npm|yarn)\s+(?:run\s+)?check\b/.test(command),
  apply: raw => {
    const byFile = new Map<string, string[]>();
    const globalErrors: string[] = [];
    for (const line of raw.split('\n')) {
      const clean = line.trimEnd();
      const m = TSC_ERROR.exec(clean);
      if (!m) {
        // Diagnostics without a `file(line,col)` prefix (global TS2688/TS5083
        // errors, `--pretty` output) are kept verbatim — never mask an error.
        if (/\berror TS\d+/.test(clean)) globalErrors.push(clean.trim());
        continue;
      }
      const [, file = '', ln = '', col = '', code = '', message = ''] = m;
      const formatted = `${file}(${ln},${col}) — ${code} ${message.slice(0, MESSAGE_TRUNC)}`;
      const list = byFile.get(file);
      if (list) list.push(formatted);
      else byFile.set(file, [formatted]);
    }
    if (byFile.size === 0 && globalErrors.length === 0) return raw;
    const total = globalErrors.length + [...byFile.values()].reduce((n, list) => n + list.length, 0);
    const fileNote = byFile.size > 0 ? ` in ${byFile.size} file${byFile.size === 1 ? '' : 's'}` : '';
    const out = [`${total} error${total === 1 ? '' : 's'}${fileNote}:`, ...globalErrors];
    let fileIndex = 0;
    for (const [file, errors] of byFile) {
      fileIndex += 1;
      if (fileIndex > CAP_ERRORS) {
        out.push(truncationMarker(byFile.size - CAP_ERRORS, 'files with errors'));
        break;
      }
      for (const error of errors.slice(0, PER_FILE_ERROR_CAP)) out.push(error);
      if (errors.length > PER_FILE_ERROR_CAP) {
        out.push(truncationMarker(errors.length - PER_FILE_ERROR_CAP, `errors in ${file}`));
      }
    }
    return out.join('\n');
  },
};

/** eslint stylish problem line: `  1:10  error  message  rule-id`. */
const ESLINT_PROBLEM = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}(\S+)$/;
/** Problem line with no trailing rule id (fatal parsing errors). */
const ESLINT_PROBLEM_NO_RULE = /^\s+(\d+):(\d+)\s+(error|warning)\s+(\S.*)$/;

export const eslintFilter: CommandFilter = {
  id: 'eslint',
  match: command =>
    /^(?:npx\s+|pnpm\s+(?:exec\s+|dlx\s+)?|yarn\s+)?eslint\b/.test(command) ||
    /^(?:pnpm|npm|yarn)\s+(?:run\s+)?lint\b/.test(command),
  apply: raw => {
    const ruleCounts = new Map<string, number>();
    const fileCounts = new Map<string, number>();
    const ruleless: string[] = [];
    let currentFile = '';
    let summary = '';
    let parsed = 0;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('✖')) {
        summary = trimmed;
        continue;
      }
      const problem = ESLINT_PROBLEM.exec(line);
      if (problem) {
        parsed += 1;
        const rule = problem[5] ?? '';
        ruleCounts.set(rule, (ruleCounts.get(rule) ?? 0) + 1);
        if (currentFile !== '') fileCounts.set(currentFile, (fileCounts.get(currentFile) ?? 0) + 1);
        continue;
      }
      if (ESLINT_PROBLEM_NO_RULE.test(line)) {
        // Fatal problems (e.g. `Parsing error: ...`) carry their meaning in
        // the message, not a rule id — keep them verbatim, never mask.
        parsed += 1;
        ruleless.push(currentFile === '' ? trimmed : `${currentFile} ${trimmed}`);
        continue;
      }
      if (trimmed !== '' && !/^\s/.test(line)) currentFile = trimmed;
    }
    if (parsed === 0) return raw;
    const out: string[] = [...ruleless];
    const rules = [...ruleCounts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [rule, count] of rules.slice(0, CAP_WARNINGS)) out.push(`${rule} (${count}x)`);
    if (rules.length > CAP_WARNINGS) out.push(truncationMarker(rules.length - CAP_WARNINGS, 'rules'));
    const files = [...fileCounts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [file, count] of files.slice(0, CAP_WARNINGS)) out.push(`${file}: ${count}`);
    if (files.length > CAP_WARNINGS) out.push(truncationMarker(files.length - CAP_WARNINGS, 'files'));
    if (summary !== '') out.push(summary);
    return out.join('\n');
  },
};

export const lintFilters: CommandFilter[] = [tscFilter, eslintFilter];
