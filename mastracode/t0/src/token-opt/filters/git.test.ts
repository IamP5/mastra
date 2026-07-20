import { describe, expect, it } from 'vitest';

import { neverWorse } from '../estimate.js';
import type { FilterContext } from '../types.js';
import { gitDiffFilter, gitLogFilter, gitOkFilter, gitStatusFilter } from './git.js';

const ctx: FilterContext = { level: 'on' };

const STATUS_RAW = `On branch t0-code
Your branch is up to date with 'origin/main'.

Changes to be committed:
  (use "git restore --staged <file>..." to unstage)
\tnew file:   src/token-opt/types.ts
\tmodified:   src/main.ts

Changes not staged for commit:
  (use "git add <file>..." to update what will be committed)
  (use "git restore <file>..." to discard changes in working directory)
\tmodified:   README.md
\tdeleted:    old.txt

Untracked files:
  (use "git add <file>..." to include in what will be committed)
\tnotes.md
`;

const STATUS_MERGE_CONFLICT = `On branch main
You have unmerged paths.
  (fix conflicts and run "git commit")
  (use "git merge --abort" to abort the merge)

Unmerged paths:
  (use "git add <file>..." to mark resolution)
\tboth modified:   src/index.ts
\tboth added:      src/new.ts

no changes added to commit (use "git add" and/or "git commit -a")
`;

describe('git-status filter', () => {
  it('matches status with global git options', () => {
    expect(gitStatusFilter.match('git status')).toBe(true);
    expect(gitStatusFilter.match('git -C packages/core status --short')).toBe(true);
    expect(gitStatusFilter.match('git stash')).toBe(false);
  });

  it('drops hints and blanks, shortens file lines, keeps branch and headers', () => {
    expect(gitStatusFilter.apply(STATUS_RAW, ctx).split('\n')).toEqual([
      'On branch t0-code',
      "Your branch is up to date with 'origin/main'.",
      'Changes to be committed:',
      'A src/token-opt/types.ts',
      'M src/main.ts',
      'Changes not staged for commit:',
      'M README.md',
      'D old.txt',
      'Untracked files:',
      'notes.md',
    ]);
  });

  it('never drops merge-conflict state or unmerged file lines', () => {
    const out = gitStatusFilter.apply(STATUS_MERGE_CONFLICT, ctx);
    expect(out).toContain('You have unmerged paths.');
    expect(out).toContain('(fix conflicts and run "git commit")');
    expect(out).toContain('both modified src/index.ts');
    expect(out).toContain('both added src/new.ts');
    expect(out).not.toContain('(use "git');
  });

  it('keeps detached-HEAD state lines verbatim', () => {
    const raw = 'HEAD detached at bd2f1d2\nnothing to commit, working tree clean\n';
    expect(gitStatusFilter.apply(raw, ctx).split('\n')).toEqual([
      'HEAD detached at bd2f1d2',
      'nothing to commit, working tree clean',
    ]);
  });

  it('handles empty input and stays under the never-worse guard', () => {
    const out = gitStatusFilter.apply('', ctx);
    expect(out).toBe('clean — nothing to commit');
    expect(neverWorse('', out)).toBe('');
  });

  it('is pure: same input twice gives the same output', () => {
    const first = gitStatusFilter.apply(STATUS_RAW, ctx);
    const second = gitStatusFilter.apply(STATUS_RAW, ctx);
    expect(second).toBe(first);
    expect(STATUS_RAW).toContain('(use "git restore --staged');
  });
});

const DIFF_RAW = `diff --git a/src/main.ts b/src/main.ts
index 3f9a2b1..8c4d5e6 100644
--- a/src/main.ts
+++ b/src/main.ts
@@ -10,7 +10,8 @@ import { createMastraCode } from '@mastra/code-sdk';
 import { t0WorkflowTool } from './tools/workflow-tool.js';
+import { tokenModeTool } from './tools/token-mode-tool.js';

-const level = 'off';
+const level = resolveLevel();
 export function main(): void {
diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
index 9a1b2c3..0000000
--- a/src/old.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const legacy = true;
-export const gone = 1;
`;

