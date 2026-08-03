/**
 * `kb_status` — reports whether the knowledge base has unsaved or unshared
 * work, in PM vocabulary (*saved / shared / needs you*; issue 10 §7). A thin
 * wrapper over `pdlc-sync.mjs status`; see kb-shared.ts for the subprocess
 * plumbing shared with kb_commit.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { findingsToPmLines, runSync, scopeArg, type Finding, type KbToolPaths } from './kb-shared.js';

export const kbStatusOutputSchema = z.looseObject({
  state: z.string(),
  message: z.string(),
  details: z.array(z.string()).optional(),
});

export function translateStatus(result: Record<string, unknown>): { state: string; message: string; details?: string[] } {
  if (result.ok === false && typeof result.error === 'string') {
    return { state: 'needs-you', message: `Couldn't check on your work: ${result.error}` };
  }
  const dirty = Boolean(result.dirty);
  const check = result.check;
  const cached = result.cached as Record<string, unknown> | null | undefined;

  if (check === 'red') {
    const details = findingsToPmLines((result.findings as Finding[] | undefined) ?? undefined);
    return { state: 'needs-you', message: 'One document needs your attention before it can be saved.', details };
  }
  if (dirty) {
    return { state: 'needs-you', message: 'You have unsaved changes. Finish the transition and call kb_commit.' };
  }
  if (cached?.state === 'offline') {
    return { state: 'offline', message: 'Offline — your changes will share automatically once you are back online.' };
  }
  if (cached?.state === 'sync-blocked') {
    return { state: 'sync-blocked', message: 'Your work is saved, but sharing is blocked right now.' };
  }
  if (cached?.state === 'local-only') {
    return { state: 'ok', message: 'Saved locally.' };
  }
  return { state: 'ok', message: 'Up to date with your team.' };
}

export function buildKbStatusTool({ repoRoot, mount }: KbToolPaths) {
  const scope = scopeArg(repoRoot, mount);

  return createTool({
    id: 'kb_status',
    description:
      "Check whether the knowledge base has unsaved or unshared changes. Call this first in every session before making changes — it tells you if there's a transition in progress you need to finish, or work waiting to share with the team.",
    inputSchema: z.object({}),
    outputSchema: kbStatusOutputSchema,
    execute: async () => {
      try {
        const result = runSync(repoRoot, ['status', '--json', '--scope', scope]);
        return translateStatus(result);
      } catch (err) {
        return { state: 'needs-you', message: `Couldn't check on your work: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  });
}
