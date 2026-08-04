/**
 * `pdlc migrate` (ticket 19) — the sole path that ever advances a repo's
 * `.pdlc/schema/types.yaml` `schema_version`. Interactive-TTY only (mirrors
 * `pdlc-sync.mjs`'s `approve-ready`/`share-public` gate — migration
 * application is a human-only edge, spec invariant "agents recommend, never
 * apply"). Sequential, forward-only, one commit per step; rollback is a
 * plain `git revert` of that commit — no down-migration machinery here.
 *
 * Migrations ship at `<pkgRoot>/migrations/NNN-to-<k>/{migrate.md,
 * rewrite.mjs}` (an empty dir today — schema is frozen at 1; tests supply a
 * fixture step). Each step, in order:
 *  1. preconditions — clean `git status --porcelain`, the CURRENT committed
 *     checker green (subprocess, never in-process).
 *  2. print `migrate.md`, require an explicit TYPED confirmation via `ask`
 *     (never a bare yes/no an agent could relay).
 *  3. run `rewrite.mjs` via `process.execPath` (a subprocess, not
 *     `import()` — the step owns arbitrary repo rewrites and must not run
 *     inside this process).
 *  4. write the new `types.yaml` (bump `schema_version`, set `min_app` to
 *     this app's own version — a repo migrated by app vX needs at least vX
 *     to open again), copy a new `okf-check.mjs` if the step ships one, bump
 *     `pdlc_schema` in every bundle-root `index.md` (`resolveMounts`), copy
 *     `migrate.md` into the repo's `.pdlc/migrations/`, regenerate the
 *     manifest.
 *  5. run the NEW committed checker — red ⇒ restore (checkout every tracked
 *     path this step touched, delete only the exact untracked paths it
 *     wrote) and abort the whole command, no partial step.
 *  6. green ⇒ `git add -A` + one commit, plain git with the scaffolder's
 *     committer identity — deliberately NOT via kb_commit/`cmdCommit` (its
 *     grammar derives verb/type/id from document diffs and would refuse a
 *     config-plane change; this is the one reserved root-scope message,
 *     `.pdlc/schema/types.yaml`'s `commit_grammar.reserved`).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFrontmatter, parseYamlSubset } from '../repo-template/pdlc/okf-check.mjs';
import { buildCommitEnv, resolveAuthor, type Author } from './bootstrap/scaffold.js';
import { writeManifest } from './manifest.js';
import { resolveMounts } from './mount.js';
import { assessSkew, bundledCheckerVersion, bundledSchemaVersion } from './skew.js';
import { getCurrentVersion } from './version.js';

const defaultMigrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

export type AskFn = (question: string) => Promise<string>;

export class MigrateInputError extends Error {}

export interface MigrateDeps {
  ask?: AskFn;
  env?: NodeJS.ProcessEnv;
  print?: (msg: string) => void;
  /** Overrides the default `<pkgRoot>/migrations` — tests supply a fixture step here. */
  migrationsDir?: string;
  /** Overrides the real `process.stdin.isTTY && process.stdout.isTTY` check — human-only-edge gate. */
  isTTY?: boolean;
}

export interface MigrateArgs {
  repoRoot: string;
  /** Stop once this schema version is reached — defaults to migrating as far as shipped steps allow. */
  targetSchemaVersion?: number;
}

export interface MigrateResult {
  ok: boolean;
  state: 'ok' | 'refused' | 'aborted';
  reason?: string;
  stepsApplied: string[];
}

interface MigrationStep {
  id: string;
  dir: string;
  toSchemaVersion: number;
}

const STEP_DIR_RE = /^(\d+)-to-(\d+)$/;

function discoverSteps(migrationsDir: string): MigrationStep[] {
  if (!fs.existsSync(migrationsDir)) return [];
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && STEP_DIR_RE.test(e.name))
    .map(e => {
      const m = STEP_DIR_RE.exec(e.name)!;
      return { id: e.name, dir: path.join(migrationsDir, e.name), toSchemaVersion: Number(m[2]) };
    })
    .sort((a, b) => a.toSchemaVersion - b.toSchemaVersion);
}

