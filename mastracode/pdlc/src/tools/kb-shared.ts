/**
 * Shared plumbing for kb_status/kb_commit: shelling out to the repo-versioned
 * `.pdlc/pdlc-sync.mjs` script and parsing its stdout JSON. Never statically
 * imports the .mjs script — see tsup.config.ts's inlining-trap note; the
 * script is always resolved from `repoRoot` at runtime and spawned as a
 * subprocess.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface KbToolPaths {
  /** Absolute path to the value-stream repo root (also the sync script's cwd). */
  repoRoot: string;
  /** Absolute path to the resolved session mount (repoRoot or a product bundle). */
  mount: string;
  /** Set when `assessSkew` (src/skew.ts) put this repo in read-only mode — write tools refuse instead of running. */
  readOnly?: { reason: string };
}

/** Typed refusal shared by every write tool (kb_commit/kb_add_product/kb_share) when the repo is read-only. kb_status keeps working regardless. */
export function refuseReadOnly(readOnly: { reason: string }): { state: string; message: string } {
  return { state: 'needs-you', message: `This value stream is read-only right now. ${readOnly.reason}` };
}

/** `--scope` value: mount-relative path from repoRoot, or "." at the root mount. */
export function scopeArg(repoRoot: string, mount: string): string {
  const rel = path.relative(repoRoot, mount);
  return rel === '' ? '.' : rel;
}

function syncScriptPath(repoRoot: string): string {
  return path.join(repoRoot, '.pdlc', 'pdlc-sync.mjs');
}

/**
 * Runs a pdlc-sync.mjs subcommand and parses its stdout JSON. The script
 * always exits 0 and reports failures inside the JSON body, so a thrown
 * error here means the subprocess itself could not run (missing script,
 * node crash, etc).
 */
export function runSync(repoRoot: string, args: string[]): Record<string, unknown> {
  const out = execFileSync(process.execPath, [syncScriptPath(repoRoot), ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return JSON.parse(out) as Record<string, unknown>;
}

/**
 * The single choke point every kb_* tool must route raw git/exec text
 * through before it can reach the PM. Spec invariant 7 ("The PM never sees
 * git") is violated the instant `result.error`/`err.message` — which can
 * contain literal `Command failed: git commit -m ...` style text — is
 * interpolated straight into a PM-facing `message`/`details` field. This
 * returns a generic, PM-safe refusal and best-effort appends the raw text
 * to a non-PM-facing log file (`.pdlc/local/last-error.log`) instead, so
 * the information isn't lost, just kept out of chat.
 */
export function pmSafeError(raw: string, verbPhrase: string, repoRoot?: string): { state: string; message: string } {
  if (repoRoot) {
    try {
      const logPath = path.join(repoRoot, '.pdlc', 'local', 'last-error.log');
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `${new Date().toISOString()} [${verbPhrase}] ${raw}\n`);
    } catch {
      // Best-effort only — a logging failure must never block or alter the
      // PM-safe message returned below.
    }
  }
  return {
    state: 'needs-you',
    message: `Couldn't ${verbPhrase} — something went wrong on this computer. Try again; if it keeps happening, ask an engineer.`,
  };
}

export type Finding = { layer: number; severity: string; path: string; msg: string };

export function findingsToPmLines(findings: Finding[] | undefined): string[] {
  if (!findings) return [];
  return findings.filter((f) => f.severity === 'error').map((f) => `${f.path}: ${f.msg}`);
}

// ---------------------------------------------------------------------------
// One-HITL-question-per-session gate (skill's session-open protocol, SKILL.md
// pm-discovery §"One HITL question per session").
//
// This is a lightweight, standalone frontmatter scalar reader — it
// deliberately does NOT import okf-check.mjs's parseFrontmatter (see the
// tsup.config.ts inlining-trap note above: that script must only ever be
// resolved from repoRoot at runtime and spawned as a subprocess, never
// statically imported into this package's bundle). It only needs to read a
// couple of flat scalar fields out of Question frontmatter, so a minimal
// regex reader is enough and keeps this module dependency-free.
// ---------------------------------------------------------------------------

/** question_type values that resolve via a human-in-the-loop conversation (SKILL.md's mode table). */
const HITL_QUESTION_TYPES = new Set(['grilling', 'prototype', 'experiment', 'task']);
/** question_type values that always resolve away-from-keyboard, never counted against the cap. */
const AFK_QUESTION_TYPES = new Set(['research', 'benchmark']);

/** Matches a Question doc's path, e.g. "products/checkout/discoveries/x/questions/01-title.md". */
const QUESTION_DOC_RE = /(^|\/)questions\/\d+-[^/]+\.md$/;

function extractFrontmatterScalar(raw: string, field: string): string | undefined {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return undefined;
  const re = new RegExp(`^${field}:[ \\t]*(.*)$`, 'm');
  const fmText = fmMatch[1] ?? '';
  const m = fmText.match(re);
  if (!m) return undefined;
  const value = (m[1] ?? '').trim();
  const quoted = value.match(/^"(.*)"$|^'(.*)'$/);
  return quoted ? (quoted[1] ?? quoted[2] ?? '') : value;
}

/**
 * A `task` question is HITL by default; it opts out only when the doc
 * itself carries an explicit AFK marker (`mode: afk` or `afk: true` in
 * frontmatter) — see SKILL.md's `task` row ("HITL/AFK — doing that unblocks
 * a decision").
 */
function isAfkMarked(raw: string): boolean {
  const mode = extractFrontmatterScalar(raw, 'mode');
  if (mode && mode.toLowerCase() === 'afk') return true;
  const afk = extractFrontmatterScalar(raw, 'afk');
  if (afk && /^true$/i.test(afk)) return true;
  return false;
}

function readWorkingFileOrNull(repoRoot: string, relPath: string): string | null {
  try {
    return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
  } catch {
    return null;
  }
}

function readFileAtHeadOrNull(repoRoot: string, relPath: string): string | null {
  try {
    return execFileSync('git', ['show', `HEAD:${relPath}`], { cwd: repoRoot, encoding: 'utf8' });
  } catch {
    return null;
  }
}

/** Parses NUL-delimited `git status --porcelain -z`, dropping the paired original-path field of a rename/copy — mirrors pdlc-sync.mjs's parsePorcelainPaths. */
function parsePorcelainPathsZ(porcelainZOutput: string): string[] {
  const entries = porcelainZOutput.split('\0').filter((e) => e !== '');
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? '';
    const statusCodes = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (statusCodes.includes('R') || statusCodes.includes('C')) i++;
  }
  return paths;
}

