#!/usr/bin/env node
// pdlc-sync.mjs — the pdlc-studio git-sync transaction layer.
//
// This file is the single source of truth for git logic in a value-stream
// repo: it is copied verbatim into every repo's `.pdlc/` directory at
// bootstrap and IS what a repo runs (no app installation required). It
// mirrors the okf-check.mjs precedent in this same directory — dep-free,
// self-invoking as a CLI, and dynamic-imported in-process by kb_status/
// kb_commit (via `await import(new URL('./okf-check.mjs', import.meta.url))`
// for the gate, and by this repo's own tools for these subcommands).
//
// Zero runtime dependencies: only node:fs, node:path, node:child_process,
// node:url. See issue 10 ("git-sync automation") for the full design; this
// file mechanizes its §2 subcommands, §3 grammar, and §8 failure table.
//
// CLI usage (run from the repo root, or via `process.execPath .pdlc/pdlc-sync.mjs ...`):
//   node .pdlc/pdlc-sync.mjs session-init [--json]
//   node .pdlc/pdlc-sync.mjs commit --scope <mount-rel> [--intent v:t:id] [--body <text>] [--json]
//   node .pdlc/pdlc-sync.mjs recover [--json]
//   node .pdlc/pdlc-sync.mjs approve-ready <spec-id>   (interactive-TTY only — the human-only ready-edge landing path;
//     `pdlc approve <spec-id>` is the PM-facing wrapper — see mastracode/pdlc/src/approve.ts — this raw subcommand
//     stays the authoritative implementation the wrapper shells out to, never something a PM types themselves)
//   node .pdlc/pdlc-sync.mjs push [--json]
//   node .pdlc/pdlc-sync.mjs status [--json] [--scope <mount-rel>]
//   node .pdlc/pdlc-sync.mjs tracker [--json] [--set owner/repo]
//   node .pdlc/pdlc-sync.mjs remote [--json] [--set origin] [--set pending] [--cadence session-end]
//   node .pdlc/pdlc-sync.mjs share-public       (interactive-TTY only — the human-only public-visibility flip, spec invariant 5)
//   node .pdlc/pdlc-sync.mjs stop-guard         (reads HookStdinStop JSON from stdin)
//   node .pdlc/pdlc-sync.mjs guard-git          (reads HookStdinToolEvent JSON from stdin)
//
// Every subcommand reports success/failure via a typed JSON object on
// stdout (never a thrown process exit) — callers (the kb_status/kb_commit
// tools) parse stdout as JSON unconditionally. The two hook subcommands
// (stop-guard, guard-git) additionally follow the SDK's HookStdout
// protocol on the EXIT CODE, not just stdout shape: the SDK's hook
// executor (sdk/src/hooks/executor.ts) only treats a hook as blocking when
// its process exits with code 2 — it ignores stdout content for that
// decision. So stop-guard/guard-git print `{"decision":"block","reason":
// "..."}` on stdout AND set `process.exitCode = 2` whenever
// `result.decision === 'block'`; they exit 0 (leaving process.exitCode
// untouched) for `allow`/`{}` so the executor's additionalContext/warning
// path still works. Every other subcommand always exits 0 regardless of
// its `ok` field.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const COMMITTER_NAME = 'pdlc-studio';
const COMMITTER_EMAIL = 'pdlc-studio@localhost';
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_TIMEOUT_MS = 5_000;
const LOCK_RETRY_INTERVAL_MS = 50;

// ---------------------------------------------------------------------------
// okf-check.mjs — loaded in-process, once, from the same directory.
// ---------------------------------------------------------------------------

let okfPromise;
function loadOkf() {
  okfPromise ??= import(new URL('./okf-check.mjs', import.meta.url));
  return okfPromise;
}

// ---------------------------------------------------------------------------
// path helpers
// ---------------------------------------------------------------------------

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isPathInsideOrEqual(child, parent) {
  if (child === parent) return true;
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ---------------------------------------------------------------------------
// git chokepoint — every git invocation in this file goes through here.
// Structurally refuses to construct any "force" flavor of any git command.
// ---------------------------------------------------------------------------

export function runGit(root, args, opts = {}) {
  if (args.some((a) => typeof a === 'string' && /force/i.test(a))) {
    throw new Error(`runGit: refusing to run a git invocation containing "force": git ${args.join(' ')}`);
  }
  // This script is headless automation — it must never hang waiting on an
  // interactive credential prompt. GIT_TERMINAL_PROMPT=0 makes an
  // auth-required HTTPS remote fail immediately and deterministically
  // ("could not read Username...") instead of blocking; callers may still
  // override via opts.env.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) };
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts, env });
}

function gitOrNull(root, args, opts = {}) {
  try {
    return runGit(root, args, opts);
  } catch {
    return null;
  }
}

function committerEnv() {
  return { ...process.env, GIT_COMMITTER_NAME: COMMITTER_NAME, GIT_COMMITTER_EMAIL: COMMITTER_EMAIL };
}

// ---------------------------------------------------------------------------
// sync.yaml
// ---------------------------------------------------------------------------

export function parseSyncYaml(root) {
  const okf = okfModuleSync();
  const raw = fs.readFileSync(path.join(root, '.pdlc', 'sync.yaml'), 'utf8');
  const parsed = okf.parseYamlSubset(raw);
  return {
    sync_version: parsed.sync_version ?? 1,
    remote: parsed.remote ?? 'none',
    branch: parsed.branch ?? 'main',
    pull: parsed.pull ?? 'rebase',
    push: parsed.push ?? 'every-commit',
    push_retry: parsed.push_retry ?? 1,
    tracker: parsed.tracker ?? 'none',
  };
}

// A handful of subcommands (parseSyncYaml, runGit) are useful to call
// synchronously from tests without awaiting the dynamic okf-check import.
// We resolve it lazily and cache once the async form has loaded; for the
// synchronous callers (parseSyncYaml only needs parseYamlSubset, which has
// no fs-walking side effects) we do a cheap synchronous re-parse instead of
// requiring the dynamic import to have completed first.
function okfModuleSync() {
  // Minimal reimplementation-free path: read+require the same file via a
  // synchronous readFileSync + Function constructor is unnecessary — instead
  // we just inline the tiny scalar/line parser dependency by re-exporting
  // parseYamlSubset from a synchronous require-like path. Node ESM has no
  // sync dynamic import, so we shell out to a tiny inline parser here that
  // is intentionally identical in shape to okf-check's (both are the same
  // "2-space block map + inline list/map" subset), kept deliberately tiny
  // since sync.yaml is a flat scalar map with no nesting.
  return { parseYamlSubset: parseFlatYaml };
}

/** Flat-map-only YAML subset parser (sync.yaml has no nesting) — avoids requiring the async okf-check import for the hot session-init/status path. */
function parseFlatYaml(text) {
  const obj = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (value === '') continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else if (/^-?\d+$/.test(value)) {
      value = Number(value);
    }
    obj[key] = value;
  }
  return obj;
}

// ---------------------------------------------------------------------------
// locking — serializes concurrent kb_commit calls (e.g. parallel AFK subagents)
// ---------------------------------------------------------------------------

function lockPathOf(root) {
  return path.join(root, '.pdlc', 'local', 'commit.lock');
}

