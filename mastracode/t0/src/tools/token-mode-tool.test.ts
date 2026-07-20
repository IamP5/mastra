import { beforeEach, describe, expect, it } from 'vitest';

import { recordSaving, resetStats } from '../token-opt/stats.js';
import { tokenModeTool } from './token-mode-tool.js';

type ToolExecute = (
  input: { action: 'on' | 'ultra' | 'off' | 'status' },
  context?: unknown,
) => Promise<Record<string, unknown>>;

const execute = tokenModeTool.execute as unknown as ToolExecute;

function fakeToolContext(state: { tokenOptLevel?: 'off' | 'on' | 'ultra' }) {
  const setCalls: Array<Record<string, unknown>> = [];
  const context = {
    requestContext: new Map([
      [
        'controller',
        {
          getState: () => state,
          setState: async (updates: Record<string, unknown>) => {
            setCalls.push(updates);
            Object.assign(state, updates);
          },
        },
      ],
    ]),
  };
  return { context, setCalls };
}

describe('t0_token_mode tool', () => {
  beforeEach(() => {
    resetStats();
  });

  it('keeps the id the boot config keys on', () => {
    expect(tokenModeTool.id).toBe('t0_token_mode');
  });

  it('sets the level via controller state', async () => {
    const { context, setCalls } = fakeToolContext({ tokenOptLevel: 'off' });
    const result = await execute({ action: 'ultra' }, context);
    expect(setCalls).toEqual([{ tokenOptLevel: 'ultra' }]);
    expect(result.level).toBe('ultra');
    expect(String(result.note)).toContain('ultra');
  });

  it('reports status with inferred savings', async () => {
    recordSaving('cmd:git-status', 100, 40);
    const { context } = fakeToolContext({ tokenOptLevel: 'on' });
    const result = await execute({ action: 'status' }, context);
    expect(result.level).toBe('on');
    const savings = result.savings as Record<string, unknown>;
    expect(savings.basis).toBe('inferred (chars/4 estimate)');
    expect(savings.tokensSaved).toBe(60);
    expect((savings.byCategory as Record<string, unknown>)['cmd:git-status']).toBeDefined();
  });

  it('defaults status level to off without controller context', async () => {
    const result = await execute({ action: 'status' }, undefined);
    expect(result.level).toBe('off');
  });

  it('returns an error instead of throwing when setState is unavailable', async () => {
    const result = await execute({ action: 'on' }, undefined);
    expect(String(result.error)).toContain('controller context unavailable');
  });
});
