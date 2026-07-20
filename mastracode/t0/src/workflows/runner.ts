/**
 * Workflow runner: the `agentCall` helper that t0-code workflow steps use to
 * spawn one focused subagent per stage, preserving the jd-harness `agent()`
 * semantics:
 *
 * - one prompt per call, structured output validated against a zod schema
 * - NULL ON FAILURE: an agent error, an aborted run, or schema-invalid output
 *   returns `null` — it never throws. Every call site null-checks and branches
 *   (skip / escalate / synthetic red), so a dead subagent can never look like
 *   a clean verdict.
 * - model tiers (`opus` = judgment/code, `sonnet` = exploration/mechanical-ish,
 *   `haiku` = single mechanical commands) resolved per call
 * - `parallel([...thunks])` fan-out barrier and `pipeline(items, fn)`
 *   per-item concurrent map
 * - `phase(name)` / `log(msg)` progress reporting, forwarded to whatever sink
 *   the invoking tool installed (the t0_workflow tool streams these to the TUI
 *   via `writeToolProgress`).
 */
import { createCodingAgent } from '@mastra/core/coding-agent';
import type { MastraModelConfig } from '@mastra/core/llm';
import type { z } from 'zod';

/** Model tiers mirroring the jd harness delegation table. */
export type ModelTier = 'opus' | 'sonnet' | 'haiku';

/**
 * Reasoning-effort hint carried over from the jd `agent()` options. Advisory:
 * kept for call-site parity (mechanical steps pass `low`), threaded into the
 * subagent label for observability, but not currently mapped to a provider
 * parameter.
 */
export type Effort = 'low' | 'medium' | 'high';

/**
 * Default gateway model ids per tier. Overridable per tier via the
 * `T0_MODEL_OPUS` / `T0_MODEL_SONNET` / `T0_MODEL_HAIKU` env vars or a
 * `resolveModel` function injected at boot via `configureT0Runner`.
 */
const DEFAULT_TIER_MODELS: Record<ModelTier, string> = {
  opus: 'anthropic/claude-opus-4-7',
  sonnet: 'anthropic/claude-sonnet-4-6',
  haiku: 'anthropic/claude-haiku-4-5',
};

const ENV_TIER_OVERRIDES: Record<ModelTier, string> = {
  opus: 'T0_MODEL_OPUS',
  sonnet: 'T0_MODEL_SONNET',
  haiku: 'T0_MODEL_HAIKU',
};

/** Default agentic-loop step cap per subagent call (env: T0_AGENT_MAX_STEPS). */
const DEFAULT_MAX_STEPS = 120;

export interface AgentCallOptions {
  /** Short progress label, e.g. `plan:#12` — shown in streamed progress. */
  label: string;
  /** Model tier for this stage. */
  modelTier: ModelTier;
  /** Advisory reasoning-effort hint (see {@link Effort}). */
  effort?: Effort;
  /** Override the agentic step cap for this call. */
  maxSteps?: number;
}

/**
 * Test/boot seam. `invokeAgent` replaces the real subagent execution entirely
 * (unit tests script responses per label); `resolveModel` lets the boot wire
 * tier resolution through the SDK's model seam instead of plain gateway ids.
 */
export interface T0RunnerConfig {
  resolveModel?: (tier: ModelTier) => MastraModelConfig;
  invokeAgent?: (prompt: string, options: AgentCallOptions & { schema?: z.ZodType<unknown> }) => Promise<unknown>;
  maxSteps?: number;
  /** Workspace root for spawned subagents. Defaults to process.cwd(). */
  basePath?: string;
}

let runnerConfig: T0RunnerConfig = {};

/** Merge runner configuration (boot wiring or tests). Returns a restore fn. */
export function configureT0Runner(config: T0RunnerConfig): () => void {
  const previous = runnerConfig;
  runnerConfig = { ...runnerConfig, ...config };
  return () => {
    runnerConfig = previous;
  };
}

/** Default gateway model id for a tier (used by boot wiring to feed the SDK's model resolver). */
export function defaultTierModelId(tier: ModelTier): string {
  return DEFAULT_TIER_MODELS[tier];
}

/**
 * Resolve the model for a tier: env override → injected resolver → default id.
 * An env override returns the raw id string (resolved by the model router with
 * env API keys); the injected resolver may return a fully-authed model
 * instance (e.g. the SDK's OAuth-aware `resolveModel`).
 */
export function resolveTierModel(tier: ModelTier): MastraModelConfig {
  const envOverride = process.env[ENV_TIER_OVERRIDES[tier]]?.trim();
  if (envOverride) return envOverride;
  if (runnerConfig.resolveModel) return runnerConfig.resolveModel(tier);
  return DEFAULT_TIER_MODELS[tier];
}

// ---------------------------------------------------------------------------
// Progress sink — phase()/log() equivalents
// ---------------------------------------------------------------------------

type ProgressSink = (message: string) => void;

let progressSink: ProgressSink | undefined;

