/**
 * `pdlc doctor` (ticket 19) — report-only by default; the sole write path is
 * per-finding, explicitly confirmed, one-commit repair.
 *
 * Entry order (issue 12 §9, recovery-before-repair): a dirty working tree
 * that touches anything OTHER than a manifest-tracked dist asset stops
 * immediately with a recovery pointer — unsaved PM content always wins over
 * tooling repair. When every dirty path IS a manifest asset (a dist file
 * corrupted or deleted only in the working tree, HEAD still pristine), that
 * is exactly the "missing/corrupted, HEAD blob matches manifest sha" repair
 * case below and doctor proceeds.
 *
 * Manifest-sha ownership (the repair boundary):
 *  - dist-owned (path listed in `.pdlc/manifest.yaml`'s `assets`), on-disk
 *    sha differs from the manifest, but HEAD's own blob for that path
 *    matches the manifest sha ⇒ restorable: `git checkout -- <path>` (a
 *    working-tree-only op — nothing to commit, the tree already matches HEAD
 *    once restored).
 *  - dist-owned, on-disk sha differs from the manifest AND HEAD's blob also
 *    differs (a hand-edit that got committed) ⇒ report only, never
 *    overwritten — doctor cannot tell a deliberate edit from drift.
 *  - repo-owned (any path not listed in the manifest) ⇒ never touched.
 *    Content issues surface only via the committed checker's own findings,
 *    informational only.
 *
 * Skew-triggered repairs (src/skew.ts):
 *  - `checker-update-available` ⇒ offer copying the bundled
 *    `.pdlc/okf-check.mjs`, regenerating the manifest, one commit
 *    `pdlc(stream): update tooling okf-check <ver>`.
 *  - `migration-available` ⇒ name the migration; never applied here — see
 *    `src/migrate.ts`.
 *
 * `--fix-indexes` is the sole auto-repair that touches repo content: it
 * regenerates one directory's listing bullets deterministically from
 * on-disk frontmatter (`description`) — never invented prose — behind its
 * own confirmation, gate-green-before-commit, one commit
 * `pdlc(<scope>): update index <dir>`.
 *
 * Every fix here is plain git with the scaffolder's committer identity
 * (`buildCommitEnv`, `src/bootstrap/scaffold.ts`) — never routed through
 * kb_commit/`cmdCommit` (its grammar derives verb/type/id from *document*
 * diffs and would refuse a config-plane change) — mirrors `scaffoldValueStream`
 * / `addProduct`'s own precedent.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFrontmatter } from '../repo-template/pdlc/okf-check.mjs';
import { buildCommitEnv, resolveAuthor, runGate, type Author } from './bootstrap/scaffold.js';
import { readManifest, sha256File, writeManifest, type Manifest, type ManifestAsset } from './manifest.js';
import { assessSkew, bundledCheckerVersion, bundledSchemaVersion, type SkewResult } from './skew.js';
import { getCurrentVersion } from './version.js';

const repoTemplateDir = fileURLToPath(new URL('../repo-template', import.meta.url));

export type AskFn = (question: string) => Promise<string>;

export interface DoctorDeps {
  /** Asks the operator to confirm a proposed fix. Omit (headless) to always report-only, never fix. */
  ask?: AskFn;
  env?: NodeJS.ProcessEnv;
  print?: (msg: string) => void;
}

export interface DoctorArgs {
  repoRoot: string;
  /** Regenerate the listing bullets in this one directory (mount-relative or absolute) — the sole content-touching auto-repair. */
  fixIndexesDir?: string;
}

export interface AssetFinding {
  path: string;
  status: 'ok' | 'restored' | 'restorable' | 'hand-edited';
  detail: string;
}

export interface CheckerFinding {
  layer: number;
  severity: string;
  path: string;
  msg: string;
}

