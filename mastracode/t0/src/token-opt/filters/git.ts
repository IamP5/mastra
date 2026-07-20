/**
 * Git output filters (RTK-style compaction reimplemented for RAW captured
 * output — commands can never be re-run with different flags). Failure-shaped
 * output is always preserved: git-ok returns input unchanged on any
 * error/conflict keyword, and the status/diff/log filters keep every
 * conflict, state, and changed line.
 */
import type { CommandFilter } from '../types.js';
import { CAP_LIST, truncationMarker } from './classify.js';

/** Global `git` options before the subcommand, e.g. `git -C path status`. */
const GIT_OPTS = String.raw`(?:\s+-[A-Za-z]\s+\S+|\s+--no-pager)*`;

const PER_HUNK_CAP = 100;
const GLOBAL_DIFF_CAP = 500;
const BODY_LINES_PER_COMMIT = 3;

const STATUS_CODES: Record<string, string> = {
  'modified': 'M',
  'new file': 'A',
  'deleted': 'D',
  'renamed': 'R',
  'copied': 'C',
};

export const gitStatusFilter: CommandFilter = {
  id: 'git-status',
  match: command => new RegExp(`^git${GIT_OPTS}\\s+status\\b`).test(command),
  apply: raw => {
    const out: string[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      if (/\(use "git /.test(trimmed)) continue;
      const entry = trimmed.match(/^([a-z][a-z ]*[a-z]):\s+(.+)$/);
      if (entry) {
        const label = entry[1] ?? '';
        const file = entry[2] ?? '';
        out.push(`${STATUS_CODES[label] ?? label} ${file}`);
        continue;
      }
      // Branch line, section headers, untracked names, merge/rebase/
      // detached-HEAD state lines stay verbatim.
      out.push(trimmed);
    }
    if (out.length === 0) return 'clean — nothing to commit';
    return out.join('\n');
  },
};

/**
 * Git's own diagnostics start at column 0 (`fatal:`, `error:`, `usage:`) —
 * well-formed diff body lines always carry a prefix char, so this can never
 * match inside real diff content. Failing invocations pass through untouched.
 */
const GIT_DIAGNOSTIC = /^(?:fatal|error|usage):/m;

export const gitDiffFilter: CommandFilter = {
  id: 'git-diff',
  match: command => new RegExp(`^git${GIT_OPTS}\\s+(?:diff|show)\\b`).test(command),
  apply: raw => {
    if (GIT_DIAGNOSTIC.test(raw)) return raw;
    const out: string[] = [];
    let hunkChanged = 0;
    let hunkOmitted = 0;
    const flushHunk = (): void => {
      if (hunkOmitted > 0) out.push(truncationMarker(hunkOmitted, 'changed lines in this hunk'));
      hunkChanged = 0;
      hunkOmitted = 0;
    };
    for (const line of raw.split('\n')) {
      if (line.startsWith('diff --git')) {
        flushHunk();
        const name = line.match(/ b\/(.+)$/);
        out.push(name?.[1] ?? line);
      } else if (line.startsWith('@@')) {
        flushHunk();
        out.push(line);
      } else if (
        line.startsWith('+++') ||
        line.startsWith('---') ||
        line.startsWith('index ') ||
        /^(?:old mode|new mode|new file mode|deleted file mode|similarity index|dissimilarity index)/.test(line)
      ) {
        continue;
      } else if (line.startsWith('+') || line.startsWith('-')) {
        hunkChanged += 1;
        if (hunkChanged <= PER_HUNK_CAP) out.push(line);
        else hunkOmitted += 1;
      } else if (line.startsWith('commit ') || /^rename (?:from|to) /.test(line)) {
        // `git show` commit header / rename info — cheap and identifying.
        flushHunk();
        out.push(line);
      } else if (/^Exit code: \d+/.test(line)) {
        // Shell-tool exit status — never a diff line, never dropped.
        flushHunk();
        out.push(line);
      }
      // Context lines and remaining metadata are dropped.
    }
    flushHunk();
    // Nothing recognized in non-empty output: unknown shape, never guess.
    if (out.length === 0) return raw;
    if (out.length > GLOBAL_DIFF_CAP) {
      const omitted = out.length - GLOBAL_DIFF_CAP;
      return [...out.slice(0, GLOBAL_DIFF_CAP), truncationMarker(omitted)].join('\n');
    }
    return out.join('\n');
  },
};

export const gitLogFilter: CommandFilter = {
  id: 'git-log',
  match: command => new RegExp(`^git${GIT_OPTS}\\s+log\\b`).test(command),
  apply: raw => {
    interface ParsedCommit {
      hash: string;
      subject: string;
      body: string[];
    }
    const lines = raw.split('\n');
    const commits: ParsedCommit[] = [];
    let current: ParsedCommit | undefined;
    for (const line of lines) {
      const header = line.match(/^commit ([0-9a-f]{7,40})\b/);
      if (header) {
        current = { hash: (header[1] ?? '').slice(0, 7), subject: '', body: [] };
        commits.push(current);
        continue;
      }
      if (!current) continue;
      if (/^(?:Author|AuthorDate|Commit|CommitDate|Date|Merge):/.test(line)) continue;
      const message = line.match(/^ {4}(.*)$/);
      if (!message) continue;
      const text = (message[1] ?? '').trimEnd();
      if (text === '') continue;
      if (/^(?:Signed-off-by|Co-authored-by):/i.test(text)) continue;
      if (current.subject === '') current.subject = text;
      else current.body.push(text);
    }
    if (commits.length === 0) {
      // --oneline or unrecognized shape: only cap the list.
      const kept = lines.filter(line => line.trim() !== '');
      if (kept.length <= CAP_LIST) return kept.join('\n');
      return [...kept.slice(0, CAP_LIST), truncationMarker(kept.length - CAP_LIST, 'commits')].join('\n');
    }
    const out: string[] = [];
    for (const commit of commits.slice(0, CAP_LIST)) {
      out.push(`${commit.hash} ${commit.subject}`.slice(0, 100));
      for (const body of commit.body.slice(0, BODY_LINES_PER_COMMIT)) out.push(`  ${body}`);
      if (commit.body.length > BODY_LINES_PER_COMMIT) {
        out.push(`  [+${commit.body.length - BODY_LINES_PER_COMMIT} body lines]`);
      }
    }
    if (commits.length > CAP_LIST) {
      out.push(truncationMarker(commits.length - CAP_LIST, 'commits'));
    }
    return out.join('\n');
  },
};

/** Any of these means the operation did NOT succeed cleanly — never touch. */
const GIT_FAILURE = /\b(?:error|conflict|conflicts|rejected|fatal|denied|failed)\b/i;

export const gitOkFilter: CommandFilter = {
  id: 'git-ok',
  match: command =>
    new RegExp(`^git${GIT_OPTS}\\s+(?:add|commit|push|pull|checkout|fetch)\\b`).test(command),
  apply: raw => {
    if (GIT_FAILURE.test(raw)) return raw;
    const trimmed = raw.trim();
    if (trimmed === '') return 'ok';
    const commit = trimmed.match(/^\[.+?\b([0-9a-f]{7,12})\]\s+(.*)$/m);
    if (commit) {
      const hash = commit[1] ?? '';
      const message = commit[2] ?? '';
      return `ok ${hash} ${message.slice(0, 60)}`;
    }
    const checkout = trimmed.match(/Switched to (?:a new )?branch '(.+)'/);
    if (checkout) return `ok ${checkout[1] ?? ''}`;
    if (/^To\s+\S+/m.test(trimmed)) return 'ok pushed';
    if (/^(?:Everything up-to-date|Already up to date\.?)$/m.test(trimmed)) return 'ok up-to-date';
    const shortstat = trimmed.match(/^\s*(\d+ files? changed.*)$/m);
    if (shortstat) return shortstat[1] ?? trimmed;
    // Unrecognized success shape: keep it, never guess.
    return raw;
  },
};

export const gitFilters: CommandFilter[] = [gitStatusFilter, gitDiffFilter, gitLogFilter, gitOkFilter];
