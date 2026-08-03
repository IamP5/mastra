/**
 * `kb_share` — the tool the `pdlc-share` skill's consent flow calls once the
 * PM has chosen private-vs-public and (for private) accepted the default or
 * (for public) typed the exact repo name themselves. Copies `kb_add_product`'s
 * shape (product-mount refusal aside — that check lives in `runShare` itself,
 * see src/share.ts, since it needs to run before any of share's other steps
 * too): a thin `createTool` wrapper over pure logic, PM-language output only.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { runShare } from '../share.js';
import type { KbToolPaths } from './kb-shared.js';

export const kbShareOutputSchema = z.looseObject({
  state: z.string(),
  message: z.string(),
  repoName: z.string().optional(),
  repoUrl: z.string().optional(),
});

export function buildKbShareTool({ repoRoot, mount }: KbToolPaths) {
  return createTool({
    id: 'kb_share',
    description:
      'Share this value stream — creates a private (by default) backed-up copy your team can join, and pushes what\'s here. Only works from the all-products session (root mount). To make it public instead of private, pass visibility "public" AND confirmedRepoName set to exactly what the PM typed themselves in chat (never invent or guess this value) — anything else refuses without making anything public.',
    inputSchema: z.object({
      repo: z.string().optional().describe('Name for the shared copy; defaults to the value stream\'s folder name.'),
      visibility: z.enum(['private', 'public']).optional().describe('Defaults to "private". "public" additionally requires confirmedRepoName.'),
      confirmedRepoName: z
        .string()
        .optional()
        .describe('Only used when visibility is "public": must be exactly what the PM typed in chat as "owner/repo" — never inferred or guessed.'),
      cadence: z
        .enum(['every-commit', 'session-end', 'manual'])
        .optional()
        .describe('How often to auto-push after this. Leave unset to keep the current default ("every-commit").'),
    }),
    outputSchema: kbShareOutputSchema,
    execute: async ({ repo, visibility, confirmedRepoName, cadence }) => {
      try {
        return await runShare({ repoRoot, mount, repo, visibility, confirmedRepoName, cadence });
      } catch (err) {
        return { state: 'needs-you', message: `Couldn't share this: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  });
}
