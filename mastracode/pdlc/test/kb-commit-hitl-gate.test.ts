// Coverage for the one-HITL-question-per-session cap mechanized in
// buildKbCommitTool (kb-commit-tool.ts, via kb-shared.ts's
// findHitlResolutionsInChangeSet). See SKILL.md's pm-discovery "One HITL
// question per session" rule and its question_type mode table.
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { buildKbCommitTool } from '../src/tools/kb-commit-tool.js';
import { cleanupSyncRepo, gitLogSubjects, makeSyncRepo, writeFile, type SyncRepo } from './fixtures/sync-repo';

type ToolExecute = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

let repo: SyncRepo | undefined;

afterEach(() => {
  if (repo) cleanupSyncRepo(repo);
  repo = undefined;
});

function headSha(repoRoot: string): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
}

function question(title: string, status: string, questionType = 'grilling'): string {
  return [
    '---',
    'type: Question',
    `title: "${title}"`,
    `description: "${title}"`,
    `question_type: ${questionType}`,
    `status: ${status}`,
    'blocked_by: []',
    '---',
    '',
    '## Question',
    '',
    'Placeholder.',
    '',
  ].join('\n');
}

// Root-scope, non-resolved discovery — mirrors pdlc-sync-commit.test.ts's
// choice: a new open Question here never trips the "resolved Discovery has
// open questions" gate the already-resolved "competitor-tracking" discovery
// would.
const rootQuestionsDir = 'discoveries/cross-product-thing/questions';

describe('buildKbCommitTool: one-HITL-question-per-session cap', () => {
  it('first HITL resolve commits, second refuses with HEAD unchanged, a fresh tool instance commits again', async () => {
    repo = makeSyncRepo();
    const { repoRoot } = repo;
    const relA = `${rootQuestionsDir}/01-a.md`;
    const relB = `${rootQuestionsDir}/02-b.md`;

    const kbCommit = buildKbCommitTool({ repoRoot, mount: repoRoot });
    const execute = kbCommit.execute as unknown as ToolExecute;

    // Seed both questions as "open" in separate commits (two new docs staged
    // together are themselves two "add" primaries and would refuse).
    writeFile(repoRoot, relA, question('Question A', 'open'));
    expect((await execute({})).state).toBe('ok');
    writeFile(repoRoot, relB, question('Question B', 'open'));
    expect((await execute({})).state).toBe('ok');

    // First HITL resolution this process -> commits normally.
    writeFile(repoRoot, relA, question('Question A', 'resolved'));
    const first = await execute({});
    expect(first.state).toBe('ok');
    expect(gitLogSubjects(repoRoot)[0]).toBe('pdlc(stream): resolve question 01-a');

    // Second HITL resolution in the SAME process -> refused, PM-language,
    // tree/HEAD untouched.
    const before = headSha(repoRoot);
    writeFile(repoRoot, relB, question('Question B', 'resolved'));
    const second = await execute({});
    expect(second.state).toBe('needs-you');
    expect(String(second.message)).toMatch(/already resolved its deep question/i);
    expect(String(second.message)).toMatch(/start a new session/i);
    expect(headSha(repoRoot)).toBe(before);
    // The refusal must not have staged or reset anything the working tree
    // wasn't already carrying — relB's edit is still sitting dirty.
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' })).toContain(relB);

    // A fresh tool instance (new process/session) can land the still-pending
    // resolve.
    const kbCommit2 = buildKbCommitTool({ repoRoot, mount: repoRoot });
    const execute2 = kbCommit2.execute as unknown as ToolExecute;
    const third = await execute2({});
    expect(third.state).toBe('ok');
    expect(gitLogSubjects(repoRoot)[0]).toBe('pdlc(stream): resolve question 02-b');
  });

  it('AFK resolutions (research/benchmark) are never counted toward the cap', async () => {
    repo = makeSyncRepo();
    const { repoRoot } = repo;
    const relResearch = `${rootQuestionsDir}/01-research.md`;
    const relHitl = `${rootQuestionsDir}/02-hitl.md`;

    const kbCommit = buildKbCommitTool({ repoRoot, mount: repoRoot });
    const execute = kbCommit.execute as unknown as ToolExecute;

    writeFile(repoRoot, relResearch, question('Research question', 'open', 'research'));
    expect((await execute({})).state).toBe('ok');
    writeFile(repoRoot, relHitl, question('HITL question', 'open', 'grilling'));
    expect((await execute({})).state).toBe('ok');

    // Resolving the AFK research question commits fine and must not consume
    // the cap.
    writeFile(repoRoot, relResearch, question('Research question', 'resolved', 'research'));
    const afkResolve = await execute({});
    expect(afkResolve.state).toBe('ok');

    // The HITL resolve, in the same process, still goes through — proving
    // the AFK resolve above was never counted.
    writeFile(repoRoot, relHitl, question('HITL question', 'resolved', 'grilling'));
    const hitlResolve = await execute({});
    expect(hitlResolve.state).toBe('ok');
    expect(gitLogSubjects(repoRoot)[0]).toBe('pdlc(stream): resolve question 02-hitl');
  });
});