describe('git-diff filter', () => {
  it('matches diff and show', () => {
    expect(gitDiffFilter.match('git diff HEAD~1')).toBe(true);
    expect(gitDiffFilter.match('git show bd2f1d2')).toBe(true);
    expect(gitDiffFilter.match('git difftool')).toBe(false);
  });

  it('keeps filenames, hunk headers and +/- lines; drops metadata and context', () => {
    const out = gitDiffFilter.apply(DIFF_RAW, ctx);
    const lines = out.split('\n');
    expect(lines).toContain('src/main.ts');
    expect(lines).toContain('src/old.ts');
    expect(lines).toContain("@@ -10,7 +10,8 @@ import { createMastraCode } from '@mastra/code-sdk';");
    expect(lines).toContain("+import { tokenModeTool } from './tools/token-mode-tool.js';");
    expect(lines).toContain("-const level = 'off';");
    expect(lines).toContain('-export const legacy = true;');
    expect(out).not.toContain('index 3f9a2b1');
    expect(out).not.toContain('+++');
    expect(out).not.toContain('export function main');
    expect(out.length).toBeLessThan(DIFF_RAW.length);
  });

  it('keeps merge-conflict marker lines (they are changed lines)', () => {
    const raw = [
      'diff --git a/src/index.ts b/src/index.ts',
      'index 1111111..2222222 100644',
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -1,3 +1,7 @@',
      '+<<<<<<< HEAD',
      '+const port = 3000;',
      '+=======',
      '+const port = 4000;',
      '+>>>>>>> feature/ports',
    ].join('\n');
    const out = gitDiffFilter.apply(raw, ctx);
    expect(out).toContain('+<<<<<<< HEAD');
    expect(out).toContain('+>>>>>>> feature/ports');
  });

  it('caps changed lines per hunk with a marker and never drops lines silently', () => {
    const changed = Array.from({ length: 105 }, (_, i) => `+const line${i} = ${i};`);
    const raw = ['diff --git a/big.ts b/big.ts', '@@ -1,1 +1,105 @@', ...changed].join('\n');
    const lines = gitDiffFilter.apply(raw, ctx).split('\n');
    expect(lines[0]).toBe('big.ts');
    expect(lines).toContain('+const line99 = 99;');
    expect(lines).not.toContain('+const line100 = 100;');
    expect(lines.at(-1)).toBe('[t0 token-opt: +5 more changed lines in this hunk omitted — re-run without token mode or ask to expand]');
  });

  it('caps total output lines with a marker', () => {
    const parts: string[] = [];
    for (let f = 0; f < 6; f++) {
      parts.push(`diff --git a/src/gen${f}.ts b/src/gen${f}.ts`);
      parts.push('index 0000000..1111111 100644');
      parts.push(`--- a/src/gen${f}.ts`);
      parts.push(`+++ b/src/gen${f}.ts`);
      parts.push('@@ -1,100 +1,100 @@');
      for (let i = 0; i < 100; i++) parts.push(`+const v${f}_${i} = ${i};`);
    }
    const lines = gitDiffFilter.apply(parts.join('\n'), ctx).split('\n');
    expect(lines).toHaveLength(501);
    expect(lines.at(-1)).toContain('+112 more lines omitted');
  });

  it('passes failing diff/show invocations through byte-exact', () => {
    const fatal = [
      "fatal: ambiguous argument 'main..nope': unknown revision or path not in the working tree.",
      "Use '--' to separate paths from revisions, like this:",
      "'git <command> [<revision>...] -- [<file>...]'",
      'Exit code: 128',
    ].join('\n');
    expect(gitDiffFilter.apply(fatal, ctx)).toBe(fatal);
    const badRef = "fatal: bad revision 'deadbeef'\nExit code: 128";
    expect(gitDiffFilter.apply(badRef, ctx)).toBe(badRef);
  });

  it('keeps shell exit-code lines and never guesses on unrecognized shapes', () => {
    const unrecognized = 'Some unrecognized porcelain output\nwithout any diff shape\n';
    expect(gitDiffFilter.apply(unrecognized, ctx)).toBe(unrecognized);
    const withExit = ['diff --git a/a.ts b/a.ts', '@@ -1 +1 @@', '-old', '+new', 'Exit code: 1'].join('\n');
    expect(gitDiffFilter.apply(withExit, ctx)).toContain('Exit code: 1');
  });

  it('handles empty input and is pure', () => {
    expect(gitDiffFilter.apply('', ctx)).toBe('');
    expect(gitDiffFilter.apply(DIFF_RAW, ctx)).toBe(gitDiffFilter.apply(DIFF_RAW, ctx));
  });
});

const LOG_RAW = `commit bd2f1d274dabcdef0123456789abcdef01234567
Author: Tuba <tuba@example.com>
Date:   Fri Jul 18 10:00:00 2026 -0700

    fix(core): bump bundled OpenRouter provider to fix 400 on thinking

    The bundled provider rejected requests combining thinking with
    parallel tool calls. Pin the fixed release.
    Ref #19493.
    Verified against the provider registry snapshot.

    Signed-off-by: Tuba <tuba@example.com>
    Co-authored-by: Claude Fable 5 <noreply@anthropic.com>

commit 42422c48e6abcdef0123456789abcdef01234567
Author: Tuba <tuba@example.com>
Date:   Thu Jul 17 09:00:00 2026 -0700

    fix(convex): use Web Crypto instead of node:crypto
`;