export type HitlResolution = { path: string; questionType: string };

/**
 * Inspects the pending change-set (git status against repoRoot, NOT yet
 * staged by cmdCommit) for question docs whose `status` flips to `resolved`
 * in an HITL-mode `question_type`. research/benchmark are AFK and never
 * returned; `task` is HITL unless the doc carries an AFK marker. Call this
 * BEFORE delegating to pdlc-sync.mjs cmdCommit — it only reads git state and
 * never mutates the tree or HEAD.
 */
export function findHitlResolutionsInChangeSet(repoRoot: string): HitlResolution[] {
  let statusOut: string;
  try {
    statusOut = execFileSync('git', ['status', '--porcelain', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  } catch {
    return [];
  }
  const dirtyPaths = parsePorcelainPathsZ(statusOut);
  const resolutions: HitlResolution[] = [];
  for (const relPath of dirtyPaths) {
    if (!QUESTION_DOC_RE.test(relPath)) continue;
    const working = readWorkingFileOrNull(repoRoot, relPath);
    if (working === null) continue; // deleted, not a resolution
    const afterStatus = extractFrontmatterScalar(working, 'status');
    if (afterStatus !== 'resolved') continue;
    const beforeRaw = readFileAtHeadOrNull(repoRoot, relPath);
    const beforeStatus = beforeRaw ? extractFrontmatterScalar(beforeRaw, 'status') : undefined;
    if (beforeStatus === 'resolved') continue; // already resolved at HEAD — not a flip

    const questionType = extractFrontmatterScalar(working, 'question_type');
    if (!questionType || AFK_QUESTION_TYPES.has(questionType)) continue;
    if (!HITL_QUESTION_TYPES.has(questionType)) continue;
    if (questionType === 'task' && isAfkMarked(working)) continue;

    resolutions.push({ path: relPath, questionType });
  }
  return resolutions;
}

/** PM-language refusal for a second HITL resolution landing in the same process/session. */
export function hitlCapRefusal(): { state: string; message: string } {
  return {
    state: 'needs-you',
    message: 'This session already resolved its deep question — start a new session to take the next one.',
  };
}
