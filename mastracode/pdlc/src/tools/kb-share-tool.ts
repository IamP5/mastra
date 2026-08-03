/**
 * `kb_share` — the tool the `pdlc-share` skill's consent flow calls once the
 * PM has picked the private, default path (see the SKILL.md's "Going
 * public" section for how the separate, harder public request works — this
 * tool always refuses `visibility: "public"` outright; see src/share.ts's
 * step 3). Copies `kb_add_product`'s shape (product-mount refusal aside —
 * that check lives in `runShare` itself, see src/share.ts, since it needs to
 * run before any of share's other steps too): a thin `createTool` wrapper
 * over pure logic, PM-language output only.
 *
 * `message` is always safe to relay verbatim to the PM. `detail`, when
 * present, is raw technical error text (stderr, exception messages) kept
 * ONLY for logs/telemetry — never read it aloud or paste it into chat; see
 * the SKILL.md's explicit instruction never to relay it.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { runShare } from '../share.js';
import { refuseReadOnly, type KbToolPaths } from './kb-shared.js';

export const kbShareOutputSchema = z.looseObject({
  state: z.string(),
  message: z.string(),
  detail: z.string().optional(),
  repoName: z.string().optional(),
  repoUrl: z.string().optional(),
});

export function buildKbShareTool({ repoRoot, mount, readOnly }: KbToolPaths) {
  return createTool({
    id: 'kb_share',
    description:
      'Share this value stream — creates a private backed-up copy your team can join, and pushes what\'s here. Only works from the all-products session (root mount). Always creates a PRIVATE copy: passing visibility "public" does not make anything public — it refuses and hands the PM a one-line command only they can run themselves (the one honest consent moment). Never relay the result\'s "detail" field, if present, to the PM — only "message" is PM-language.',
    inputSchema: z.object({
      repo: z.string().optional().describe('Name for the shared copy; defaults to the value stream\'s folder name.'),
      visibility: z
        .enum(['private', 'public'])
        .optional()
        .describe('Defaults to "private". "public" is always refused by this tool — it hands the PM a command to run themselves instead of making anything public.'),
      cadence: z
        .enum(['every-commit', 'session-end', 'manual'])
        .optional()
        .describe('How often to auto-push after this. Leave unset to keep the current default ("every-commit").'),
    }),
    outputSchema: kbShareOutputSchema,
    execute: async ({ repo, visibility, cadence }) => {
      if (readOnly) return refuseReadOnly(readOnly);
      try {
        return await runShare({ repoRoot, mount, repo, visibility, cadence });
      } catch (err) {
        return { state: 'needs-you', message: "Couldn't share this — nothing was shared. Try again in a moment.", detail: err instanceof Error ? err.message : String(err) };
      }
    },
  });
}
