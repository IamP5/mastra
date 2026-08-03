/**
 * `pdlc join <url> [--dir <path>]` — clone an already-shared value stream and
 * boot straight into it (ticket 16). Mirrors `pdlc init`'s split (pure,
 * unit-testable helpers + a thin orchestration function) and its main.ts
 * dispatch risk: `src/main.ts` must dispatch "join" BEFORE mount resolution
 * and `stripMountFlag`/`hasHeadlessFlag`, or the SDK's strict:false parser
 * swallows the bare "join" positional as a headless prompt — the exact
 * ticket-10 bug `selectInitMode`'s own comment documents.
 *
 * Join is deliberately clone-only: it commits nothing (tests assert HEAD is
 * unchanged) and never re-runs any bootstrap step — the cloned repo already
 * has the same hooks, checker, and sync mechanics a bootstrap would produce,
 * because it is a byte-identical copy of whatever the sharer pushed. The
 * `git clone` itself runs before any agent exists, so `guardGit` never
 * applies to it (it only inspects the agent's own `execute_command` calls).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';
import { askUntilValid, defaultTargetDir, readGlobalGitIdentity, validateAnswerLine, type AskFn } from './init.js';
import { findRepoRoot } from './mount.js';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));

/** Raised for any PM-facing input/refusal discovered while joining. Never surfaces git/YAML vocabulary. */
export class JoinInputError extends Error {}

// ---------------------------------------------------------------------------
// pure helpers
// ---------------------------------------------------------------------------

export interface JoinFlags {
  url?: string;
  dir?: string;
}

/** Parses `pdlc join <url> [--dir <path>]` — the first non-flag token is the join link. */
export function parseJoinArgs(argv: string[]): JoinFlags {
  const flags: JoinFlags = {};
  let i = 0;
  let sawPositional = false;
  while (i < argv.length) {
    const tok = argv[i];
    if (tok === '--dir') {
      flags.dir = argv[++i];
    } else if (!sawPositional && tok !== undefined && !tok.startsWith('-')) {
      flags.url = tok;
      sawPositional = true;
    }
    i++;
  }
  return flags;
}

// `file://` is accepted alongside the real remote shapes so this is
// testable fully offline against a local bare remote (see test/join.test.ts)
// without weakening the check for what a PM actually pastes in practice.
const JOIN_URL_RE = /^(https?:\/\/|git@|ssh:\/\/|file:\/\/)\S+$/;

/** Rejects an empty or structurally-unlikely join link, in PM language. */
export function validateJoinUrl(url: string | undefined): string {
  const trimmed = (url ?? '').trim();
  if (trimmed === '') {
    throw new JoinInputError('Give me the link the PM shared with you to join.');
  }
  if (/\s/.test(trimmed) || !JOIN_URL_RE.test(trimmed)) {
    throw new JoinInputError(`"${trimmed}" doesn't look like a join link.`);
  }
  return trimmed;
}

/** Derives a filesystem-friendly name from a join URL — the last path segment, minus a trailing ".git". */
export function repoNameFromUrl(url: string): string {
  const stripped = url.replace(/\/+$/, '').replace(/\.git$/, '');
  const idx = Math.max(stripped.lastIndexOf('/'), stripped.lastIndexOf(':'));
  const name = idx === -1 ? stripped : stripped.slice(idx + 1);
  return name || 'value-stream';
}

function readManifestSchemaVersion(repoRoot: string): number {
  const raw = fs.readFileSync(path.join(repoRoot, '.pdlc', 'manifest.yaml'), 'utf8');
  const parsed = parseYamlSubset(raw) as { schema_version?: string | number };
  return Number(parsed.schema_version);
}

function bundledSchemaVersion(): number {
  const raw = fs.readFileSync(path.join(repoTemplateDir, 'pdlc', 'schema', 'types.yaml'), 'utf8');
  const parsed = parseYamlSubset(raw) as { schema_version?: string | number };
  return Number(parsed.schema_version);
}

/**
 * Verifies the clone is actually a value-stream bundle root (reuses
 * `findRepoRoot`'s own `.pdlc/` + root `okf_version` predicate) and that its
 * committed schema is one this app understands — never newer. A newer schema
 * refuses outright (spec invariant 4, "read-only on unknown-newer schema" —
 * here realized as "don't even mount it"): an app must never write into, or
 * silently misinterpret, a schema it doesn't know.
 */
export function verifyJoinedRepo(repoRoot: string): void {
  if (findRepoRoot(repoRoot) !== repoRoot) {
    throw new JoinInputError("That link didn't lead to a value stream I can join.");
  }
  let manifestSchema: number;
  try {
    manifestSchema = readManifestSchemaVersion(repoRoot);
  } catch {
    throw new JoinInputError("That link didn't lead to a value stream I can join.");
  }
  if (!Number.isFinite(manifestSchema)) {
    throw new JoinInputError("That link didn't lead to a value stream I can join.");
  }
  if (manifestSchema > bundledSchemaVersion()) {
    throw new JoinInputError('This value stream uses a newer version than this pdlc-studio understands — update pdlc-studio and try again.');
  }
}

