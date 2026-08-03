// Shared fixture for pdlc-sync.mjs tests: a real git repo built from the
// rich conformant fixture (all 15 OKF types, several discoveries/questions/
// benchmarks under products/checkout) — richer than scaffoldValueStream's
// minimal skeleton, which is exactly what commit-grammar tests need to
// exercise. Repo-local user.name/user.email are always set explicitly (never
// inherited from the running machine's global git config) so author/
// committer assertions are deterministic in CI and locally. A `git clone
// --bare` sibling can be wired up as `origin` so push/pull paths run against
// a real remote.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeConformantRepo } from './conformant-repo';

const repoTemplateDir = fileURLToPath(new URL('../../repo-template', import.meta.url));

export interface SyncRepo {
  repoRoot: string;
  bareRemote?: string;
  workDir: string;
}

export const author = { name: 'PM Test', email: 'pm@example.com' };
export const env = {
  ...process.env,
  GIT_AUTHOR_DATE: '2024-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2024-01-01T00:00:00Z',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env }).trim();
}

/** Builds a real git repo from the conformant fixture, with the same repo-local git config scaffoldValueStream sets (issue 10's push/pull/commit invariants). */
export function makeSyncRepo(withRemote = false): SyncRepo {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-sync-'));
  const repoRoot = path.join(workDir, 'payments');
  fs.mkdirSync(repoRoot, { recursive: true });
  writeConformantRepo(repoRoot, repoTemplateDir);
  // Patch sync.yaml's remote BEFORE the bootstrap commit (not after) so the
  // committed tree already reflects it — mirrors real bootstrap (ticket 12)
  // deciding the remote up front, and keeps the working tree clean going in.
  if (withRemote) setSyncYamlRemote(repoRoot, 'origin');

  git(repoRoot, ['init', '-b', 'main']);
  git(repoRoot, ['config', 'user.name', author.name]);
  git(repoRoot, ['config', 'user.email', author.email]);
  git(repoRoot, ['config', 'pull.rebase', 'true']);
  git(repoRoot, ['config', 'rebase.autoStash', 'false']);
  git(repoRoot, ['config', 'push.default', 'current']);
  git(repoRoot, ['add', '-A']);
  git(repoRoot, ['commit', '-m', 'pdlc(stream): bootstrap valuestream payments']);

  let bareRemote: string | undefined;
  if (withRemote) {
    bareRemote = path.join(workDir, 'origin.git');
    execFileSync('git', ['clone', '--bare', repoRoot, bareRemote], { stdio: 'pipe', env });
    git(repoRoot, ['remote', 'add', 'origin', bareRemote]);
    git(repoRoot, ['push', '-u', 'origin', 'main']);
  }

  return { repoRoot, bareRemote, workDir };
}

export function cleanupSyncRepo(repo: SyncRepo): void {
  fs.rmSync(repo.workDir, { recursive: true, force: true });
}

export function setSyncYamlRemote(repoRoot: string, remote: string): void {
  const p = path.join(repoRoot, '.pdlc', 'sync.yaml');
  const text = fs.readFileSync(p, 'utf8').replace(/^remote: .*$/m, `remote: ${remote}`);
  fs.writeFileSync(p, text);
}

export function setSyncYamlPush(repoRoot: string, push: 'every-commit' | 'session-end' | 'manual'): void {
  const p = path.join(repoRoot, '.pdlc', 'sync.yaml');
  const text = fs.readFileSync(p, 'utf8').replace(/^push: .*$/m, `push: ${push}`);
  fs.writeFileSync(p, text);
}

export function readFile(repoRoot: string, relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

export function writeFile(repoRoot: string, relPath: string, content: string): void {
  const abs = path.join(repoRoot, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

export function gitLogSubjects(repoRoot: string): string[] {
  const out = git(repoRoot, ['log', '--format=%s']);
  return out === '' ? [] : out.split('\n');
}
