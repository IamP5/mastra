import { afterEach, describe, expect, it } from 'vitest';

import { configureT0Runner } from '../workflows/runner.js';
import { t0WorkflowTool, T0_WORKFLOW_NAMES } from './workflow-tool.js';

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()!();
});

type ToolExecute = (
  input: { name: (typeof T0_WORKFLOW_NAMES)[number]; args?: Record<string, unknown> },
  context?: unknown,
) => Promise<Record<string, unknown>>;

const execute = t0WorkflowTool.execute as unknown as ToolExecute;

describe('t0_workflow tool', () => {
  it('keeps the id the boot config keys on', () => {
    expect(t0WorkflowTool.id).toBe('t0_workflow');
  });

  it('runs a workflow and returns its terminal { signal } result', async () => {
    restores.push(
      configureT0Runner({
        invokeAgent: async (_prompt, options) => {
          if (options.label === 'frontier') return { tickets: [] };
          throw new Error(`unexpected label ${options.label}`);
        },
      }),
    );
    const result = await execute({ name: 'wayfinder-grilling', args: { map: 12 } });
    expect(result).toEqual({ signal: 'NO GRILLING TICKETS', recommendations: [] });
  });

  it('maps a workflow failure (e.g. missing required args) to an { error } result', async () => {
    restores.push(
      configureT0Runner({
        invokeAgent: async () => {
          throw new Error('should never be reached');
        },
      }),
    );
    const result = await execute({ name: 'wayfinder-research' });
    expect(result.error).toMatch(/wayfinder-research failed/);
    expect(result.error).toMatch(/map/);
  });
});