function readCurrentSchemaVersion(repoRoot: string): number {
  const raw = fs.readFileSync(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'), 'utf8');
  const parsed = parseYamlSubset(raw) as { schema_version?: string | number };
  return Number(parsed.schema_version);
}

function gitStatusClean(repoRoot: string, env: NodeJS.ProcessEnv): boolean {
  const out = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  return out.trim() === '';
}

function runCommittedGate(repoRoot: string, env: NodeJS.ProcessEnv): { green: boolean; output: string } {
  try {
    const out = execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], { cwd: repoRoot, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return { green: true, output: out };
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    return { green: false, output: [e.stdout?.toString(), e.stderr?.toString()].filter(Boolean).join('\n') };
  }
}

function readLocalGitIdentity(repoRoot: string, env: NodeJS.ProcessEnv): Author | undefined {
  try {
    const name = execFileSync('git', ['config', 'user.name'], { cwd: repoRoot, env, stdio: 'pipe' }).toString().trim();
    const email = execFileSync('git', ['config', 'user.email'], { cwd: repoRoot, env, stdio: 'pipe' }).toString().trim();
    if (name && email) return { name, email };
    return undefined;
  } catch {
    return undefined;
  }
}

function resolveCommitAuthor(repoRoot: string, env: NodeJS.ProcessEnv): Author {
  return readLocalGitIdentity(repoRoot, env) ?? resolveAuthor({}, env);
}

/**
 * `pdlc migrate` — refuses outside an interactive terminal. Advances the
 * repo one schema step at a time, each step its own confirmed, one-commit
 * transaction; a red post-step checker restores the tree and aborts the
 * whole command (no partial step ever lands).
 */
export async function runMigrate(args: MigrateArgs, deps: MigrateDeps = {}): Promise<MigrateResult> {
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((msg: string) => process.stdout.write(`${msg}\n`));
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const migrationsDir = deps.migrationsDir ?? defaultMigrationsDir;
  const { repoRoot } = args;
  const stepsApplied: string[] = [];

  // Skew gate (ticket 19): mirrors create-options.ts's own assessSkew call so
  // the migration write path is closed mechanically, not just by callers
  // remembering to check skew before invoking runMigrate. A read-only verdict
  // means this app is OLDER than what the repo requires — running rewrite.mjs
  // or committing here would be exactly the unsafe write spec invariant 4
  // exists to block.
  const skew = assessSkew({
    repoRoot,
    appVersion: getCurrentVersion(),
    bundledSchemaVersion: bundledSchemaVersion(),
    bundledCheckerVersion: bundledCheckerVersion(),
  });
  if (skew.mode === 'read-only') {
    return {
      ok: false,
      state: 'refused',
      reason: `This value stream needs a newer pdlc-studio to migrate. ${skew.reason}`,
      stepsApplied,
    };
  }

  if (!isTTY) {
    return { ok: false, state: 'refused', reason: 'pdlc migrate requires an interactive terminal — this is the PM\'s own action, not something agent automation can invoke', stepsApplied };
  }
  if (!deps.ask) {
    return { ok: false, state: 'refused', reason: 'pdlc migrate needs an interactive prompt to confirm each step', stepsApplied };
  }

  if (!gitStatusClean(repoRoot, env)) {
    return { ok: false, state: 'refused', reason: 'There is unsaved work in this value stream — finish it (or let it save automatically), then run pdlc migrate again.', stepsApplied };
  }

  const preGate = runCommittedGate(repoRoot, env);
  if (!preGate.green) {
    return { ok: false, state: 'refused', reason: `The current content check is red — fix that before migrating.\n${preGate.output}`, stepsApplied };
  }

  const allSteps = discoverSteps(migrationsDir);
  let current = readCurrentSchemaVersion(repoRoot);
  const target = args.targetSchemaVersion;

  for (;;) {
    // Forward-only, one step at a time: the shipped step with the smallest
    // target schema strictly ahead of where the repo is now.
    const next = allSteps.filter(s => s.toSchemaVersion > current).sort((a, b) => a.toSchemaVersion - b.toSchemaVersion)[0];
    if (!next) break;
    if (target !== undefined && next.toSchemaVersion > target) break;

    const stepResult = await applyStep({ repoRoot, step: next, fromSchemaVersion: current, env, print, ask: deps.ask });
    if (!stepResult.ok) {
      return { ok: false, state: 'aborted', reason: stepResult.reason, stepsApplied };
    }
    if (stepResult.applied) {
      stepsApplied.push(next.id);
      current = next.toSchemaVersion;
    } else {
      // Declined — stop here, no partial progress, no further steps offered.
      return { ok: false, state: 'refused', reason: stepResult.reason ?? 'migration declined', stepsApplied };
    }
  }

  if (stepsApplied.length === 0) {
    return { ok: true, state: 'ok', reason: 'nothing to migrate — already at the newest schema this pdlc-studio ships', stepsApplied };
  }
  return { ok: true, state: 'ok', stepsApplied };
}

interface ApplyStepArgs {
  repoRoot: string;
  step: MigrationStep;
  fromSchemaVersion: number;
  env: NodeJS.ProcessEnv;
  print: (msg: string) => void;
  ask: AskFn;
}

async function applyStep({ repoRoot, step, fromSchemaVersion, env, print, ask }: ApplyStepArgs): Promise<{ ok: boolean; applied: boolean; reason?: string }> {
  const migrateMdPath = path.join(step.dir, 'migrate.md');
  const migrateMd = fs.existsSync(migrateMdPath) ? fs.readFileSync(migrateMdPath, 'utf8') : `Migrate schema ${fromSchemaVersion} -> ${step.toSchemaVersion}.`;
  print('');
  print(`--- migration ${step.id}: schema ${fromSchemaVersion} -> ${step.toSchemaVersion} ---`);
  print(migrateMd);

  const typed = (await ask(`Type "migrate" to apply this now (anything else cancels): `)).trim();
  if (typed !== 'migrate') {
    return { ok: true, applied: false, reason: 'confirmation did not match — nothing was migrated' };
  }

  try {
    const rewriteScript = path.join(step.dir, 'rewrite.mjs');
    if (fs.existsSync(rewriteScript)) {
      execFileSync(process.execPath, [rewriteScript], { cwd: repoRoot, env, stdio: 'pipe' });
    }

    // types.yaml — bump schema_version, set min_app to this app's own version.
    const typesYamlPath = path.join(repoRoot, '.pdlc', 'schema', 'types.yaml');
    const typesYamlRaw = fs.readFileSync(typesYamlPath, 'utf8');
    const appVersion = getCurrentVersion();
    const bumped = typesYamlRaw
      .replace(/^schema_version:\s*\S+.*$/m, `schema_version: ${step.toSchemaVersion}`)
      .replace(/^min_app:\s*.*$/m, `min_app: "${appVersion}"`);
    fs.writeFileSync(typesYamlPath, bumped);

    // Optional new checker shipped with this step.
    const newChecker = path.join(step.dir, 'okf-check.mjs');
    if (fs.existsSync(newChecker)) {
      fs.copyFileSync(newChecker, path.join(repoRoot, '.pdlc', 'okf-check.mjs'));
    }

    // Bump pdlc_schema in every bundle-root index.md.
    const mounts = await resolveMounts(repoRoot);
    for (const mount of mounts) {
      const indexPath = path.join(mount.path, 'index.md');
      const raw = fs.readFileSync(indexPath, 'utf8');
      const { frontmatter } = parseFrontmatter(raw);
      if (frontmatter && frontmatter.pdlc_schema !== undefined) {
        const bumpedIndex = raw.replace(/^pdlc_schema:\s*\S+\s*$/m, `pdlc_schema: ${step.toSchemaVersion}`);
        fs.writeFileSync(indexPath, bumpedIndex);
      }
    }

    // Copy migrate.md into the repo's own .pdlc/migrations/<step-id>/.
    const repoMigrationsStepDir = path.join(repoRoot, '.pdlc', 'migrations', step.id);
    fs.mkdirSync(repoMigrationsStepDir, { recursive: true });
    fs.writeFileSync(path.join(repoMigrationsStepDir, 'migrate.md'), migrateMd);

    // Regenerate the manifest against the (possibly) new checker bytes.
    writeManifest(repoRoot);

    // Run the NEW committed checker — red aborts the whole command.
    const gate = runCommittedGate(repoRoot, env);
    if (!gate.green) {
      const restoreError = tryRestoreFromGitStatus(repoRoot, env);
      if (restoreError) {
        // Diagnostic detail only — never surfaced in the PM-facing reason,
        // which must not instruct a PM to run git commands.
        print(`(automatic recovery failed: ${restoreError})`);
      }
      return {
        ok: false,
        applied: false,
        reason: restoreError
          ? `migrating to schema ${step.toSchemaVersion} left the content check red, and the automatic recovery also failed — this value stream may be partially migrated. Ask a teammate with repository tools to restore it before retrying.\n${gate.output}`
          : `migrating to schema ${step.toSchemaVersion} left the content check red — restored the previous state:\n${gate.output}`,
      };
    }

    const author = resolveCommitAuthor(repoRoot, env);
    execFileSync('git', ['add', '-A'], { cwd: repoRoot, env, stdio: 'pipe' });
    execFileSync(
      'git',
      ['commit', '-m', `pdlc(stream): migrate schema ${fromSchemaVersion} -> ${step.toSchemaVersion}`],
      { cwd: repoRoot, env: buildCommitEnv(env, author), stdio: 'pipe' },
    );

    return { ok: true, applied: true };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const restoreError = tryRestoreFromGitStatus(repoRoot, env);
    if (restoreError) {
      // Diagnostic detail only — never surfaced in the PM-facing reason,
      // which must not instruct a PM to run git commands.
      print(`(automatic recovery failed: ${restoreError})`);
    }
    return {
      ok: false,
      applied: false,
      reason: restoreError
        ? `${reason}\nThe automatic recovery also failed — this value stream may be partially migrated. Ask a teammate with repository tools to restore it before retrying.`
        : reason,
    };
  }
}

/**
 * Restores exactly what a failed step touched, computed from `git status
 * --porcelain -z` itself rather than a manual touch-list — a step's
 * `rewrite.mjs` can write anywhere in the repo, so this is the only way to
 * catch every path it actually changed. The tree was guaranteed clean at
 * precondition time and nothing here has been `git add`ed yet (add+commit
 * only happens after the gate goes green), so every line is either a
 * tracked modification/deletion (restore with `git checkout --`) or a
 * brand-new untracked path (delete it) — never a blanket `git
 * reset`/`stash`/`clean`.
 *
 * `-z` (NUL-separated), not the newline `--porcelain` form: git
 * quote-escapes non-ASCII/special filenames in the newline form by default
 * (e.g. `文件.md` becomes `"\346\226\207\344\273\266.md"`) unless
 * `core.quotePath=false` is set, which would silently mis-restore/mis-delete
 * such a path. `-z` never quote-escapes. Rename/copy entries carry a second
 * NUL-terminated field (the origin path, no status prefix of its own)
 * instead of the newline form's `old -> new` — consumed and discarded here
 * since restoring the destination path is what matters.
 */
function restoreFromGitStatus(repoRoot: string, env: NodeJS.ProcessEnv): void {
  const out = execFileSync('git', ['status', '--porcelain', '-z'], { cwd: repoRoot, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const tokens = out.split('\0').filter(t => t !== '');
  const trackedToRestore: string[] = [];
  const untrackedToDelete: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]!;
    const code = entry.slice(0, 2);
    const rel = entry.slice(3);
    if (code === '??') {
      untrackedToDelete.push(rel);
    } else {
      trackedToRestore.push(rel);
      if (code[0] === 'R' || code[0] === 'C' || code[1] === 'R' || code[1] === 'C') {
        i++; // skip the rename/copy origin-path field
      }
    }
  }
  if (trackedToRestore.length > 0) {
    execFileSync('git', ['checkout', '--', ...trackedToRestore], { cwd: repoRoot, env, stdio: 'pipe' });
  }
  for (const rel of untrackedToDelete) {
    fs.rmSync(path.join(repoRoot, rel), { recursive: true, force: true });
  }
}

/**
 * `restoreFromGitStatus`, but never throws — a failed step already leaves
 * the operator with a red-gate/exception reason; if the recovery ITSELF then
 * throws (e.g. a `git checkout` failure), that must surface as part of the
 * abort reason, not crash the process outright.
 */
function tryRestoreFromGitStatus(repoRoot: string, env: NodeJS.ProcessEnv): string | undefined {
  try {
    restoreFromGitStatus(repoRoot, env);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