// ---------------------------------------------------------------------------
// orchestration
// ---------------------------------------------------------------------------

export interface RunJoinDeps {
  /** Injected only for the identity-fallback prompt (readline in production, a canned responder in tests) — never invoked when global git identity is already set. */
  ask?: AskFn;
  cwd?: string;
  homedir?: string;
  env?: NodeJS.ProcessEnv;
  print?: (msg: string) => void;
}

function cloneRepo(url: string, targetDir: string, env: NodeJS.ProcessEnv): void {
  try {
    execFileSync('git', ['clone', url, targetDir], { stdio: 'pipe', env });
  } catch (err) {
    const e = err as { stderr?: Buffer };
    const detail = e.stderr?.toString().trim();
    throw new JoinInputError(`Couldn't join that value stream${detail ? `: ${detail}` : '.'}`);
  }
}

/** Exercises the COMMITTED checker (never in-process runCheck) — the exact copy a joiner actually runs, same as scaffold.ts's own runGate. */
function runCheckerGate(repoRoot: string, env: NodeJS.ProcessEnv): void {
  try {
    execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: repoRoot, stdio: 'pipe', env });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    const output = [e.stdout?.toString(), e.stderr?.toString()].filter(Boolean).join('\n').trim();
    throw new JoinInputError(`This value stream isn't passing its checks yet — ask whoever shared it with you to fix that first.${output ? `\n${output}` : ''}`);
  }
}

/** The same three repo-local configs scaffold.ts sets at bootstrap (scaffold.ts:266-268) — a clone doesn't inherit them. */
function setRepoLocalSyncConfig(repoRoot: string, env: NodeJS.ProcessEnv): void {
  execFileSync('git', ['config', 'pull.rebase', 'true'], { cwd: repoRoot, stdio: 'pipe', env });
  execFileSync('git', ['config', 'rebase.autoStash', 'false'], { cwd: repoRoot, stdio: 'pipe', env });
  execFileSync('git', ['config', 'push.default', 'current'], { cwd: repoRoot, stdio: 'pipe', env });
}

/**
 * Same fallback scaffold.ts/kb_add_product apply: only asks when NEITHER
 * global git identity is set — a clone never inherits repo-local identity,
 * so without this a joiner on a machine with no global git config would
 * crash on their first auto-recover commit.
 */
async function ensureJoinerIdentity(repoRoot: string, env: NodeJS.ProcessEnv, ask: AskFn | undefined, print: (msg: string) => void): Promise<void> {
  if (readGlobalGitIdentity(env)) return;
  if (!ask) {
    throw new JoinInputError('No signing identity is set on this machine — run pdlc join from an interactive terminal so I can ask for a name and email.');
  }
  const name = await askUntilValid(ask, 'How should your saved work be signed — what name? ', (v) => validateAnswerLine(v, 'your name'), print);
  const email = await askUntilValid(ask, 'And an email to go with it? ', (v) => validateAnswerLine(v, 'your email'), print);
  execFileSync('git', ['config', 'user.name', name], { cwd: repoRoot, stdio: 'pipe', env });
  execFileSync('git', ['config', 'user.email', email], { cwd: repoRoot, stdio: 'pipe', env });
}

/**
 * Clones, verifies, and prepares a shared value stream for `main.ts` to boot
 * the TUI at — never through `selectMount` (its precedence would auto-mount
 * a sole product bundle instead of root, the exact mount-trap risk `pdlc
 * init` already documents).
 */
export async function runJoinCommand(argvAfterJoin: string[], deps: RunJoinDeps = {}): Promise<{ repoRoot: string }> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((msg: string) => process.stderr.write(`${msg}\n`));

  const flags = parseJoinArgs(argvAfterJoin);
  const url = validateJoinUrl(flags.url);
  const repoName = repoNameFromUrl(url);
  const targetDir = flags.dir?.trim() ? path.resolve(cwd, flags.dir.trim()) : defaultTargetDir(repoName, deps.homedir);

  if (fs.existsSync(targetDir)) {
    const stat = fs.statSync(targetDir);
    if (!stat.isDirectory() || fs.readdirSync(targetDir).length > 0) {
      throw new JoinInputError(`"${targetDir}" already has something in it — try a different location with --dir <path>.`);
    }
  }

  cloneRepo(url, targetDir, env);

  verifyJoinedRepo(targetDir);
  runCheckerGate(targetDir, env);
  setRepoLocalSyncConfig(targetDir, env);
  await ensureJoinerIdentity(targetDir, env, deps.ask, print);

  return { repoRoot: targetDir };
}
