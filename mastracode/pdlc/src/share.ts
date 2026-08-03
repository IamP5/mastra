/**
 * `kb_share`'s pure logic (ticket 16 §"share mechanics are a tool, not
 * shell"). `guardGit` (repo-template/pdlc/pdlc-sync.mjs:970) denies the agent
 * raw `git push`/`git remote`-adjacent commands, and now also the raw
 * `pdlc-sync.mjs remote` CLI form, so every mechanical step of sharing has to
 * happen from in-process Node code, never a shell instruction the SKILL.md
 * could hand the agent. This module is that code; `src/tools/kb-share-tool.ts`
 * is the thin `createTool` wrapper around it.
 *
 * Every subprocess call goes through an injected `exec` (mirrors `RunInitDeps`
 * in src/init.ts:195) so tests can run fully offline against a fake `gh` PATH
 * shim and `file://` bare remotes — never real `gh`/GitHub.
 *
 * Auth is `gh`, full stop: no token store, no in-app OAuth (issue 10 rejected
 * the GitHub App for v1). The sync layer never sees or stores a credential —
 * that is `gh`'s job, ambient in the environment this process runs in.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

export type ShareVisibility = 'private' | 'public';
export type ShareCadence = 'every-commit' | 'session-end' | 'manual';

export interface ShareParams {
  repoRoot: string;
  /** Resolved session mount — must equal repoRoot; sharing is stream-scope, not product-scope. */
  mount: string;
  /** Repo name override; defaults to `basename(repoRoot)`. */
  repo?: string;
  /** Defaults to "private". */
  visibility?: ShareVisibility;
  /**
   * Required, and must exactly equal the created `owner/repo`, when
   * `visibility` is "public" — the PM's own typed confirmation (SKILL.md
   * consent moment, issue 10 §consent), passed through verbatim by the agent.
   */
  confirmedRepoName?: string;
  /** Push cadence to set once shared; sync.yaml's shipped default ("every-commit") is left alone when omitted. */
  cadence?: ShareCadence;
}

export interface ShareResult {
  [key: string]: unknown;
  state: 'ok' | 'needs-you';
  message: string;
  repoName?: string;
  repoUrl?: string;
}

/** Sync exec — args in, stdout out, throws on nonzero exit (execFileSync's own contract). */
export type ShareExec = (cmd: string, args: string[], cwd: string) => string;

export interface ShareDeps {
  exec: ShareExec;
}

export function defaultShareExec(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).toString();
}

function syncScriptPath(repoRoot: string): string {
  return path.join(repoRoot, '.pdlc', 'pdlc-sync.mjs');
}

function execMessage(err: unknown): string {
  const e = err as { stderr?: unknown; message?: unknown };
  const stderr = typeof e?.stderr === 'string' ? e.stderr.trim() : e?.stderr ? String(e.stderr).trim() : '';
  if (stderr) return stderr;
  return err instanceof Error ? err.message : String(err);
}

function readRemoteState(repoRoot: string, exec: ShareExec): { remote: string; branch: string } {
  const out = exec(process.execPath, [syncScriptPath(repoRoot), 'remote'], repoRoot);
  return JSON.parse(out) as { remote: string; branch: string };
}

/**
 * Runs the full share sequence (ticket 16 "Share ordering — self-healing").
 * Order matters: the remote is created, THEN sync.yaml's `remote` is flipped
 * (a self-committing, self-healing write), THEN the first push happens with
 * `-u` — reversed, a created-but-unrecorded remote has no retry path, and a
 * push without `-u` leaves `tryPush`/`countUnpushed` reporting "no-upstream"
 * forever (they rely on `@{u}`). A step-5 push failure is deliberately not a
 * failure of this function: config is already flipped, so the backlog
 * flushes on the next `cmdSessionInit` — this reports "saved locally, needs
 * you" rather than blocking.
 */