export function acquireLock(root, timeoutMs = LOCK_RETRY_TIMEOUT_MS) {
  const lockPath = lockPathOf(root);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
      return lockPath;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let stat;
      try {
        stat = fs.statSync(lockPath);
      } catch {
        continue; // lock disappeared between mkdirSync and statSync — retry
      }
      if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        fs.rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error('commit lock held by another session — try again shortly');
      }
      busyWait(LOCK_RETRY_INTERVAL_MS);
    }
  }
}

export function releaseLock(lockPath) {
  fs.rmSync(lockPath, { recursive: true, force: true });
}

// Node has no synchronous sleep; Atomics.wait on a SharedArrayBuffer is the
// standard dependency-free spin-wait used for short (<1s) intervals.
function busyWait(ms) {
  const sab = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(sab, 0, 0, ms);
}

// ---------------------------------------------------------------------------
// status.json
// ---------------------------------------------------------------------------

function statusPath(root) {
  return path.join(root, '.pdlc', 'local', 'sync-status.json');
}

export function writeSyncStatus(root, status) {
  const dir = path.dirname(statusPath(root));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(statusPath(root), JSON.stringify(status, null, 2));
}

export function readSyncStatus(root) {
  try {
    return JSON.parse(fs.readFileSync(statusPath(root), 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// commit-message grammar (issue 10 §3)
// ---------------------------------------------------------------------------

/** Scope is derived, never agent-supplied: nearest common bundle root of the staged paths, or "stream". */
export function deriveScope(root, stagedAbsPaths, bundles, homeBundleOf) {
  if (stagedAbsPaths.length === 0) return 'stream';
  const homes = stagedAbsPaths.map((p) => homeBundleOf(p, bundles));
  if (homes.some((h) => !h)) return 'stream';
  const first = homes[0];
  const allSame = homes.every((h) => h === first);
  if (!allSame) return 'stream';
  if (first === root) return 'stream';
  return path.basename(first);
}

/**
 * Verb derivation for a single doc from its before/after frontmatter.
 * `before` is null for a new file. Closed set per types.yaml commit_grammar
 * (add/resolve/drop/run/push/update are diff-derivable; recover/migrate/
 * bootstrap are subcommand-level, passed explicitly — see cmdRecover and
 * scaffold.ts's own bootstrap commit).
 */
export function deriveVerbForDoc({ type, before, after }) {
  if (!before) return 'add';
  if (!after) return 'update';
  if (type === 'Benchmark' && before.last_run !== after.last_run) return 'run';
  if (type === 'BacklogItem' && before.status !== 'pushed' && after.status === 'pushed') return 'push';
  if (before.status !== after.status) {
    if (after.status === 'resolved') return 'resolve';
    if (after.status === 'dropped') return 'drop';
  }
  return 'update';
}

/** Verbs a primary-transition candidate may carry — "update" never wins the primary slot over a real flip. */
const PRIMARY_VERBS = new Set(['add', 'resolve', 'drop', 'run', 'push']);

export function isPrimaryVerb(verb) {
  return PRIMARY_VERBS.has(verb);
}

export function buildSubject(scope, verb, type, id) {
  const subject = `pdlc(${scope}): ${verb} ${type.toLowerCase()} ${id}`;
  if (subject.length > 72) {
    throw new Error(`derived commit subject exceeds 72 chars: "${subject}"`);
  }
  return subject;
}

export function buildTrailers(verb, type, primaryPath) {
  return [`Pdlc-Transition: ${verb} ${type.toLowerCase()}`, `Pdlc-Path: ${primaryPath}`];
}

/**
 * Full commit-info derivation over a set of staged docs (relPath, type, verb).
 * Refuses (returns `{ refuse: true, candidates }`) when two or more distinct
 * docs carry a primary (non-"update") verb — that is the two-transitions-
 * staged detector; the caller asks the agent for `--intent v:t:id`.
 */
export function deriveCommitInfo({ root, scope, docs, intent }) {
  if (intent) {
    const [verb, type, id] = intent.split(':');
    if (!verb || !type || !id) {
      throw new Error(`--intent must be "verb:type:id", got "${intent}"`);
    }
    // Intent is a SELECTOR (which staged doc is primary), never an
    // AUTHORITY: the agent cannot assert a verb/type the diff disagrees
    // with. No docs[0] fallback on an id miss — an unmatched id is a
    // refusal, not a guess.
    const doc = docs.find((d) => d.id === id);
    if (!doc) {
      return {
        refuse: true,
        reason: `--intent references id "${id}", which is not among the staged docs`,
        candidates: [],
      };
    }
    if (doc.verb !== verb || doc.type !== type) {
      return {
        refuse: true,
        reason: `--intent "${intent}" disagrees with the diff — "${id}" is actually "${doc.verb} ${doc.type}"`,
        candidates: [{ type: doc.type, id: doc.id, verb: doc.verb, relPath: doc.relPath }],
      };
    }
    return { refuse: false, verb: doc.verb, type: doc.type, id: doc.id, primary: doc };
  }

  const flips = docs.filter((d) => isPrimaryVerb(d.verb));
  if (flips.length > 1) {
    return {
      refuse: true,
      candidates: flips.map((f) => ({ type: f.type, id: f.id, verb: f.verb, relPath: f.relPath })),
    };
  }
  const primary = flips[0] ?? docs[0];
  if (!primary) {
    return { refuse: false, verb: 'update', type: 'file', id: 'changes', primary: { relPath: '.' } };
  }
  return { refuse: false, verb: primary.verb, type: primary.type, id: primary.id, primary };
}

// ---------------------------------------------------------------------------
// git status --porcelain parsing
// ---------------------------------------------------------------------------

/**
 * Parses NUL-delimited `git status --porcelain -z` output into a flat list
 * of paths (destination path only for renames/copies).
 *
 * The human-readable `--porcelain` (no `-z`) form quotes and octal-escapes
 * any non-ASCII path under the default `core.quotePath` — e.g.
 * `"caf\303\251-screenshot.png"` — and its rename lines use `old -> new`
 * text framing. Stripping only the surrounding quote characters (the old
 * approach) left the octal escapes as literal backslash-digit text, which
 * never matches a real bundle directory again, so scope derivation silently
 * degraded to "stream". The `-z` plumbing form is raw, unquoted, NUL-safe
 * bytes; renames are two separate NUL-terminated fields (dest, then orig)
 * with no `" -> "` token, so a rename/copy status consumes the next field
 * and discards it.
 */
export function parsePorcelainPaths(porcelainZOutput) {
  const entries = porcelainZOutput.split('\0').filter((e) => e !== '');
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const statusCodes = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (statusCodes.includes('R') || statusCodes.includes('C')) {
      i++; // consume + discard the paired original-path field
    }
  }
  return paths;
}

/** Splits NUL-delimited plain path-list plumbing output (e.g. `diff --cached --name-only -z`). */
function splitNulPaths(output) {
  return output.split('\0').filter((p) => p !== '');
}

// ---------------------------------------------------------------------------
// commit
// ---------------------------------------------------------------------------

function readFrontmatterAtHead(root, okf, relPath) {
  try {
    const raw = runGit(root, ['show', `HEAD:${relPath}`]);
    return okf.parseFrontmatter(raw).frontmatter;
  } catch {
    return null;
  }
}

function readFrontmatterWorking(root, okf, relPath) {
  try {
    const raw = fs.readFileSync(path.join(root, relPath), 'utf8');
    return okf.parseFrontmatter(raw).frontmatter;
  } catch {
    return null;
  }
}

/**
 * Diffs the working tree against HEAD for every Spec doc and applies the
 * same `grilled -> ready` predicate as cmdCommit step 4b (type Spec,
 * after.status === 'ready', before?.status !== 'ready'). Shared by
 * cmdRecover and cmdSessionInit's dirty+green auto-recover so BOTH refuse
 * to auto-commit a ready flip they did not originate — auto-recover must
 * never be able to land the one human-only edge in the system, no matter
 * whether the flip arrived via a raw working-tree edit or via an
 * edit-then-refused-kb_commit sequence that left the tree dirty. Operates
 * over the full working tree (not a staged subset) because both callers run
 * this BEFORE `git add -A`.
 */
export async function findReadyEdgeFlips(root) {
  const okf = await loadOkf();
  const statusOut = gitOrNull(root, ['status', '--porcelain', '-z']) ?? '';
  const dirtyPaths = parsePorcelainPaths(statusOut);
  const flips = [];
  for (const p of dirtyPaths) {
    if (!p.endsWith('.md') || path.basename(p) === 'index.md') continue;
    const after = readFrontmatterWorking(root, okf, p);
    const before = readFrontmatterAtHead(root, okf, p);
    const type = after?.type ?? before?.type;
    if (type !== 'Spec') continue;
    if (after?.status === 'ready' && before?.status !== 'ready') {
      flips.push(p);
    }
  }
  return flips;
}

export async function cmdCommit(root, { scope, intent, body }) {
  const okf = await loadOkf();
  const lockPath = acquireLock(root);
  try {
    const mountAbs = scope ? path.resolve(root, scope) : root;

    // 1. Dirty-outside-mount is a hard refusal — write-down enforcement at
    // the transaction boundary, checked BEFORE anything is staged.
    const statusOut = gitOrNull(root, ['status', '--porcelain', '-z']) ?? '';
    const dirtyPaths = parsePorcelainPaths(statusOut);
    for (const p of dirtyPaths) {
      if (p.startsWith('.pdlc/local/')) continue;
      const abs = path.resolve(root, p);
      if (!isPathInsideOrEqual(abs, mountAbs)) {
        return { ok: false, state: 'refused', reason: `dirty path outside the mount: ${p}` };
      }
    }

    // 2. Stage only the mount.
    const addPathspec = scope && scope !== '.' ? scope : '.';
    runGit(root, ['add', '-A', '--', addPathspec]);
    const stagedOut = runGit(root, ['diff', '--cached', '--name-only', '-z']);
    const staged = splitNulPaths(stagedOut);
    if (staged.length === 0) {
      return { ok: true, state: 'noop', reason: 'nothing to save' };
    }

    // 3. Structurally-unskippable gate — no bypass flag, no code path to
    // `git commit` below without this returning clean first.
    const findings = okf.runCheck(root, scope);
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length > 0) {
      return { ok: false, state: 'needs-you', findings };
    }

    // 4. Derive scope/verb/type/id from the staged diff.
    const bundles = okf.discoverBundles(root);
    const docs = staged
      .filter((p) => p.endsWith('.md') && path.basename(p) !== 'index.md')
      .map((p) => {
        const after = readFrontmatterWorking(root, okf, p);
        const before = readFrontmatterAtHead(root, okf, p);
        const type = after?.type ?? before?.type;
        if (!type) return null;
        const id = path.basename(p, '.md');
        const verb = deriveVerbForDoc({ type, before, after });
        return { relPath: p, type, id, verb, before, after };
      })
      .filter(Boolean);

    // 4b. Ready-edge guard: `grilled -> ready` on a Spec is the single
    // human-only edge in the system (it commits engineering capacity) — the
    // agent transaction path must never be able to flip it, whether by
    // editing an existing Spec (before?.status !== 'ready') or by adding a
    // brand-new Spec already at `ready`, or via a rename (before == null in
    // both cases, so this catches both bypasses uniformly). A human's own
    // flip lands only through the `approve-ready <spec-id>` subcommand,
    // which is gated on an interactive TTY (agent execute_command is
    // non-TTY) and commits only that one Spec's flip. It deliberately does
    // NOT land via cmdRecover or cmdSessionInit's dirty+green auto-recover —
    // both call findReadyEdgeFlips() before staging anything and refuse
    // with `needs-human` if a ready flip is sitting in the working tree, so
    // auto-recover can never be the path that lands this edge. This is
    // deliberately agent-path-only, not an okf-check rule: a ready Spec is
    // conformant world-state; the question is only who is allowed to author
    // the transition, and how.
    //
    // A refusal here (or the --intent refusal just below, which is reached
    // only once staging has already happened) unstages the mount: leaving a
    // refused ready flip sitting staged would let the NEXT recover pass
    // pick it up and land it via `git add -A`, quietly reopening the path
    // this guard exists to close.
    const readyEdgeFlip = docs.find((d) => d.type === 'Spec' && d.after?.status === 'ready' && d.before?.status !== 'ready');
    if (readyEdgeFlip) {
      runGit(root, ['reset', '--', addPathspec]);
      return {
        ok: false,
        state: 'refused',
        reason: `marking a Spec "ready" is your call — run "pdlc approve ${readyEdgeFlip.id}" in your terminal (${readyEdgeFlip.relPath})`,
      };
    }

    const info = deriveCommitInfo({ root, scope, docs, intent });
    if (info.refuse) {
      runGit(root, ['reset', '--', addPathspec]);
      return {
        ok: false,
        state: 'needs-intent',
        reason: info.reason ?? 'two primary status flips are staged — split the commit or pass --intent verb:type:id',
        candidates: info.candidates,
      };
    }

    const derivedScope = deriveScope(root, staged.map((p) => path.resolve(root, p)), bundles, okf.homeBundleOf);
    const subject = buildSubject(derivedScope, info.verb, info.type, info.id);
    const companions = docs.filter((d) => d.relPath !== info.primary.relPath).map((d) => `- ${d.verb} ${d.type.toLowerCase()} ${d.id}`);
    const trailers = buildTrailers(info.verb, info.type, info.primary.relPath);

    const messageLines = [subject, ''];
    if (body) messageLines.push(body, '');
    if (companions.length > 0) messageLines.push(...companions, '');
    messageLines.push(...trailers);
    const message = messageLines.join('\n');

    // 5. Commit. Author = PM (repo-local git config set at bootstrap);
    // committer = pdlc-studio.
    runGit(root, ['commit', '-m', message], { env: committerEnv() });

    // 6. Push, best-effort — never gates the commit — but only honors the
    // "every-commit" cadence. "session-end"/"manual" leave the commit in
    // the local backlog (`@{u}..HEAD`) for session-init (or an explicit
    // `push` subcommand) to flush later.
    const syncCfg = parseSyncYaml(root);
    const pushResult =
      syncCfg.push === 'every-commit' ? tryPush(root, syncCfg) : { pushed: false, reason: 'cadence-deferred' };

    return {
      ok: true,
      state: 'ok',
      subject,
      message,
      pushed: pushResult.pushed,
      pushReason: pushResult.reason,
      ...(pushResult.reason === 'auth-needed' ? { pushRemedy: 'Run: gh auth login' } : {}),
    };
  } finally {
    releaseLock(lockPath);
  }
}

// ---------------------------------------------------------------------------
// push
// ---------------------------------------------------------------------------

// Signatures git prints when auth is the reason a push/pull failed (HTTPS
// credential prompt disabled/expired, or an SSH key that isn't authorized).
// A generic "sync-blocked" would send the PM into pointless retries; these
// need the "sign in again" remedy instead.
const AUTH_FAILURE_RE = /Authentication failed|could not read Username|Permission denied \(publickey\)|\b403\b/;

function isAuthFailure(err) {
  if (!err) return false;
  const stderr = typeof err.stderr === 'string' ? err.stderr : err.stderr ? String(err.stderr) : '';
  const message = typeof err.message === 'string' ? err.message : '';
  return AUTH_FAILURE_RE.test(stderr) || AUTH_FAILURE_RE.test(message);
}

// What git prints when pulling a branch that doesn't exist on an otherwise-
// reachable remote — the state right after a share (ticket 16) whose first
// `git push -u` failed before establishing the branch there.
const MISSING_REMOTE_REF_RE = /couldn't find remote ref/i;

function isMissingRemoteRef(err) {
  if (!err) return false;
  const stderr = typeof err.stderr === 'string' ? err.stderr : err.stderr ? String(err.stderr) : '';
  const message = typeof err.message === 'string' ? err.message : '';
  return MISSING_REMOTE_REF_RE.test(stderr) || MISSING_REMOTE_REF_RE.test(message);
}

export function tryPush(root, syncCfg) {
  syncCfg ??= parseSyncYaml(root);
  if (!syncCfg.remote || syncCfg.remote === 'none' || syncCfg.remote === 'pending') {
    return { pushed: false, reason: 'local-only' };
  }
  let unpushedCount = 0;
  try {
    const out = runGit(root, ['rev-list', '--count', '@{u}..HEAD']).trim();
    unpushedCount = parseInt(out, 10) || 0;
  } catch {
    // No upstream tracking configured yet. Before ticket 16 this only ever
    // meant "never pushed at all" (remote was permanently "none"/"pending"
    // pre-share). Now that share.ts can flip `remote` and then have its own
    // first `git push -u` fail (a failed push never sets tracking — see
    // ticket 16's share ordering note), this is also the self-healing retry
    // point: a real remote IS configured, it just has no successful push
    // yet. Retry once WITH `-u` here too, rather than reporting
    // "no-upstream" forever with no path back to a working push — that is
    // the exact mechanism that lets a degraded first share push flush on the
    // next cmdSessionInit instead of getting stuck.
    try {
      runGit(root, ['push', '-u', syncCfg.remote, syncCfg.branch]);
      return { pushed: true };
    } catch (err) {
      if (isAuthFailure(err)) return { pushed: false, reason: 'auth-needed' };
      return { pushed: false, reason: 'no-upstream' };
    }
  }
  if (unpushedCount === 0) return { pushed: false, reason: 'up-to-date' };

  try {
    runGit(root, ['push', syncCfg.remote, syncCfg.branch]);
    return { pushed: true };
  } catch (err) {
    if (isAuthFailure(err)) return { pushed: false, reason: 'auth-needed' };
  }

  // Rejected (non-fast-forward) or transient failure — retry up to
  // `sync.yaml`'s `push_retry` count: pull --rebase (never autostash), then
  // retry the push. Any attempt whose failure looks like an auth problem
  // short-circuits straight to `auth-needed` rather than burning retries.
  const maxRetries = Math.max(0, Number(syncCfg.push_retry) || 0);
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      runGit(root, ['-c', 'rebase.autoStash=false', 'pull', '--rebase', syncCfg.remote, syncCfg.branch]);
    } catch (err) {
      abortRebaseIfInProgress(root);
      if (isAuthFailure(err)) return { pushed: false, reason: 'auth-needed' };
      continue;
    }
    try {
      runGit(root, ['push', syncCfg.remote, syncCfg.branch]);
      return { pushed: true };
    } catch (err) {
      if (isAuthFailure(err)) return { pushed: false, reason: 'auth-needed' };
    }
  }
  return { pushed: false, reason: 'sync-blocked' };
}