/**
 * Install the progress sink for the duration of a workflow run (the
 * t0_workflow tool forwards messages to the TUI). Returns an uninstall fn.
 * Module-level by design: one TUI process runs one workflow at a time.
 */
export function setT0WorkflowProgressSink(sink: ProgressSink): () => void {
  progressSink = sink;
  return () => {
    if (progressSink === sink) progressSink = undefined;
  };
}

/** jd `log(msg)` equivalent. */
export function wfLog(message: string): void {
  try {
    progressSink?.(message);
  } catch {
    // progress must never break the workflow
  }
}

/** jd `phase(name)` equivalent — progress marker matching the workflow's phases. */
export function wfPhase(name: string): void {
  wfLog(`── phase: ${name}`);
}

// ---------------------------------------------------------------------------
// agentCall
// ---------------------------------------------------------------------------

const SUBAGENT_INSTRUCTIONS = `You are a t0-code workflow subagent executing ONE focused stage of an autonomous engineering workflow, unattended.
- Work inside the current repository (your working directory). Use your workspace tools: run shell commands (git, gh, the repo's package scripts, curl) and read/write files exactly as the task brief allows.
- The task brief defines your scope, your permissions, and the shape of your answer. Follow it verbatim — especially any rule about which files you may touch and which git/tracker commands you may run.
- When a structured answer is requested, your final answer must satisfy the requested schema; put everything the caller needs into it (the caller sees nothing else).
- Never ask questions. When the brief cannot be satisfied, say so through the schema's escalation/failure fields rather than guessing.`;

function sanitizeId(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Run one subagent to completion and return its schema-validated structured
 * output, or the raw final text when no schema is given. Returns `null` on ANY
 * failure (agent error, empty output, schema-invalid output) — jd `agent()`
 * semantics; callers null-check.
 */
export async function agentCall(prompt: string, options: AgentCallOptions & { schema?: undefined }): Promise<string | null>;
export async function agentCall<T>(prompt: string, options: AgentCallOptions & { schema: z.ZodType<T> }): Promise<T | null>;
export async function agentCall<T>(
  prompt: string,
  options: AgentCallOptions & { schema?: z.ZodType<T> },
): Promise<T | string | null> {
  const { label, schema, modelTier } = options;
  wfLog(`[${label}] start (${modelTier}${options.effort ? `, effort ${options.effort}` : ''})`);
  try {
    let raw: unknown;
    if (runnerConfig.invokeAgent) {
      raw = await runnerConfig.invokeAgent(prompt, options);
    } else {
      raw = await runRealAgent(prompt, options);
    }
    if (raw === null || raw === undefined) {
      wfLog(`[${label}] failed — agent returned nothing`);
      return null;
    }
    if (!schema) {
      wfLog(`[${label}] done`);
      return typeof raw === 'string' ? raw : JSON.stringify(raw);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      wfLog(`[${label}] failed — output did not match schema`);
      return null;
    }
    wfLog(`[${label}] done`);
    return parsed.data;
  } catch (error) {
    wfLog(`[${label}] failed — ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

async function runRealAgent(
  prompt: string,
  options: AgentCallOptions & { schema?: z.ZodType<unknown> },
): Promise<unknown> {
  const model = resolveTierModel(options.modelTier);
  const maxSteps =
    options.maxSteps ??
    runnerConfig.maxSteps ??
    (Number.parseInt(process.env.T0_AGENT_MAX_STEPS ?? '', 10) || DEFAULT_MAX_STEPS);

  const agent = createCodingAgent({
    id: `t0-wf-${sanitizeId(options.label)}`,
    name: `t0 workflow subagent (${options.label})`,
    model,
    instructions: SUBAGENT_INSTRUCTIONS,
    tools: {},
    ...(runnerConfig.basePath ? { basePath: runnerConfig.basePath } : {}),
  });

  if (options.schema) {
    const result = await agent.generate(prompt, {
      structuredOutput: { schema: options.schema },
      maxSteps,
    });
    return await result.object;
  }
  const result = await agent.generate(prompt, { maxSteps });
  return await result.text;
}

// ---------------------------------------------------------------------------
// Concurrency helpers — jd `parallel` / `pipeline`
// ---------------------------------------------------------------------------

/**
 * jd `parallel([...thunks])`: fan-out barrier returning the positional results
 * array. Thunks built on `agentCall` never reject, so entries are the results
 * (possibly `null`) in input order.
 */
export async function parallelAgents<T>(thunks: Array<() => Promise<T>>): Promise<T[]> {
  return Promise.all(thunks.map(thunk => thunk()));
}

/** jd `pipeline(items, fn)`: per-item concurrent map preserving order. */
export async function pipelineMap<TItem, TOut>(
  items: TItem[],
  fn: (item: TItem) => TOut | Promise<TOut>,
): Promise<TOut[]> {
  return Promise.all(items.map(item => Promise.resolve(fn(item))));
}