export interface DoctorReport {
  stopped: boolean;
  stopReason?: string;
  healthy: boolean;
  appVersion: string;
  skew: SkewResult;
  repoSchemaVersion: number | null;
  repoMinApp: string | null;
  repoCheckerVersion: string | null;
  gitClean: boolean;
  assetFindings: AssetFinding[];
  checkerFindings: CheckerFinding[];
  actionsTaken: string[];
  lines: string[];
}

function readTextOrNull(absPath: string): string | null {
  try {
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function gitStatusPorcelain(repoRoot: string, env: NodeJS.ProcessEnv): string[] {
  const out = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  return out
    .split('\n')
    .map(l => l.trim())
    .filter(l => l !== '')
    // porcelain lines are "XY <path>" (rename lines use "XY <old> -> <new>" — take the destination).
    .map(l => {
      const rest = l.slice(2).trim();
      const arrow = rest.indexOf(' -> ');
      return arrow === -1 ? rest : rest.slice(arrow + 4);
    });
}

/** sha256 of the blob at HEAD for `relPath`, or `null` when the path doesn't exist at HEAD. */
function headBlobSha256(repoRoot: string, relPath: string, env: NodeJS.ProcessEnv): string | null {
  try {
    const buf = execFileSync('git', ['show', `HEAD:${relPath.split(path.sep).join('/')}`], { cwd: repoRoot, env, stdio: ['pipe', 'pipe', 'pipe'] });
    return sha256Buffer(buf);
  } catch {
    return null;
  }
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Runs the repo's COMMITTED checker as a subprocess — never in-process. Never throws; failures surface as an empty findings list plus a report line. */
function runCommittedChecker(repoRoot: string, env: NodeJS.ProcessEnv): { green: boolean; findings: CheckerFinding[]; raw: string } {
  try {
    const out = execFileSync(process.execPath, [path.join('.pdlc', 'okf-check.mjs')], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { green: true, findings: parseCheckerOutputLines(out), raw: out };
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    const raw = [e.stdout?.toString(), e.stderr?.toString()].filter(Boolean).join('\n');
    return { green: false, findings: parseCheckerOutputLines(raw), raw };
  }
}

const CHECKER_LINE_RE = /^okf-check:\s*L(\d+)\s+(error|warning)\s+(\S+)\s+—\s+(.*)$/;

function parseCheckerOutputLines(raw: string): CheckerFinding[] {
  const findings: CheckerFinding[] = [];
  for (const line of raw.split('\n')) {
    const m = CHECKER_LINE_RE.exec(line.trim());
    if (m) findings.push({ layer: Number(m[1]), severity: m[2]!, path: m[3]!, msg: m[4]! });
  }
  return findings;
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
  const local = readLocalGitIdentity(repoRoot, env);
  if (local) return local;
  return resolveAuthor({}, env);
}

async function confirm(deps: DoctorDeps, question: string): Promise<boolean> {
  if (!deps.ask) return false;
  const answer = (await deps.ask(question)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
}

/** Regenerates one directory's `index.md` listing bullets from its own entries' frontmatter `description` — never invented prose. */
function regenerateIndexBullets(dirAbs: string): string {
  const dirents = fs.readdirSync(dirAbs, { withFileTypes: true });

  // Direct `.md` entries (e.g. outcomes/activation.md) plus one level of
  // subdirectory entry files (e.g. discoveries/<slug>/discovery.md, or a
  // nested bundle's own index.md) — each linked relative to `dirAbs`.
  const relLinks: string[] = [];
  for (const d of dirents) {
    if (d.isFile() && d.name.endsWith('.md') && d.name !== 'index.md') {
      relLinks.push(d.name);
    } else if (d.isDirectory()) {
      const sub = fs.readdirSync(path.join(dirAbs, d.name), { withFileTypes: true }).filter(s => s.isFile() && s.name.endsWith('.md'));
      const entryFile = sub.find(s => s.name === 'index.md') ?? sub[0];
      if (entryFile) relLinks.push(path.posix.join(d.name, entryFile.name));
    }
  }
  relLinks.sort();

  const bullets: string[] = [];
  for (const relLink of relLinks) {
    const abs = path.join(dirAbs, ...relLink.split('/'));
    const { frontmatter } = parseFrontmatter(fs.readFileSync(abs, 'utf8')) as { frontmatter: Record<string, unknown> | null };
    const title = (frontmatter?.title as string | undefined) ?? path.basename(relLink, '.md');
    const description = (frontmatter?.description as string | undefined) ?? '';
    bullets.push(`* [${title}](./${relLink})${description ? ` - ${description}` : ''}`);
  }
  return bullets.length > 0 ? `${bullets.join('\n')}\n` : '';
}

/**
 * `pdlc doctor` — report-only by default, confirming every fix through
 * `deps.ask` before applying it. Never mutates without an explicit "yes".
 */
export async function runDoctor(args: DoctorArgs, deps: DoctorDeps = {}): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const print = deps.print ?? ((msg: string) => process.stdout.write(`${msg}\n`));
  const { repoRoot } = args;
  const lines: string[] = [];
  const emit = (line: string) => {
    lines.push(line);
    print(line);
  };

  const appVersion = getCurrentVersion();
  const skew = assessSkew({
    repoRoot,
    appVersion,
    bundledSchemaVersion: bundledSchemaVersion(),
    bundledCheckerVersion: bundledCheckerVersion(),
  });

  const typesYamlRaw = readTextOrNull(path.join(repoRoot, '.pdlc', 'schema', 'types.yaml'));
  let repoSchemaVersion: number | null = null;
  let repoMinApp: string | null = null;
  if (typesYamlRaw) {
    const m1 = /^schema_version:\s*(\S+)/m.exec(typesYamlRaw);
    const m2 = /^min_app:\s*"?([^"\n]+)"?/m.exec(typesYamlRaw);
    if (m1) repoSchemaVersion = Number(m1[1]);
    if (m2) repoMinApp = m2[1]!.trim();
  }
  const okfCheckRaw = readTextOrNull(path.join(repoRoot, '.pdlc', 'okf-check.mjs'));
  const repoCheckerVersion = okfCheckRaw ? (/export const CHECKER_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(okfCheckRaw)?.[1] ?? null) : null;

  emit(`pdlc doctor — app v${appVersion}`);
  emit(`  repo schema_version: ${repoSchemaVersion ?? 'unreadable'}  (bundled: v${bundledSchemaVersion()})`);
  emit(`  repo min_app: ${repoMinApp ?? 'unreadable'}`);
  emit(`  repo checker: ${repoCheckerVersion ?? 'unreadable'}  (bundled: v${bundledCheckerVersion()})`);
  emit(`  status: ${skew.mode} — ${skew.reason}`);

  let manifest: Manifest;
  try {
    manifest = readManifest(repoRoot);
  } catch {
    manifest = { manifestVersion: 1, distVersion: '', checkerVersion: '', schemaVersion: '', assets: [] };
  }
  const manifestPaths = new Set(manifest.assets.map(a => a.path));

  // ---------------------------------------------------------------------
  // Entry order: recovery precedes repair (issue 12 §9). A dirty path
  // outside the manifest's own dist assets always stops doctor cold.
  // ---------------------------------------------------------------------
  const dirtyPaths = gitStatusPorcelain(repoRoot, env);
  const gitClean = dirtyPaths.length === 0;
  const dirtyOutsideManifest = dirtyPaths.filter(p => !manifestPaths.has(p));
  if (dirtyOutsideManifest.length > 0) {
    emit('');
    emit('There is unsaved work in this value stream — finish it (or let it save automatically), then run pdlc doctor again.');
    emit(`  unsaved: ${dirtyOutsideManifest.join(', ')}`);
    return {
      stopped: true,
      stopReason: 'dirty-tree',
      healthy: false,
      appVersion,
      skew,
      repoSchemaVersion,
      repoMinApp,
      repoCheckerVersion,
      gitClean,
      assetFindings: [],
      checkerFindings: [],
      actionsTaken: [],
      lines,
    };
  }

  // ---------------------------------------------------------------------
  // Manifest-sha asset audit — dist-owned files only.
  // ---------------------------------------------------------------------
  const assetFindings: AssetFinding[] = [];
  const actionsTaken: string[] = [];
  emit('');
  emit('dist assets:');
  for (const asset of manifest.assets) {
    const finding = await auditAsset(repoRoot, asset, env, deps);
    assetFindings.push(finding.finding);
    if (finding.action) actionsTaken.push(finding.action);
    emit(`  ${finding.finding.path}: ${finding.finding.status} — ${finding.finding.detail}`);
  }

  // ---------------------------------------------------------------------
  // Skew-triggered repairs.
  // ---------------------------------------------------------------------
  if (skew.mode === 'checker-update-available') {
    emit('');
    emit(`A newer checker is available — ${skew.reason}`);
    const ok = await confirm(deps, `Update the checker to v${bundledCheckerVersion()} now? (y/N) `);
    if (ok) {
      const applied = applyCheckerUpdate(repoRoot, env, deps);
      actionsTaken.push(applied);
      emit(`  ${applied}`);
    } else {
      emit('  skipped — run `pdlc doctor` again when ready.');
    }
  } else if (skew.mode === 'migration-available') {
    emit('');
    emit(`A migration is available — ${skew.reason}`);
    emit('  doctor never applies migrations — run `pdlc migrate` yourself when ready.');
  }

  // ---------------------------------------------------------------------
  // Checker findings — repo-owned content, informational only, never fixed.
  // ---------------------------------------------------------------------
  const checkerRun = runCommittedChecker(repoRoot, env);
  emit('');
  if (checkerRun.findings.length === 0) {
    emit('content check: green');
  } else {
    emit('content check: issues found (repo-owned — never auto-fixed):');
    for (const f of checkerRun.findings) {
      emit(`  L${f.layer} ${f.severity} ${f.path} — ${f.msg}`);
    }
    emit('  Recover any missing/wrong document yourself, e.g. `git checkout HEAD -- <path>`, then save with kb_commit.');
  }

  // ---------------------------------------------------------------------
  // --fix-indexes — the sole content-touching auto-repair.
  // ---------------------------------------------------------------------
  if (args.fixIndexesDir) {
    const applied = await applyFixIndexes(repoRoot, args.fixIndexesDir, env, deps, emit);
    if (applied) actionsTaken.push(applied);
  }

  const healthy =
    skew.mode === 'ok' &&
    assetFindings.every(f => f.status === 'ok') &&
    checkerRun.findings.length === 0 &&
    actionsTaken.length === 0;
  emit('');
  emit(healthy ? 'healthy — nothing to do.' : 'doctor finished — see above.');

  return {
    stopped: false,
    healthy,
    appVersion,
    skew,
    repoSchemaVersion,
    repoMinApp,
    repoCheckerVersion,
    gitClean,
    assetFindings,
    checkerFindings: checkerRun.findings,
    actionsTaken,
    lines,
  };
}

async function auditAsset(
  repoRoot: string,
  asset: ManifestAsset,
  env: NodeJS.ProcessEnv,
  deps: DoctorDeps,
): Promise<{ finding: AssetFinding; action?: string }> {
  const absPath = path.join(repoRoot, asset.path);
  const onDiskSha = fs.existsSync(absPath) ? sha256File(absPath) : null;

  if (onDiskSha === asset.sha256) {
    return { finding: { path: asset.path, status: 'ok', detail: 'matches shipped version' } };
  }

  const headSha = headBlobSha256(repoRoot, asset.path, env);
  if (headSha === asset.sha256) {
    // HEAD is pristine — the drift is working-tree-only (missing or
    // corrupted on disk). Safe to restore from HEAD.
    const missing = onDiskSha === null;
    const ok = await confirm(
      deps,
      `${missing ? 'Missing' : 'Corrupted'} tooling file "${asset.path}" — restore it from the last saved version? (y/N) `,
    );
    if (ok) {
      execFileSync('git', ['checkout', '--', asset.path], { cwd: repoRoot, env, stdio: 'pipe' });
      return {
        finding: { path: asset.path, status: 'restored', detail: missing ? 'was missing — restored' : 'was corrupted — restored' },
        action: `restored ${asset.path}`,
      };
    }
    return {
      finding: {
        path: asset.path,
        status: 'restorable',
        detail: `${missing ? 'missing' : 'corrupted'} — restorable with \`git checkout -- ${asset.path}\` (skipped)`,
      },
    };
  }

  // HEAD itself differs from the manifest — a hand-edit that got committed.
  // Never overwritten: doctor cannot distinguish a deliberate edit from drift.
  return {
    finding: { path: asset.path, status: 'hand-edited', detail: 'differs from the shipped version and was committed — reported only, never overwritten' },
  };
}

function applyCheckerUpdate(repoRoot: string, env: NodeJS.ProcessEnv, deps: DoctorDeps): string {
  const src = path.join(repoTemplateDir, 'pdlc', 'okf-check.mjs');
  const dest = path.join(repoRoot, '.pdlc', 'okf-check.mjs');
  fs.copyFileSync(src, dest);
  writeManifest(repoRoot);
  runGate(repoRoot, env);

  const author = resolveCommitAuthor(repoRoot, env);
  execFileSync('git', ['add', '--', '.pdlc/okf-check.mjs', '.pdlc/manifest.yaml'], { cwd: repoRoot, env, stdio: 'pipe' });
  execFileSync(
    'git',
    ['commit', '-m', `pdlc(stream): update tooling okf-check ${bundledCheckerVersion()}`],
    { cwd: repoRoot, env: buildCommitEnv(env, author), stdio: 'pipe' },
  );
  return `updated .pdlc/okf-check.mjs to v${bundledCheckerVersion()}`;
}

async function applyFixIndexes(
  repoRoot: string,
  dirArg: string,
  env: NodeJS.ProcessEnv,
  deps: DoctorDeps,
  emit: (line: string) => void,
): Promise<string | undefined> {
  const dirAbs = path.isAbsolute(dirArg) ? dirArg : path.resolve(repoRoot, dirArg);
  const indexPath = path.join(dirAbs, 'index.md');
  emit('');
  if (!fs.existsSync(dirAbs) || !fs.existsSync(indexPath)) {
    emit(`--fix-indexes: "${dirArg}" has no index.md — nothing to regenerate.`);
    return undefined;
  }

  const before = fs.readFileSync(indexPath, 'utf8');
  const regenerated = regenerateIndexBullets(dirAbs);
  if (regenerated === before) {
    emit(`--fix-indexes: "${dirArg}" is already up to date.`);
    return undefined;
  }

  const ok = await confirm(deps, `Regenerate the listing in "${path.relative(repoRoot, indexPath)}"? (y/N) `);
  if (!ok) {
    emit('--fix-indexes: skipped.');
    return undefined;
  }

  fs.writeFileSync(indexPath, regenerated);
  try {
    runGate(repoRoot, env);
  } catch (err) {
    fs.writeFileSync(indexPath, before);
    emit(`--fix-indexes: regenerating broke the content check — reverted. ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }

  const author = resolveCommitAuthor(repoRoot, env);
  const relIndex = path.relative(repoRoot, indexPath).split(path.sep).join('/');
  execFileSync('git', ['add', '--', relIndex], { cwd: repoRoot, env, stdio: 'pipe' });
  execFileSync(
    'git',
    ['commit', '-m', `pdlc(stream): update index ${path.relative(repoRoot, dirAbs).split(path.sep).join('/') || '.'}`],
    { cwd: repoRoot, env: buildCommitEnv(env, author), stdio: 'pipe' },
  );
  emit(`--fix-indexes: updated ${relIndex}`);
  return `regenerated index ${relIndex}`;
}