function rebaseDirs(root) {
  return [path.join(root, '.git', 'rebase-merge'), path.join(root, '.git', 'rebase-apply')];
}

function rebaseInProgress(root) {
  return rebaseDirs(root).some((d) => fs.existsSync(d));
}

/**
 * Aborts an in-progress rebase — always lossless, since rebase only replays
 * already-committed work. `git rebase --abort` is tried first; if the
 * on-disk rebase-state directory somehow survives (e.g. a hand-crafted or
 * corrupted state git itself refuses to recognize), it is removed directly
 * as a fallback — it is git's own internal bookkeeping, never user data.
 */
function abortRebaseIfInProgress(root) {
  if (!rebaseInProgress(root)) return false;
  gitOrNull(root, ['rebase', '--abort']);
  for (const d of rebaseDirs(root)) {
    if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
  return true;
}

// ---------------------------------------------------------------------------
// session-init (issue 10 §2 — recovery precedes pull)
// ---------------------------------------------------------------------------

export async function cmdSessionInit(root) {
  const okf = await loadOkf();
  const syncCfg = parseSyncYaml(root);

  // 1. Branch assert.
  const branch = (gitOrNull(root, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? '').trim();
  if (branch !== syncCfg.branch) {
    const result = { state: 'needs-human', branch, reason: `on branch "${branch}", expected "${syncCfg.branch}" — switch back to continue syncing` };
    writeSyncStatus(root, result);
    return result;
  }

  // 2. Rebase-in-progress means a prior session crashed mid-pull; abort is
  // always lossless (rebase only replays already-committed work).
  let recovery = null;
  if (abortRebaseIfInProgress(root)) {
    recovery = 'rebase-aborted';
  }

  // 3. Dirty-tree recovery. Dirty+green ⇒ auto "recover" commit, continue.
  // Dirty+red ⇒ needs-human, STOP — never pull over a broken tree. A
  // ready-edge flip sitting in the dirty tree is its own STOP, checked
  // BEFORE the green/red gate and BEFORE `git add -A`: auto-recover must
  // never be the path that lands the single human-only edge in the system
  // (see findReadyEdgeFlips and cmdCommit step 4b) — the PM lands it
  // themselves via `approve-ready <spec-id>`.
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  if (dirty) {
    const readyFlips = await findReadyEdgeFlips(root);
    if (readyFlips.length > 0) {
      const result = {
        state: 'needs-human',
        branch,
        dirty: true,
        recovery,
        reason: `a Spec's grilled -> ready flip is uncommitted (${readyFlips.join(', ')}) — that's your call, run "pdlc approve <spec-id>" in your terminal`,
      };
      writeSyncStatus(root, result);
      return result;
    }

    const findings = okf.runCheck(root);
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length === 0) {
      runGit(root, ['add', '-A']);
      runGit(root, ['commit', '-m', 'pdlc(stream): recover uncommitted work'], { env: committerEnv() });
      recovery = 'recovered';
    } else {
      const result = { state: 'needs-human', branch, dirty: true, recovery, findings };
      writeSyncStatus(root, result);
      return result;
    }
  }

  // 4. Pull (only now — after recovery/abort). "none"/"pending" is the
  // shipped default and a permanent, valid local-only state, not an error.
  let offline = false;
  let syncBlocked = false;
  let authNeeded = false;
  const hasRemote = syncCfg.remote && syncCfg.remote !== 'none' && syncCfg.remote !== 'pending';
  if (hasRemote) {
    try {
      runGit(root, ['-c', 'rebase.autoStash=false', 'pull', '--rebase', syncCfg.remote, syncCfg.branch]);
    } catch (err) {
      if (isAuthFailure(err)) {
        authNeeded = true;
      } else if (isMissingRemoteRef(err)) {
        // The remote is reachable but the branch doesn't exist there yet —
        // exactly the state right after a share (ticket 16) whose first
        // `git push -u` failed before establishing it. There is nothing to
        // pull, but this is not "offline": fall through to the push flush
        // below, which is the self-healing retry path (tryPush's own
        // no-upstream fallback also pushes with -u).
      } else if (abortRebaseIfInProgress(root)) {
        syncBlocked = true;
      } else {
        offline = true;
      }
    }
  }

  // 5. Push-backlog flush — also crashed-between-commit-and-push recovery.
  // Honors `sync.yaml`'s cadence: flush on "every-commit" and "session-end"
  // (session-init IS the session boundary for "session-end"); "manual"
  // never auto-flushes — the backlog (`@{u}..HEAD`) just keeps accumulating
  // until an explicit `push` subcommand.
  const shouldFlush = syncCfg.push !== 'manual';
  const canPush = hasRemote && !offline && !syncBlocked && !authNeeded && shouldFlush;
  const pushResult = canPush
    ? tryPush(root, syncCfg)
    : { pushed: false, reason: !shouldFlush ? 'cadence-deferred' : hasRemote ? 'skipped' : 'local-only' };
  if (pushResult.reason === 'sync-blocked') syncBlocked = true;
  if (pushResult.reason === 'auth-needed') authNeeded = true;

  // 6. Gate.
  const findings = okf.runCheck(root);
  const check = findings.some((f) => f.severity === 'error') ? 'red' : 'green';

  let state = 'ok';
  if (authNeeded) state = 'auth-needed';
  else if (syncBlocked) state = 'sync-blocked';
  else if (offline) state = 'offline';
  else if (!hasRemote) state = 'local-only';
  else if (check === 'red') state = 'needs-human';

  const result = { state, branch, offline, dirty, recovery, check, pushed: pushResult.pushed };
  if (authNeeded) result.remedy = 'Run: gh auth login';
  writeSyncStatus(root, result);
  return result;
}

// ---------------------------------------------------------------------------
// recover — standalone entry mirroring step 3 of session-init, callable on its own
// ---------------------------------------------------------------------------

export async function cmdRecover(root) {
  const okf = await loadOkf();
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  if (!dirty) return { ok: true, state: 'ok', reason: 'nothing to recover' };

  // Ready-edge STOP, same as cmdSessionInit step 3 — checked before the
  // green/red gate and before `git add -A` so a ready flip never gets
  // scooped up by auto-recover's commit, whether the flip is a raw
  // working-tree edit or the leftover of an edit-then-refused-kb_commit
  // sequence.
  const readyFlips = await findReadyEdgeFlips(root);
  if (readyFlips.length > 0) {
    return {
      ok: false,
      state: 'needs-human',
      reason: `a Spec's grilled -> ready flip is uncommitted (${readyFlips.join(', ')}) — that's your call, run "pdlc approve <spec-id>" in your terminal`,
    };
  }

  const findings = okf.runCheck(root);
  const errors = findings.filter((f) => f.severity === 'error');
  if (errors.length > 0) {
    return { ok: false, state: 'needs-human', findings };
  }
  runGit(root, ['add', '-A']);
  runGit(root, ['commit', '-m', 'pdlc(stream): recover uncommitted work'], { env: committerEnv() });
  return { ok: true, state: 'ok', recovery: 'recovered' };
}

// ---------------------------------------------------------------------------
// approve-ready — the human-only landing path for a Spec's `grilled ->
// ready` flip. Neither cmdCommit (blocked by the 4b guard) nor cmdRecover/
// cmdSessionInit's auto-recover (blocked by findReadyEdgeFlips) can land
// this transition; this is the only path left, and it is gated on an
// interactive TTY so agent `execute_command` — which is always non-TTY —
// can never invoke it even before guardGit's second deny pattern (below)
// blocks the raw invocation at the shell level.
// ---------------------------------------------------------------------------

export async function cmdApproveReady(root, specId) {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    return {
      ok: false,
      state: 'refused',
      reason: 'approve-ready requires an interactive terminal — this is the PM\'s own action, not something agent automation can invoke',
    };
  }
  if (!specId) {
    return { ok: false, state: 'refused', reason: 'approve-ready requires a spec id: pdlc-sync.mjs approve-ready <spec-id>' };
  }

  const okf = await loadOkf();
  const lockPath = acquireLock(root);
  try {
    const flips = await findReadyEdgeFlips(root);
    const target = flips.find((p) => path.basename(p, '.md') === specId);
    if (!target) {
      return { ok: false, state: 'refused', reason: `no uncommitted grilled -> ready flip found for spec "${specId}"` };
    }

    const bundles = okf.discoverBundles(root);
    const targetAbs = path.resolve(root, target);
    const homeBundleAbs = okf.homeBundleOf(targetAbs, bundles);
    const checkScope = homeBundleAbs ? path.relative(root, homeBundleAbs) : undefined;

    runGit(root, ['add', '--', target]);
    const findings = okf.runCheck(root, checkScope);
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length > 0) {
      runGit(root, ['reset', '--', target]);
      return { ok: false, state: 'needs-you', findings };
    }

    const derivedScope = deriveScope(root, [targetAbs], bundles, okf.homeBundleOf);
    const subject = buildSubject(derivedScope, 'update', 'Spec', specId);
    const trailers = buildTrailers('update', 'Spec', target);
    const message = [subject, '', ...trailers].join('\n');
    runGit(root, ['commit', '-m', message], { env: committerEnv() });

    const syncCfg = parseSyncYaml(root);
    const pushResult = syncCfg.push === 'every-commit' ? tryPush(root, syncCfg) : { pushed: false, reason: 'cadence-deferred' };

    return { ok: true, state: 'ok', subject, message, pushed: pushResult.pushed, pushReason: pushResult.reason };
  } finally {
    releaseLock(lockPath);
  }
}

