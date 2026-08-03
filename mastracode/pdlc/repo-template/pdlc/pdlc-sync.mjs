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
//   node .pdlc/pdlc-sync.mjs push [--json]
//   node .pdlc/pdlc-sync.mjs status [--json] [--scope <mount-rel>]
//   node .pdlc/pdlc-sync.mjs tracker [--json] [--set owner/repo]
//   node .pdlc/pdlc-sync.mjs stop-guard         (reads HookStdinStop JSON from stdin)
//   node .pdlc/pdlc-sync.mjs guard-git          (reads HookStdinToolEvent JSON from stdin)
//
// Every subcommand always exits 0 and reports success/failure via a typed
// JSON object on stdout (never a thrown process exit) — callers (the
// kb_status/kb_commit tools) parse stdout as JSON unconditionally. The two
// hook subcommands (stop-guard, guard-git) additionally follow the SDK's
// HookStdout protocol: `{"decision":"block","reason":"..."}` on stdout.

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
    // flip still lands — not through this path, but through
    // cmdSessionInit's dirty+green auto-recover commit, which never calls
    // cmdCommit. This is deliberately agent-path-only, not an okf-check
    // rule: a ready Spec is conformant world-state; the question is only
    // who is allowed to author the transition.
    const readyEdgeFlip = docs.find((d) => d.type === 'Spec' && d.after?.status === 'ready' && d.before?.status !== 'ready');
    if (readyEdgeFlip) {
      return {
        ok: false,
        state: 'refused',
        reason: `marking a Spec "ready" is the PM's call — they flip it themselves outside kb_commit (${readyEdgeFlip.relPath})`,
      };
    }

    const info = deriveCommitInfo({ root, scope, docs, intent });
    if (info.refuse) {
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
    // No upstream configured yet — nothing to compare against, treat as 0.
    return { pushed: false, reason: 'no-upstream' };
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
  // Dirty+red ⇒ needs-human, STOP — never pull over a broken tree.
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  if (dirty) {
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
// status
// ---------------------------------------------------------------------------

export async function cmdStatus(root, { scope } = {}) {
  const okf = await loadOkf();
  const cached = readSyncStatus(root);
  const dirty = (gitOrNull(root, ['status', '--porcelain']) ?? '').trim() !== '';
  const findings = okf.runCheck(root, scope);
  const check = findings.some((f) => f.severity === 'error') ? 'red' : 'green';
  return { ok: true, dirty, check, findings, cached };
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

export function guardGit(stdinPayload) {
  const command = typeof stdinPayload?.tool_input?.command === 'string' ? stdinPayload.tool_input.command : '';
  if (DENIED_GIT_RE.test(command)) {
    return { decision: 'block', reason: 'Raw mutating git is disabled here — use kb_commit to save your work' };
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
      case 'stop-guard': {
        const stdin = readStdinSync();
        const result = stopGuard(root, stdin);
        console.log(JSON.stringify(result));
        return;
      }
      case 'guard-git': {
        const stdin = readStdinSync();
        const result = guardGit(stdin);
        console.log(JSON.stringify(result));
        return;
      }
      default: {
        console.log(JSON.stringify({ ok: false, error: `unknown subcommand "${sub}"` }));
        return;
      }
    }
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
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
