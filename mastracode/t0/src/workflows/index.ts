/**
 * The three t0-code harness workflows, keyed by name for the t0_workflow tool.
 */
import { implementTicketsMeta, implementTicketsWorkflow } from './implement-tickets.js';
import { wayfinderGrillingMeta, wayfinderGrillingWorkflow } from './wayfinder-grilling.js';
import { wayfinderResearchMeta, wayfinderResearchWorkflow } from './wayfinder-research.js';

export { implementTicketsMeta, implementTicketsWorkflow } from './implement-tickets.js';
export { wayfinderGrillingMeta, wayfinderGrillingWorkflow } from './wayfinder-grilling.js';
export { wayfinderResearchMeta, wayfinderResearchWorkflow } from './wayfinder-research.js';
export {
  agentCall,
  configureT0Runner,
  parallelAgents,
  pipelineMap,
  resolveTierModel,
  setT0WorkflowProgressSink,
  wfLog,
  wfPhase,
  type AgentCallOptions,
  type Effort,
  type ModelTier,
  type T0RunnerConfig,
} from './runner.js';

export const T0_WORKFLOW_NAMES = ['implement-tickets', 'wayfinder-grilling', 'wayfinder-research'] as const;
export type T0WorkflowName = (typeof T0_WORKFLOW_NAMES)[number];

export const t0Workflows = {
  'implement-tickets': implementTicketsWorkflow,
  'wayfinder-grilling': wayfinderGrillingWorkflow,
  'wayfinder-research': wayfinderResearchWorkflow,
} as const;

export const t0WorkflowMetas = {
  'implement-tickets': implementTicketsMeta,
  'wayfinder-grilling': wayfinderGrillingMeta,
  'wayfinder-research': wayfinderResearchMeta,
} as const;