// ---------------------------------------------------------------------------
// tracker — self-committing get/set for sync.yaml's `tracker: owner/repo`.
//
// pm-handoff needs to read and record the tracker repo, but `.pdlc/` sits
// outside a PM mount's `readOnlyPaths` boundary, so an agent fs-write to
// sync.yaml is blocked, and cmdCommit's step 1 hard-refuses any dirty path
// outside the mount anyway. This subcommand is the only viable path: it
// writes and commits `.pdlc/sync.yaml` itself, entirely outside cmdCommit's
// mount-scoped flow.
// ---------------------------------------------------------------------------

const TRACKER_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function cmdTracker(root, { set } = {}) {
  if (set === undefined) {
    const syncCfg = parseSyncYaml(root);
    return { ok: true, tracker: syncCfg.tracker };
  }

  if (!TRACKER_REPO_RE.test(set)) {
    return { ok: false, state: 'refused', reason: `tracker must look like "owner/repo", got "${set}"` };
  }

  const lockPath = acquireLock(root);
  try {
    const syncYamlPath = path.join(root, '.pdlc', 'sync.yaml');
    const text = fs.readFileSync(syncYamlPath, 'utf8');
    const nextText = /^tracker: .*$/m.test(text)
      ? text.replace(/^tracker: .*$/m, `tracker: ${set}`)
      : `${text.endsWith('\n') ? text : `${text}\n`}tracker: ${set}\n`;
    fs.writeFileSync(syncYamlPath, nextText);

    runGit(root, ['add', '--', '.pdlc/sync.yaml']);
    const subject = buildSubject('stream', 'update', 'tooling', 'sync');
    runGit(root, ['commit', '-m', subject], { env: committerEnv() });

    const syncCfg = parseSyncYaml(root);
    const pushResult = syncCfg.push === 'every-commit' ? tryPush(root, syncCfg) : { pushed: false, reason: 'cadence-deferred' };

    return { ok: true, state: 'ok', tracker: set, subject, pushed: pushResult.pushed, pushReason: pushResult.reason };
  } finally {
    releaseLock(lockPath);
  }
}

