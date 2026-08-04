/**
 * `kb_commit` — the transaction boundary (issue 10 §2). Shells to
 * `pdlc-sync.mjs commit`, which runs the okf-check gate in-process and
 * derives the full commit message; this tool never derives grammar itself
 * and never lands a commit outside that subprocess. Translates the typed
 * JSON result into PM vocabulary (*saved / shared / needs you*).
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import {
  findHitlResolutionsInChangeSet,
  findingsToPmLines,
  hitlCapRefusal,
  pmSafeError,
  refuseReadOnly,
  runSync,
  scopeArg,
  type Finding,
  type KbToolPaths,
} from './kb-shared.js';

export const kbCommitOutputSchema = z.looseObject({
  state: z.string(),
  message: z.string(),
  details: z.array(z.string()).optional(),
});

export function translateCommit(
  result: Record<string, unknown>,
  repoRoot?: string,
): { state: string; message: string; details?: string[] } {
  if (result.ok === false && typeof result.error === 'string') {
    return pmSafeError(result.error, 'save your work', repoRoot);
  }
  if (result.state === 'noop') {
    return { state: 'ok', message: 'Nothing to save — no changes were made.' };
  }
  if (result.state === 'refused') {
    return { state: 'needs-you', message: String(result.reason ?? 'Some of your changes are outside what this session can save.') };
  }
  if (result.state === 'needs-you') {
    const details = findingsToPmLines((result.findings as Finding[] | undefined) ?? undefined);
    return { state: 'needs-you', message: 'This needs your attention before it can be saved.', details };
  }
  if (result.state === 'needs-intent') {
    const candidates = (result.candidates as { type: string; id: string }[] | undefined) ?? [];
    const details = candidates.map((c) => `${c.type} ${c.id}`);
    return {
      state: 'needs-you',
      message: 'Looks like two things changed at once — which one should be saved first?',
      details,
    };
  }
  if (result.state === 'ok') {
    const pushed = Boolean(result.pushed);
    return {
      state: 'ok',
      message: pushed ? 'Saved and shared with your team.' : 'Saved locally — it will share automatically.',
    };
  }
  return { state: 'needs-you', message: 'Something unexpected happened while saving.' };
}

export function buildKbCommitTool({ repoRoot, mount, readOnly }: KbToolPaths) {
  const scope = scopeArg(repoRoot, mount);
  // Per-process session state (SKILL.md "One HITL question per session"):
  // this closure lives for the app process's lifetime, which is the unit the
  // skill's session-open protocol means by "session". Flips true only once a
  // commit that actually landed an HITL question resolution succeeds — a
  // resolution that gets refused for an unrelated reason (red gate, ready
  // edge, etc.) was never landed, so it must not consume the cap.
  let hitlResolvedThisSession = false;

  return createTool({
    id: 'kb_commit',
    description:
      'Save a finished transition to the knowledge base. This is the only way to save changes — it checks that everything is conformant, derives the save message automatically, and shares it with the team when possible. If two unrelated things changed at once, pass `intent` ("verb:type:id", e.g. "resolve:Discovery:discovery") to say which one to save first. `type` must match the changed document\'s frontmatter `type:` exactly, case-sensitively (e.g. "Discovery", not "discovery"); `id` is the entry file\'s basename minus ".md" — for a Discovery this is always the literal word "discovery", never its slug.',
    inputSchema: z.object({
      intent: z
        .string()
        .optional()
        .describe(
          'Disambiguates which changed document is the primary transition when more than one status flip is staged. Format: "verb:type:id" — `type` matches the doc\'s frontmatter `type:` case-sensitively, and `id` is the file basename (e.g. a Discovery\'s id is always "discovery").',
        ),
    }),
    outputSchema: kbCommitOutputSchema,
    execute: async ({ intent }) => {
      if (readOnly) return refuseReadOnly(readOnly);
      try {
        const hitlResolutions = findHitlResolutionsInChangeSet(repoRoot);
        if (hitlResolutions.length > 0 && hitlResolvedThisSession) {
          // Refuse before ever delegating to cmdCommit — the tree/HEAD stay
          // exactly as they are, same as the existing gates (dirty-outside-
          // mount, ready-edge) that refuse ahead of any git mutation.
          return hitlCapRefusal();
        }
        const args = ['commit', '--json', '--scope', scope];
        if (intent) args.push('--intent', intent);
        const result = runSync(repoRoot, args);
        if (result.state === 'ok' && hitlResolutions.length > 0) {
          hitlResolvedThisSession = true;
        }
        return translateCommit(result, repoRoot);
      } catch (err) {
        return pmSafeError(err instanceof Error ? err.message : String(err), 'save your work', repoRoot);
      }
    },
  });
}
