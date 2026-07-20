/**
 * The `t0_workflow` tool: runs one of the bundled t0-code harness workflows
 * (implement-tickets, wayfinder-grilling, wayfinder-research) to completion
 * and returns its terminal `{ signal, ... }` object. Phase / subagent progress
 * from the workflow runner is streamed to the TUI via `writeToolProgress`
 * while the run is in flight.
 */
import { writeToolProgress } from '@mastra/code-sdk/plugin';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import { setT0WorkflowProgressSink } from '../workflows/runner.js';
import { T0_WORKFLOW_NAMES, t0WorkflowMetas, t0Workflows } from '../workflows/index.js';

export { T0_WORKFLOW_NAMES };

function describeWorkflows(): string {
  return T0_WORKFLOW_NAMES.map(name => `- ${name}: ${t0WorkflowMetas[name].whenToUse}`).join('\n');
}

export const t0WorkflowTool = createTool({
  id: 't0_workflow',
  description: `Run a t0-code harness workflow to completion and return its terminal { signal, ... } result. Available workflows:\n${describeWorkflows()}\n\nPass workflow arguments via args (e.g. { map: 12 } for the wayfinder workflows; { spec, tickets, maxTickets, dryRun } for implement-tickets). Every workflow ends with a signal string the session must branch on — wayfinder-grilling additionally returns a checkpoint instruction and a ratification packet to present to the human.`,
  inputSchema: z.object({
    name: z.enum(T0_WORKFLOW_NAMES).describe('The workflow to run'),
    args: z.record(z.string(), z.unknown()).optional().describe('Input data forwarded to the workflow run'),
  }),
  outputSchema: z.looseObject({
    signal: z.string().optional(),
    error: z.string().optional(),
  }),
  execute: async (input, toolContext) => {
    const workflow = t0Workflows[input.name];

    // Forward runner progress (phase markers, per-subagent start/done lines)
    // to the TUI for the duration of this run. The sink is module-level: one
    // workflow runs at a time in a session, and the tool call owns the run.
    const uninstall = setT0WorkflowProgressSink(message => {
      void writeToolProgress(toolContext, { status: 'running', detail: message }).catch(() => {});
    });

    try {
      const run = await workflow.createRun();
      const result = await run.start({ inputData: (input.args ?? {}) as never });
      if (result.status === 'success') {
        return result.result;
      }
      if (result.status === 'failed') {
        return { error: `workflow ${input.name} failed: ${result.error?.message ?? String(result.error)}` };
      }
      return { error: `workflow ${input.name} ended with status "${result.status}" instead of completing` };
    } catch (error) {
      return { error: `workflow ${input.name} failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      uninstall();
    }
  },
});
