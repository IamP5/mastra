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
  /**
   * Defaults to "private". "public" is always refused here (spec invariant
   * 5, "the share/consent moment ... agents recommend, never flip") — see
   * the step-3 refusal below. Kept as an input (rather than removed) so the
   * refusal itself can explain what was asked for.
   */
  visibility?: ShareVisibility;
  /** Push cadence to set once shared; sync.yaml's shipped default ("every-commit") is left alone when omitted. */
  cadence?: ShareCadence;
}

export interface ShareResult {
  [key: string]: unknown;
  state: 'ok' | 'needs-you';
  /** Always PM-language (*saved / shared / needs you* vocabulary) — safe to relay verbatim. */
  message: string;
  /**
   * Raw technical detail (stderr, exception text) for logging/telemetry
   * only. NEVER relay this to the PM — see harness/skills/pdlc-share/
   * SKILL.md's explicit instruction not to. It carries git/GitHub
   * vocabulary and internal error text that `message` deliberately strips.
   */
  detail?: string;
  repoName?: string;
  repoUrl?: string;
}

/**
 * Sync exec — args in, stdout out, throws on nonzero exit (execFileSync's
 * own contract). The optional `env` (findings 1+4) is how the two
 * `pdlc-sync.mjs remote --set` calls below hand `cmdRemote` its
 * PDLC_SHARE_FLOW=1 handshake — the mechanism `cmdRemote` uses to refuse
 * any invocation that didn't come from this flow, whatever shape the CLI
 * command string arrived in.
 */
export type ShareExec = (cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => string;

export interface ShareDeps {
  exec: ShareExec;
}

export function defaultShareExec(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: env ?? process.env }).toString();
}

/** Env for the two subprocess calls that flip sync.yaml's `remote` key — the handshake `cmdRemote` requires (findings 1+4). */
function shareFlowEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PDLC_SHARE_FLOW: '1' };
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

/** The basename of a git remote URL, minus a trailing `.git` — used to check an existing `origin` matches the repo we're about to (re)create. */
function repoNameFromRemoteUrl(url: string): string {
  const trimmed = url.trim().replace(/\.git$/, '');
  const parts = trimmed.split(/[/:]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Parses a git remote URL into "owner/repo" iff it points at github.com —
 * used to verify a pre-existing `origin` before ever reusing it (findings
 * 2+3). Returns undefined for any non-GitHub host, including bare/file
 * paths, other forges, or anything a basename-only check can't tell apart
 * from a real prior `gh repo create`.
 */
function githubOwnerRepoFromUrl(url: string): string | undefined {
  const trimmed = url.trim().replace(/\.git$/, '');
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+)$/);
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;
  const httpsMatch = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)$/);
  if (httpsMatch) return `${httpsMatch[1]}/${httpsMatch[2]}`;
  return undefined;
}