describe('git-log filter', () => {
  it('shortens headers, caps body lines and drops trailers', () => {
    const lines = gitLogFilter.apply(LOG_RAW, ctx).split('\n');
    expect(lines[0]).toBe('bd2f1d2 fix(core): bump bundled OpenRouter provider to fix 400 on thinking');
    expect(lines).toContain('  The bundled provider rejected requests combining thinking with');
    expect(lines).toContain('  [+1 body lines]');
    expect(lines).toContain('42422c4 fix(convex): use Web Crypto instead of node:crypto');
    const out = lines.join('\n');
    expect(out).not.toContain('Signed-off-by');
    expect(out).not.toContain('Co-authored-by');
    expect(out).not.toContain('Author:');
    expect(out).not.toContain('Verified against the provider registry snapshot.');
  });

  it('caps the number of commits with a marker', () => {
    const parts: string[] = [];
    for (let i = 0; i < 25; i++) {
      parts.push(`commit ${'a'.repeat(33)}${String(i).padStart(7, '0')}`);
      parts.push('Author: Dev <dev@example.com>');
      parts.push('Date:   Fri Jul 18 10:00:00 2026 -0700');
      parts.push('');
      parts.push(`    feat: change number ${i}`);
      parts.push('');
    }
    const lines = gitLogFilter.apply(parts.join('\n'), ctx).split('\n');
    expect(lines.filter(line => line.startsWith('aaaaaaa '))).toHaveLength(20);
    expect(lines).toContain('aaaaaaa feat: change number 19');
    expect(lines.join('\n')).not.toContain('change number 20');
    expect(lines.at(-1)).toContain('+5 more commits omitted');
  });

  it('only caps --oneline shaped output', () => {
    const oneline = Array.from({ length: 25 }, (_, i) => `${String(i).padStart(7, '0')} chore: bump ${i}`);
    const lines = gitLogFilter.apply(oneline.join('\n'), ctx).split('\n');
    expect(lines).toHaveLength(21);
    expect(lines[0]).toBe('0000000 chore: bump 0');
    expect(lines.at(-1)).toContain('+5 more commits omitted');
    const short = 'abc1234 fix: one thing';
    expect(gitLogFilter.apply(short, ctx)).toBe(short);
  });

  it('handles empty input and is pure', () => {
    expect(gitLogFilter.apply('', ctx)).toBe('');
    expect(gitLogFilter.apply(LOG_RAW, ctx)).toBe(gitLogFilter.apply(LOG_RAW, ctx));
  });
});

describe('git-ok filter', () => {
  it('maps a successful commit to a one-liner with a truncated message', () => {
    const message = 'feat(token-opt): add per-command output filters with never-worse guard';
    const raw = `[t0-code 1a2b3c4] ${message}\n 3 files changed, 220 insertions(+), 4 deletions(-)\n`;
    expect(gitOkFilter.apply(raw, ctx)).toBe(`ok 1a2b3c4 ${message.slice(0, 60)}`);
  });

  it('maps a successful push to ok pushed', () => {
    const raw = `Enumerating objects: 9, done.
Counting objects: 100% (9/9), done.
Writing objects: 100% (5/5), 1.20 KiB | 1.20 MiB/s, done.
To github.com:mastra-ai/mastra.git
   bd2f1d2..9f8e7d6  t0-code -> t0-code
`;
    expect(gitOkFilter.apply(raw, ctx)).toBe('ok pushed');
  });

  it('maps checkout, pull shortstat, up-to-date, and silent success', () => {
    expect(gitOkFilter.apply("Switched to branch 't0-code'\n", ctx)).toBe('ok t0-code');
    expect(gitOkFilter.apply("Switched to a new branch 'feat/token-opt'\n", ctx)).toBe('ok feat/token-opt');
    const pull = 'Updating bd2f1d2..9f8e7d6\nFast-forward\n src/main.ts | 10 +++++-----\n 1 file changed, 5 insertions(+), 5 deletions(-)\n';
    expect(gitOkFilter.apply(pull, ctx)).toBe('1 file changed, 5 insertions(+), 5 deletions(-)');
    expect(gitOkFilter.apply('Already up to date.\n', ctx)).toBe('ok up-to-date');
    expect(gitOkFilter.apply('', ctx)).toBe('ok');
  });

  it('passes rejected-push output through byte-exact', () => {
    const raw = `To github.com:mastra-ai/mastra.git
 ! [rejected]        main -> main (fetch first)
error: failed to push some refs to 'github.com:mastra-ai/mastra.git'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally.
`;
    expect(gitOkFilter.apply(raw, ctx)).toBe(raw);
  });

  it('passes merge-conflict pull output through byte-exact', () => {
    const raw = `Auto-merging src/index.ts
CONFLICT (content): Merge conflict in src/index.ts
Automatic merge failed; fix conflicts and then commit the result.
`;
    expect(gitOkFilter.apply(raw, ctx)).toBe(raw);
  });

  it('passes fatal errors and unrecognized shapes through unchanged', () => {
    const fatal = 'fatal: not a git repository (or any of the parent directories): .git\n';
    expect(gitOkFilter.apply(fatal, ctx)).toBe(fatal);
    const detached = `Note: switching to 'bd2f1d2'.

You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.

HEAD is now at bd2f1d2 fix(core): bump bundled OpenRouter provider
`;
    expect(gitOkFilter.apply(detached, ctx)).toBe(detached);
  });

  it('is pure: same input twice gives the same output', () => {
    const raw = "Switched to branch 't0-code'\n";
    expect(gitOkFilter.apply(raw, ctx)).toBe(gitOkFilter.apply(raw, ctx));
  });
});