// ---------------------------------------------------------------------------
// remote — self-committing get/set for sync.yaml's `remote` (+ optional
// `push` cadence) keys. Same rationale as cmdTracker just above: `.pdlc/`
// sits outside a PM mount's readOnlyPaths boundary, and cmdCommit's step 1
// hard-refuses any dirty path outside the mount, so flipping `remote` needs
// its own self-committing subcommand rather than a plain fs write from
// share.ts. This is also the human-consent chokepoint for sharing: it is the
// ONLY path that can turn `remote` away from "none"/"pending", and
// DENIED_PDLC_SYNC_RE below blocks the agent from invoking it directly by
// shell, so the only route in is kb_share's own internal runSync call
// (kb-shared.ts), which the ticket 16 consent flow gates.
// ---------------------------------------------------------------------------

const REMOTE_NAME_RE = /^[\w.-]+$/;
const REMOTE_CADENCE_VALUES = new Set(['every-commit', 'session-end', 'manual']);

function replaceOrAppendYamlLine(text, key, value) {
  const lineRe = new RegExp(`^${key}: .*$`, 'm');
  return lineRe.test(text)
    ? text.replace(lineRe, `${key}: ${value}`)
    : `${text.endsWith('\n') ? text : `${text}\n`}${key}: ${value}\n`;
}

