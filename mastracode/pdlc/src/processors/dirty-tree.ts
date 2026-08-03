/**
 * PdlcDirtyTreeProcessor — the cross-surface safety net for unsaved KB work
 * (issue 10 §1). Modeled on `TokenOptProcessor`
 * (mastracode/t0/src/token-opt/processor.ts): per user message, a cheap
 * `git status --porcelain` check; if the tree is dirty, one system-reminder
 * is appended nudging the agent to finish the transition and call
 * kb_commit. Read-only, no side effects — errors (not a git repo, git
 * missing, timeout) are swallowed and treated as a no-op so a hung or
 * missing git can never stall a user message.
 */
import { execFileSync } from 'node:child_process';

import type { ProcessInputStepArgs, ProcessInputStepResult, Processor } from '@mastra/core/processors';

const GIT_STATUS_TIMEOUT_MS = 2000;

export class PdlcDirtyTreeProcessor implements Processor<'pdlc-dirty-tree'> {
  readonly id = 'pdlc-dirty-tree' as const;

  constructor(private readonly repoRoot: string) {}

  private countDirty(): number {
    try {
      const out = execFileSync('git', ['status', '--porcelain'], {
        cwd: this.repoRoot,
        timeout: GIT_STATUS_TIMEOUT_MS,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return out.split('\n').filter((line) => line.trim() !== '').length;
    } catch {
      return 0;
    }
  }

  processInputStep(args: ProcessInputStepArgs): ProcessInputStepResult | void {
    const dirtyCount = this.countDirty();
    if (dirtyCount === 0) return;
    return {
      systemMessages: [
        ...args.systemMessages,
        {
          role: 'system',
          content: `KB has unsaved changes: ${dirtyCount} document${dirtyCount === 1 ? '' : 's'}. Finish the transition and call kb_commit.`,
        },
      ],
    };
  }
}
