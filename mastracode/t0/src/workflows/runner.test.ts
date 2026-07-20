import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  agentCall,
  configureT0Runner,
  parallelAgents,
  pipelineMap,
  resolveTierModel,
  setT0WorkflowProgressSink,
  wfLog,
  wfPhase,
} from './runner.js';

const restores: Array<() => void> = [];

afterEach(() => {
  while (restores.length) restores.pop()!();
  delete process.env.T0_MODEL_OPUS;
});

describe('resolveTierModel', () => {
  it('falls back to the bundled gateway defaults per tier', () => {
    expect(resolveTierModel('opus')).toBe('anthropic/claude-opus-4-7');
    expect(resolveTierModel('sonnet')).toBe('anthropic/claude-sonnet-4-6');
    expect(resolveTierModel('haiku')).toBe('anthropic/claude-haiku-4-5');
  });

  it('prefers the T0_MODEL_<TIER> env override over everything', () => {
    process.env.T0_MODEL_OPUS = 'openai/gpt-5';
    restores.push(configureT0Runner({ resolveModel: () => 'from-resolver' }));
    expect(resolveTierModel('opus')).toBe('openai/gpt-5');
    expect(resolveTierModel('sonnet')).toBe('from-resolver');
  });

  it('uses an injected resolveModel when no env override exists', () => {
    restores.push(configureT0Runner({ resolveModel: tier => `resolved/${tier}` }));
    expect(resolveTierModel('haiku')).toBe('resolved/haiku');
  });
});

describe('agentCall (jd agent() semantics)', () => {
  it('returns schema-validated output from the injected invoker', async () => {
    restores.push(configureT0Runner({ invokeAgent: async () => ({ green: true, tail: 'ok' }) }));
    const result = await agentCall('probe', {
      label: 'gate',
      modelTier: 'sonnet',
      schema: z.object({ green: z.boolean(), tail: z.string() }),
    });
    expect(result).toEqual({ green: true, tail: 'ok' });
  });

  it('returns null on invoker failure — never throws', async () => {
    restores.push(
      configureT0Runner({
        invokeAgent: async () => {
          throw new Error('provider exploded');
        },
      }),
    );
    await expect(
      agentCall('probe', { label: 'gate', modelTier: 'opus', schema: z.object({ green: z.boolean() }) }),
    ).resolves.toBeNull();
  });

  it('returns null when the output does not match the schema', async () => {
    restores.push(configureT0Runner({ invokeAgent: async () => ({ wrong: 'shape' }) }));
    await expect(
      agentCall('probe', { label: 'gate', modelTier: 'haiku', schema: z.object({ green: z.boolean() }) }),
    ).resolves.toBeNull();
  });

  it('returns the raw text when no schema is given', async () => {
    restores.push(configureT0Runner({ invokeAgent: async () => '#3 fix the thing' }));
    await expect(agentCall('list queue', { label: 'queue:dry', modelTier: 'sonnet' })).resolves.toBe(
      '#3 fix the thing',
    );
  });

  it('streams start/done progress with the call label to the installed sink', async () => {
    restores.push(configureT0Runner({ invokeAgent: async () => 'done' }));
    const messages: string[] = [];
    restores.push(setT0WorkflowProgressSink(m => messages.push(m)));
    await agentCall('x', { label: 'plan:#7', modelTier: 'opus', effort: 'low' });
    expect(messages[0]).toContain('[plan:#7] start');
    expect(messages[0]).toContain('opus');
    expect(messages.at(-1)).toContain('[plan:#7] done');
  });
});

describe('progress sink', () => {
  it('wfPhase/wfLog forward to the sink and uninstall stops forwarding', () => {
    const messages: string[] = [];
    const uninstall = setT0WorkflowProgressSink(m => messages.push(m));
    wfPhase('Baseline');
    wfLog('baseline green');
    uninstall();
    wfLog('after uninstall');
    expect(messages).toEqual(['── phase: Baseline', 'baseline green']);
  });

  it('a throwing sink never breaks the workflow', () => {
    restores.push(
      setT0WorkflowProgressSink(() => {
        throw new Error('sink broke');
      }),
    );
    expect(() => wfLog('still fine')).not.toThrow();
  });
});

describe('concurrency helpers', () => {
  it('parallelAgents is a positional barrier (nulls preserved)', async () => {
    const results = await parallelAgents<number | null>([async () => 1, async () => null, async () => 3]);
    expect(results).toEqual([1, null, 3]);
  });

  it('pipelineMap maps items concurrently preserving order', async () => {
    const results = await pipelineMap([3, 1, 2], async n => n * 10);
    expect(results).toEqual([30, 10, 20]);
  });
});