export function cmdRemote(root, { set, cadence } = {}) {
  if (set === undefined) {
    const syncCfg = parseSyncYaml(root);
    return { ok: true, remote: syncCfg.remote, branch: syncCfg.branch };
  }

  // Findings 1+4: the mutation point itself, not just the shell chokepoint
  // that guards raw CLI invocations of this subcommand, must require an
  // explicit handshake — only runShare's own `deps.exec` calls (src/share.ts)
  // set PDLC_SHARE_FLOW=1 in the child env. This is what actually stops an
  // agent that prefixes the env var onto its own shell command: doing so
  // still writes "pdlc-sync.mjs remote" into the command string guardGit
  // inspects, so guardGit's (now quote-normalized) deny regex catches it
  // before this check would ever run.
  if (process.env.PDLC_SHARE_FLOW !== '1') {
    return { ok: false, state: 'refused', reason: 'remote is flipped only by the share flow — use kb_share' };
  }

  if (!REMOTE_NAME_RE.test(set)) {
    return { ok: false, state: 'refused', reason: `remote must be a plain name like "origin", got "${set}"` };
  }
  if (cadence !== undefined && !REMOTE_CADENCE_VALUES.has(cadence)) {
    return {
      ok: false,
      state: 'refused',
      reason: `cadence must be one of ${[...REMOTE_CADENCE_VALUES].join(', ')}, got "${cadence}"`,
    };
  }

  const lockPath = acquireLock(root);
  try {
    const syncYamlPath = path.join(root, '.pdlc', 'sync.yaml');
    let text = fs.readFileSync(syncYamlPath, 'utf8');
    text = replaceOrAppendYamlLine(text, 'remote', set);
    if (cadence !== undefined) {
      // Anchored per-line (`^push: .*$/m`) so this never touches the
      // separate `push_retry:` key, which shares the "push" prefix.
      text = replaceOrAppendYamlLine(text, 'push', cadence);
    }
    fs.writeFileSync(syncYamlPath, text);

    runGit(root, ['add', '--', '.pdlc/sync.yaml']);
    const subject = buildSubject('stream', 'update', 'tooling', 'sync');
    runGit(root, ['commit', '-m', subject], { env: committerEnv() });

    const syncCfg = parseSyncYaml(root);
    // Tolerated: right after `gh repo create`, origin has no upstream yet
    // (the first `git push -u` hasn't run), so tryPush legitimately reports
    // "no-upstream" here — that is not a failure of this subcommand.
    const pushResult = tryPush(root, syncCfg);

    return { ok: true, state: 'ok', remote: set, subject, pushed: pushResult.pushed, pushReason: pushResult.reason };
  } finally {
    releaseLock(lockPath);
  }
}

// ---------------------------------------------------------------------------
// share-public — the human-only landing path for flipping an already-shared
// repo's visibility to public (spec invariant 5: "the share/consent moment
// ... agents recommend, never flip"). runShare (src/share.ts) refuses
// `visibility: 'public'` outright and hands the PM this exact command —
// mirrors cmdApproveReady's TTY gate immediately above, plus a typed
// owner/repo confirmation read live from stdin (never a chat-typed string
// an agent could relay or invent on the PM's behalf).
// ---------------------------------------------------------------------------