export async function runShare(params: ShareParams, deps: ShareDeps = { exec: defaultShareExec }): Promise<ShareResult> {
  const { repoRoot, mount } = params;

  if (mount !== repoRoot) {
    return {
      state: 'needs-you',
      message: 'Sharing needs the all-products session — switch to it (the ⌂ all-products entry) and ask again from there.',
    };
  }

  // 1. Already-shared refusal — the sole source of truth is sync.yaml's own
  // `remote` key, read via the same subcommand that will later flip it.
  let remoteState: { remote: string; branch: string };
  try {
    remoteState = readRemoteState(repoRoot, deps.exec);
  } catch (err) {
    return { state: 'needs-you', message: `Couldn't check whether this is already shared: ${execMessage(err)}` };
  }
  if (remoteState.remote && remoteState.remote !== 'none' && remoteState.remote !== 'pending') {
    return { state: 'needs-you', message: 'This value stream is already shared.' };
  }

  // 2. Auth check. `gh auth login` IS the device flow — the tool never
  // attempts it itself (it needs a real interactive terminal the agent's
  // non-TTY shell doesn't have); it only reports the same remedy string
  // tryPush's own `auth-needed` row already uses, and the PM retries by
  // asking again once they've run it.
  try {
    deps.exec('gh', ['auth', 'status'], repoRoot);
  } catch {
    return { state: 'needs-you', message: 'Run: gh auth login' };
  }

  const repoName = (params.repo ?? '').trim() || path.basename(repoRoot);
  const visibility: ShareVisibility = params.visibility ?? 'private';

  // 3. The one honest consent moment: making anything public requires the
  // PM's own typed confirmation, checked BEFORE anything is created — a
  // mismatch/absence refuses outright rather than creating a public repo and
  // hoping the confirmation catches up.
  if (visibility === 'public') {
    let owner: string;
    try {
      owner = deps.exec('gh', ['api', 'user', '--jq', '.login'], repoRoot).trim();
    } catch (err) {
      return { state: 'needs-you', message: `Couldn't confirm your account before making this public: ${execMessage(err)}` };
    }
    const expected = `${owner}/${repoName}`;
    if (!params.confirmedRepoName || params.confirmedRepoName !== expected) {
      return {
        state: 'needs-you',
        message: `Making this public needs you to type the exact name "${expected}" — nothing was made public.`,
      };
    }
  }

  // 4. Create the remote repo. No `--push` — the config flip (step 5) must
  // land before the first push (step 6), see the function-level note above.
  try {
    deps.exec('gh', ['repo', 'create', repoName, visibility === 'public' ? '--public' : '--private', '--source=.', '--remote=origin'], repoRoot);
  } catch (err) {
    return { state: 'needs-you', message: `Couldn't create a shared copy: ${execMessage(err)}` };
  }

  // 5. Flip sync.yaml's `remote` (and optionally `push` cadence) via the
  // self-committing subcommand — never a raw fs write, so the change is
  // itself a normal, conformant, checked commit.
  const remoteArgs = ['remote', '--set', 'origin', ...(params.cadence ? ['--cadence', params.cadence] : [])];
  let flip: { ok: boolean; reason?: string };
  try {
    const out = deps.exec(process.execPath, [syncScriptPath(repoRoot), ...remoteArgs], repoRoot);
    flip = JSON.parse(out) as { ok: boolean; reason?: string };
  } catch (err) {
    return { state: 'needs-you', message: `Created a shared copy, but couldn't record it locally: ${execMessage(err)}` };
  }
  if (!flip.ok) {
    return { state: 'needs-you', message: `Created a shared copy, but couldn't record it locally: ${flip.reason ?? 'unknown reason'}` };
  }

  // 6. First push MUST carry `-u` — tryPush/countUnpushed compare against
  // `@{u}`, and without an upstream they report "no-upstream" forever.
  const branch = remoteState.branch || 'main';
  try {
    deps.exec('git', ['push', '-u', 'origin', branch], repoRoot);
  } catch {
    // Self-healing: config is already flipped, so the backlog flushes on the
    // next cmdSessionInit — this is a "needs you" nudge, never a block.
    return {
      state: 'needs-you',
      message: 'Saved locally — this will finish sharing automatically the next time you work in it.',
      repoName,
    };
  }

  let repoUrl: string | undefined;
  try {
    repoUrl = deps.exec('git', ['remote', 'get-url', 'origin'], repoRoot).trim();
  } catch {
    repoUrl = undefined;
  }

  return { state: 'ok', message: 'Saved and shared with your team.', repoName, repoUrl };
}