/**
 * Runs the full share sequence (ticket 16 "Share ordering — self-healing").
 *
 * Order: `remote` is marked `pending` (a self-committing write, step 4a) —
 * THEN the remote repo is created (step 4b) — THEN sync.yaml's `remote` is
 * flipped to `origin` (step 5) — THEN the first push happens with `-u`
 * (step 6). A crash at ANY point in this sequence leaves a retriable state,
 * never a stranded one:
 *   - crash before 4a: `remote` is still "none" — a plain retry from the top.
 *   - crash between 4a and 4b, or between 4b and 5: `remote` is "pending",
 *     which step 1 treats as retriable (not "already shared"); step 4b
 *     itself is idempotent — a retry that finds `origin` already wired up
 *     (from the prior run's `gh repo create`) verifies it matches and skips
 *     straight to step 5 instead of re-issuing `gh repo create` (which would
 *     fail "already exists" and strand the retry for good).
 *   - crash after 5 but before 6 (or 6 itself fails): config is already
 *     flipped, so the backlog flushes on the next `cmdSessionInit` — this
 *     reports "saved locally, needs you" rather than blocking.
 * Reversed ordering (create before marking pending, or push before the
 * flip) has no such retry path: a created-but-unrecorded remote strands,
 * and a push without `-u` leaves `tryPush`/`countUnpushed` reporting
 * "no-upstream" forever (they rely on `@{u}`).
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
    return {
      state: 'needs-you',
      message: "Couldn't check whether this is already shared — nothing was shared. Try again in a moment.",
      detail: execMessage(err),
    };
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

  // 3. The one honest consent moment (spec invariant 5: "the share/consent
  // moment ... agents recommend, never flip"): public is structurally
  // non-agent-flippable. This tool path refuses "public" outright, every
  // time, with no confirmation string it could be tricked into accepting —
  // the ONE command capable of making anything public is a PM-run,
  // TTY-gated CLI path (pdlc-sync.mjs's cmdSharePublic) that reads its own
  // typed confirmation live from the PM's terminal. Same shape as the
  // `Run: gh auth login` remedy above: hand the PM the one command, then stop.
  if (visibility === 'public') {
    return {
      state: 'needs-you',
      message: 'Run: node .pdlc/pdlc-sync.mjs share-public',
    };
  }

  // 4a. Mark `remote: pending` BEFORE any remote-mutating step — a
  // self-committing write, so a crash anywhere from here through step 5
  // leaves a retriable, never a stranded, state (see function-level note).
  // Skipped when a prior partial run already recorded "pending" (step 1's
  // read above already confirmed it isn't something else): re-running the
  // exact same self-commit would stage no change and cmdRemote's own
  // `git commit` would fail on an empty commit, turning a harmless retry
  // into a fresh failure.
  if (remoteState.remote !== 'pending') {
    const pendingArgs = ['remote', '--set', 'pending'];
    try {
      const out = deps.exec(process.execPath, [syncScriptPath(repoRoot), ...pendingArgs], repoRoot, shareFlowEnv());
      const pending = JSON.parse(out) as { ok: boolean; reason?: string };
      if (!pending.ok) {
        return {
          state: 'needs-you',
          message: "Couldn't finish setting up the shared copy — nothing was shared. Try again in a moment.",
          detail: pending.reason,
        };
      }
    } catch (err) {
      return {
        state: 'needs-you',
        message: "Couldn't finish setting up the shared copy — nothing was shared. Try again in a moment.",
        detail: execMessage(err),
      };
    }
  }

  // 4b. Create the remote repo — idempotently. A prior run may have crashed
  // between creating it and flipping `remote` to "origin" (remote is still
  // "pending" from 4a above, but `git remote` already has "origin" wired
  // up from `gh repo create --remote=origin` last time): verify it matches
  // this repo name and skip straight to the flip, rather than re-issuing
  // `gh repo create`, which would fail "already exists" and strand every
  // subsequent retry.
  let existingUrl: string | undefined;
  try {
    existingUrl = deps.exec('git', ['remote', 'get-url', 'origin'], repoRoot).trim();
  } catch {
    existingUrl = undefined;
  }

  let originAlreadyWired = false;
  if (existingUrl !== undefined) {
    if (repoNameFromRemoteUrl(existingUrl) !== repoName) {
      return {
        state: 'needs-you',
        message: 'A different shared copy is already linked here — nothing was changed. Try again in a moment.',
      };
    }

    // Findings 2+3: a basename match alone is not proof this `origin` is
    // this flow's own crash residue — verify provenance and privacy before
    // ever reusing it. Any mismatch refuses outright and pushes nothing.
    //   (a) it must be a real GitHub remote (not some other host or a bare
    //       local path a PM — or something else — wired up independently);
    //   (b) `gh repo view` must confirm it's PRIVATE and we're an ADMIN on
    //       it, never trusted on say-so;
    //   (c) sync.yaml's own `remote` must already say "pending" — a wired
    //       `origin` while it still says "none" cannot be this flow's own
    //       crash residue (step 4a always runs first) and must refuse.
    const ownerRepo = githubOwnerRepoFromUrl(existingUrl);
    if (!ownerRepo || remoteState.remote !== 'pending') {
      return {
        state: 'needs-you',
        message: `An unexpected remote is already linked here (${existingUrl}) — nothing was shared. Ask a teammate familiar with git to check it before trying again.`,
      };
    }

    let view: { visibility?: string; viewerPermission?: string };
    try {
      const viewOut = deps.exec('gh', ['repo', 'view', ownerRepo, '--json', 'visibility,viewerPermission'], repoRoot);
      view = JSON.parse(viewOut) as { visibility?: string; viewerPermission?: string };
    } catch (err) {
      return {
        state: 'needs-you',
        message: `An unexpected remote is already linked here (${existingUrl}) — nothing was shared. Ask a teammate familiar with git to check it before trying again.`,
        detail: execMessage(err),
      };
    }
    if (view.visibility !== 'PRIVATE' || view.viewerPermission !== 'ADMIN') {
      return {
        state: 'needs-you',
        message: `An unexpected remote is already linked here (${existingUrl}) — nothing was shared. Ask a teammate familiar with git to check it before trying again.`,
      };
    }

    originAlreadyWired = true;
  }

  if (!originAlreadyWired) {
    try {
      deps.exec('gh', ['repo', 'create', repoName, '--private', '--source=.', '--remote=origin'], repoRoot);
    } catch (err) {
      const detail = execMessage(err);
      // Name-taken: gh reports this as a validation/GraphQL failure
      // mentioning "already exists" — suggest concrete alternatives and
      // push nothing, rather than a generic failure the PM can't act on.
      if (/already exists/i.test(detail)) {
        return {
          state: 'needs-you',
          message: `"${repoName}" is already taken. Try one of these instead: ${repoName}-2, ${repoName}-team.`,
          detail,
        };
      }
      return {
        state: 'needs-you',
        message: "Couldn't finish setting up the shared copy — nothing was shared. Try again in a moment.",
        detail,
      };
    }
  }

  // 5. Flip sync.yaml's `remote` (and optionally `push` cadence) via the
  // self-committing subcommand — never a raw fs write, so the change is
  // itself a normal, conformant, checked commit.
  const remoteArgs = ['remote', '--set', 'origin', ...(params.cadence ? ['--cadence', params.cadence] : [])];
  let flip: { ok: boolean; reason?: string };
  try {
    const out = deps.exec(process.execPath, [syncScriptPath(repoRoot), ...remoteArgs], repoRoot, shareFlowEnv());
    flip = JSON.parse(out) as { ok: boolean; reason?: string };
  } catch (err) {
    return {
      state: 'needs-you',
      message: "Created a shared copy, but couldn't finish saving it here — try asking me to share again in a moment.",
      detail: execMessage(err),
    };
  }
  if (!flip.ok) {
    return {
      state: 'needs-you',
      message: "Created a shared copy, but couldn't finish saving it here — try asking me to share again in a moment.",
      detail: flip.reason,
    };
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