export async function cmdSharePublic(root) {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    return {
      ok: false,
      state: 'refused',
      reason: 'share-public requires an interactive terminal — this is the PM\'s own action, not something agent automation can invoke',
    };
  }

  const syncCfg = parseSyncYaml(root);
  if (!syncCfg.remote || syncCfg.remote === 'none' || syncCfg.remote === 'pending') {
    return { ok: false, state: 'refused', reason: 'this value stream is not shared yet — share it privately first' };
  }

  let ownerRepo;
  try {
    ownerRepo = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    return { ok: false, state: 'refused', reason: `couldn't find the shared repo to make public: ${err instanceof Error ? err.message : String(err)}` };
  }

  process.stdout.write(`Making "${ownerRepo}" public means anyone can see it — nothing outside your team today.\n`);
  process.stdout.write(`If you're sure, type the exact name "${ownerRepo}" and press enter (anything else cancels):\n`);
  const typed = fs.readFileSync(0, 'utf8').trim();
  if (typed !== ownerRepo) {
    return { ok: false, state: 'refused', reason: 'confirmation did not match — nothing was made public' };
  }

  try {
    execFileSync('gh', ['repo', 'edit', ownerRepo, '--visibility', 'public', '--accept-visibility-change-consequences'], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    return { ok: false, state: 'refused', reason: `couldn't make it public: ${err instanceof Error ? err.message : String(err)}` };
  }

  return { ok: true, state: 'ok', repo: ownerRepo, visibility: 'public' };
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

/**
 * Local commits ahead of the upstream branch (`git rev-list --count
 * @{u}..HEAD`), or `null` when there is no upstream to compare against (no
 * remote configured yet, or the branch has never been pushed) — mirrors
 * `tryPush`'s own "no-upstream" handling. Kept as a small helper so
 * `cmdStatus` stays readable; not exported (git logic must stay confined to
 * this script per issue 10 invariant 3, not reimplemented by callers).
 */
function countUnpushed(root) {
  const out = gitOrNull(root, ['rev-list', '--count', '@{u}..HEAD']);
  if (out === null) return null;
  const parsed = parseInt(out.trim(), 10);
  return Number.isNaN(parsed) ? null : parsed;
}

export async function cmdStatus(root, { scope } = {}) {
  const okf = await loadOkf();
  const cached = readSyncStatus(root);
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  const findings = okf.runCheck(root, scope);
  const check = findings.some((f) => f.severity === 'error') ? 'red' : 'green';
  const unpushed = countUnpushed(root);
  return { ok: true, dirty, check, findings, cached, unpushed };
}

// ---------------------------------------------------------------------------
// stop-guard — Stop hook. Reads HookStdinStop JSON from stdin.
// ---------------------------------------------------------------------------

function markerPath(root, runId) {
  return path.join(root, '.pdlc', 'local', `stop-guard-${runId}`);
}

export function stopGuard(root, stdinPayload) {
  const runId = stdinPayload?.run_id ?? 'unknown';
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  if (!dirty) return {};

  const marker = markerPath(root, runId);
  if (fs.existsSync(marker)) {
    // Second Stop for this run — allow so the agent is never trapped, but
    // leave a warning trail (stderr only; stdout stays a clean allow).
    fs.rmSync(marker, { force: true });
    return { decision: 'allow', warning: 'unsaved KB changes remain — the session will end with local, uncommitted work' };
  }

  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, String(Date.now()));
  return { decision: 'block', reason: 'Unsaved KB changes — finish the transition and call kb_commit' };
}

// ---------------------------------------------------------------------------
// guard-git — PreToolUse hook denying raw mutating git. Reads
// HookStdinToolEvent JSON from stdin (tool_input.command for execute_command).
// ---------------------------------------------------------------------------

// Matches the subcommand token immediately after "git", skipping any number
// of git GLOBAL options first — `git -C . commit`, `git -c a=b push`, and
// `git --no-pager commit` are all just as mutating as `git commit`, and a
// bare-token match (no option-skipping) let every one of them through.
// Global-option shapes covered: `-c <k=v>` / `-C <path>` (space-separated
// arg), `--git-dir`/`--work-tree`/`--namespace`/`--exec-path`/`--config-env`
// with either `=<val>` or a separate `<val>` token, and any other bare
// `-x`/`--long-flag` (optionally `--long-flag=value`) that takes no
// separate argument.
const GIT_GLOBAL_OPTION_SRC =
  '(?:-[cC]\\s+\\S+' +
  '|--(?:git-dir|work-tree|namespace|exec-path|config-env)(?:=\\S+|\\s+\\S+)' +
  '|--?[\\w-]+(?:=\\S+)?)';
const DENIED_GIT_RE = new RegExp(
  '\\bgit(?:\\s+' +
    GIT_GLOBAL_OPTION_SRC +
    ')*\\s+(commit\\b|push\\b|pull\\b|rebase\\b|merge\\b|reset\\b|stash\\b|restore\\b|clean\\b|cherry-pick\\b|filter-branch\\b|update-ref\\b|checkout\\s+--)',
);

// pdlc-sync.mjs's own `recover`/`session-init`/`approve-ready` subcommands
// are human-only landing paths for the ready-edge flip (findReadyEdgeFlips
// refuses them for the agent-recover case; approve-ready is TTY-gated) —
// but an agent could still try to shell out to them directly, bypassing the
// in-process refusal entirely by invoking a fresh process. This denies the
// raw CLI invocation at the shell level too, same chokepoint as
// DENIED_GIT_RE. The subcommand always immediately follows the script path
// in this script's own CLI grammar (see parseArgs/main — no flags precede
// it), so a tight match keeps this from false-positive-matching an
// unrelated `--body "...recover..."` string passed to a legitimate
// `commit` invocation.
//
// `remote` joins this deny-list for a different reason (ticket 16): it is
// the sole path that can flip sync.yaml's `remote` out of "none"/"pending",
// which is the share/consent human-only edge (spec invariant 5). Denying the
// raw CLI form here forces every flip through kb_share's own in-process
// `runSync` call (kb-shared.ts, unaffected by this hook — it only inspects
// `execute_command`), which is where the consent flow the SKILL.md drives
// actually lives.
//
// `share-public` joins the list for the same reason as `approve-ready`: it
// is already TTY-gated (so a non-TTY agent shell can never complete it), but
// denying the raw invocation here means the agent cannot even kick off the
// prompt on the PM's behalf — the PM must type the command themselves.
const DENIED_PDLC_SYNC_RE = /pdlc-sync\.mjs\s+(recover|session-init|approve-ready|remote|share-public)\b/;

