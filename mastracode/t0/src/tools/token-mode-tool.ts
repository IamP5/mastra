/**
 * The `t0_token_mode` tool: flips the token optimization mode level in
 * controller session state (`tokenOptLevel`) or reports the current level
 * plus accumulated savings. Savings are inferred chars/4 estimates — only
 * provider usage fields are verified counts.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { getStats } from '../token-opt/stats.js';
import type { TokenOptLevel } from '../token-opt/types.js';

const LEVEL_NOTES: Record<TokenOptLevel, string> = {
  off: 'token optimization off — tool outputs and replies are unmodified',
  on: 'token optimization on — tool outputs compressed on the wire, replies terse',
  ultra: 'token optimization ultra — aggressive wire compression, maximally terse replies',
};

/** The slice of the controller request context this tool depends on. */
interface ControllerContextSlice {
  getState?: () => { tokenOptLevel?: TokenOptLevel } | undefined;
  setState?: (updates: Record<string, unknown>) => Promise<void>;
}

function getControllerContext(toolContext: unknown): ControllerContextSlice | undefined {
  const ctx = toolContext as { requestContext?: { get: (key: string) => unknown } } | undefined;
  return ctx?.requestContext?.get('controller') as ControllerContextSlice | undefined;
}

export const tokenModeTool = createTool({
  id: 't0_token_mode',
  description:
    'Toggle or inspect the token optimization mode. Levels: "on" compresses shell tool outputs on the wire (session history keeps the originals) and makes replies terse; "ultra" compresses harder and ages stale tool output sooner; "off" disables it. "status" reports the current level plus accumulated savings — all savings figures are inferred (chars/4 estimate), not verified provider counts.',
  inputSchema: z.object({
    action: z.enum(['on', 'ultra', 'off', 'status']).describe('Level to set, or "status" to report'),
  }),
  outputSchema: z.looseObject({
    level: z.string().optional(),
    note: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async (input, toolContext) => {
    const controller = getControllerContext(toolContext);

    if (input.action === 'status') {
      const level = controller?.getState?.()?.tokenOptLevel ?? 'off';
      const stats = getStats();
      return {
        level,
        note: LEVEL_NOTES[level],
        savings: {
          basis: 'inferred (chars/4 estimate)',
          tokensBefore: stats.totalBefore,
          tokensAfter: stats.totalAfter,
          tokensSaved: stats.saved,
          byCategory: stats.byCategory,
        },
      };
    }

    if (!controller?.setState) {
      return { error: 'controller context unavailable — token mode unchanged' };
    }
    await controller.setState({ tokenOptLevel: input.action });
    return { level: input.action, note: LEVEL_NOTES[input.action] };
  },
});