// Findings 1+4: `"` / `'` / `\` are the only characters a shell strips
// before the OS ever sees the argv this hook is meant to police — a shell
// transparently unquotes `git "push"` or `pdlc-sync.mjs "remote"` into the
// exact same argv as the unquoted form, but the regexes above test the raw,
// still-quoted command STRING and so never match. Stripping those three
// characters before testing can only ever WIDEN a match (it can never turn
// a legitimately-allowed command into a denied one, since none of the
// allowed command shapes rely on a literal `"`/`'`/`\` to stay safe) —
// so this normalization is applied ahead of every deny-regex test below,
// closing the quoting bypass for both DENIED_GIT_RE and DENIED_PDLC_SYNC_RE.
function normalizeForGuard(command) {
  return command.replace(/["'\\]/g, '');
}

// Findings 0+5: guardGit is exactly the mechanism this ticket's own fix
// already used to protect the share/consent invariant (denying the raw
// `pdlc-sync.mjs remote`/`share-public` CLI forms above) — the visibility
// flip is this same ticket's consent moment, and `gh` was left completely
// unguarded, letting an agent flip a repo public (or create one public)
// directly, bypassing both `runShare`'s refusal and `cmdSharePublic`'s
// TTY/typed-confirmation gate. This extends the same chokepoint to `gh`:
//   - `gh repo edit|delete|archive|create` are always denied. `create`
//     must flow through runShare's private-by-default path, not a raw
//     agent-issued `gh repo create`.
//   - any `gh` command carrying `--visibility` is denied, whatever
//     subcommand it's attached to.
//   - `gh api` calls targeting a `repos/` path are denied when they either
//     carry a `visibility=`/`private=` field, or use a mutating
//     `-X`/`--method` OTHER than the one legitimate exception:
//     `-X PUT` against a `.../collaborators/...` path, exactly what
//     harness/skills/pdlc-share/SKILL.md's teammate-invite step instructs.
//     Read-only calls (`gh repo view`, `gh auth status`, a plain `gh api`
//     GET) stay open.
// Blocked commands are pointed at the human-only `share-public` path — the
// only mechanism that can legitimately flip visibility.
//
// Acknowledged residual (do NOT read this regex as a complete
// confinement): raw `curl`/`wget`/any other HTTP client hitting
// `api.github.com` directly, carrying whatever ambient `gh`/`GITHUB_TOKEN`
// credential is present in the environment, is not something a shell-command
// regex can block — an agent with unrestricted shell access and a live
// token can always reach the API by some other tool. The actual boundary
// here is the token not being ambiently exposed to begin with; this guard
// only closes the specific, convenient, `gh`-CLI-shaped path.
const DENIED_GH_LIFECYCLE_RE = /\bgh\s+repo\s+(edit|delete|archive|create)\b/;
const DENIED_GH_VISIBILITY_FLAG_RE = /\bgh\b[^\n]*--visibility\b/;
const GH_API_REPOS_RE = /\bgh\s+api\b.*\brepos\//;
const GH_API_VISIBILITY_FIELD_RE = /\b(?:visibility|private)=/;
const GH_API_METHOD_RE = /(?:-X|--method)\s+(\S+)/;
const GH_API_COLLABORATORS_PUT_RE = /\bcollaborators\/[^\s]+/;

function isDeniedGhApi(command) {
  if (!GH_API_REPOS_RE.test(command)) return false;
  if (GH_API_VISIBILITY_FIELD_RE.test(command)) return true;
  const methodMatch = command.match(GH_API_METHOD_RE);
  if (!methodMatch) return false; // gh api defaults to a read-only GET
  const method = methodMatch[1].toUpperCase();
  if (method === 'PUT' && GH_API_COLLABORATORS_PUT_RE.test(command)) return false; // the one legitimate exception
  return true;
}

function isDeniedGh(command) {
  return DENIED_GH_LIFECYCLE_RE.test(command) || DENIED_GH_VISIBILITY_FLAG_RE.test(command) || isDeniedGhApi(command);
}

export function guardGit(stdinPayload) {
  const rawCommand = typeof stdinPayload?.tool_input?.command === 'string' ? stdinPayload.tool_input.command : '';
  const command = normalizeForGuard(rawCommand);
  if (DENIED_GIT_RE.test(command)) {
    return { decision: 'block', reason: 'Raw mutating git is disabled here — use kb_commit to save your work' };
  }
  if (DENIED_PDLC_SYNC_RE.test(command)) {
    return { decision: 'block', reason: 'pdlc-sync.mjs recover/session-init/approve-ready are human-only — use kb_commit to save your work' };
  }
  if (isDeniedGh(command)) {
    return { decision: 'block', reason: 'gh repo visibility/lifecycle changes are human-only — the PM runs the share-public path themselves' };
  }
  return {};
}

// ---------------------------------------------------------------------------
// stdin reading (for stop-guard / guard-git)
// ---------------------------------------------------------------------------

function readStdinSync() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    return raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--scope') opts.scope = argv[++i];
    else if (a === '--intent') opts.intent = argv[++i];
    else if (a === '--body') opts.body = argv[++i];
    else if (a === '--set') opts.set = argv[++i];
    else if (a === '--cadence') opts.cadence = argv[++i];
    else opts._.push(a);
  }
  return opts;
}

async function main() {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const opts = parseArgs(argv.slice(1));
  const root = process.cwd();

  try {
    switch (sub) {
      case 'session-init': {
        const result = await cmdSessionInit(root);
        console.log(JSON.stringify(result));
        return;
      }
      case 'commit': {
        const result = await cmdCommit(root, { scope: opts.scope, intent: opts.intent, body: opts.body });
        console.log(JSON.stringify(result));
        return;
      }
      case 'recover': {
        const result = await cmdRecover(root);
        console.log(JSON.stringify(result));
        return;
      }
      case 'approve-ready': {
        const result = await cmdApproveReady(root, opts._[0]);
        const json = JSON.stringify(result);
        // The `pdlc approve` wrapper (mastracode/pdlc/src/approve.ts) inherits
        // stdin/stdout 0-2 straight from the real terminal — unchanged, so
        // this subcommand's own TTY gate (above) stays authoritative — and
        // opens an extra fd 3 pipe to carry the JSON result back out-of-band,
        // so the PM's actual stdout never sees raw JSON. Fall back to stdout
        // when fd 3 isn't open (direct/test invocation, unchanged behavior).
        try {
          fs.writeSync(3, `${json}\n`);
        } catch {
          console.log(json);
        }
        return;
      }
      case 'push': {
        const result = tryPush(root);
        console.log(JSON.stringify(result));
        return;
      }
      case 'status': {
        const result = await cmdStatus(root, { scope: opts.scope });
        console.log(JSON.stringify(result));
        return;
      }
      case 'tracker': {
        const result = cmdTracker(root, { set: opts.set });
        console.log(JSON.stringify(result));
        return;
      }
      case 'remote': {
        const result = cmdRemote(root, { set: opts.set, cadence: opts.cadence });
        console.log(JSON.stringify(result));
        return;
      }
      case 'share-public': {
        const result = await cmdSharePublic(root);
        console.log(JSON.stringify(result));
        return;
      }
      case 'stop-guard': {
        const stdin = readStdinSync();
        const result = stopGuard(root, stdin);
        console.log(JSON.stringify(result));
        if (result.decision === 'block') process.exitCode = 2;
        return;
      }
      case 'guard-git': {
        const stdin = readStdinSync();
        const result = guardGit(stdin);
        console.log(JSON.stringify(result));
        if (result.decision === 'block') process.exitCode = 2;
        return;
      }
      default: {
        console.log(JSON.stringify({ ok: false, error: `unknown subcommand "${sub}"` }));
        return;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Guards must fail CLOSED: if guard-git/stop-guard blow up internally
    // (a bug, an unreadable stdin payload, whatever), a fail-open `{ok:
    // false}` with exit 0 would let the very shell command the guard was
    // meant to block sail straight through. Every other subcommand keeps
    // failing open (exit 0, `{ok:false}`) — those are read by kb_status/
    // kb_commit, which handle `ok:false` themselves and have no exit-code
    // contract to honor.
    if (sub === 'stop-guard' || sub === 'guard-git') {
      console.log(JSON.stringify({ decision: 'block', reason: `pdlc-sync.mjs ${sub} failed internally: ${message}` }));
      process.exitCode = 2;
      return;
    }
    console.log(JSON.stringify({ ok: false, error: message }));
  }
}

// Compares realpath'd forms rather than raw strings: `import.meta.url` is
// always canonicalized by Node, but `process.argv[1]` is only canonicalized
// when Node itself resolves a relative entry path — a caller that spawns
// this file via an absolute path through a symlinked prefix (kb_status/
// kb_commit resolve `repoRoot` at runtime; on macOS `/tmp`, `/var`, and
// occasionally a user's home directory are symlinks) would otherwise never
// match and main() would silently never run.
function isInvokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  main();
}
