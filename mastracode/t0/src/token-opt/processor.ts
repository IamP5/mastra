/**
 * TokenOptProcessor — the token optimization mode's agent hook.
 *
 * Input side (`processLLMRequest`): transiently rewrites the outgoing wire
 * prompt — per-command output filters on shell tool results, aging of stale
 * tool results, log dedupe for huge stale log-shaped outputs. Fresh tool
 * results are never touched by the lossy passes, and staleness advances in
 * coarse batches to stay friendly to provider prompt caches. The DB/TUI/
 * memory keep the originals; only this one model call sees the compressed
 * text.
 *
 * Output side (`processInputStep`): appends the terse-output ("caveman-speak")
 * system instruction so replies are compressed at the source.
 *
 * Level comes from controller session state (`tokenOptLevel`) via the request
 * context on every call — flipping the `t0_token_mode` tool takes effect on
 * the next step without restart. All savings are recorded as inferred chars/4
 * estimates.
 */
import type {
  ProcessInputStepArgs,
  ProcessInputStepResult,
  ProcessLLMRequestArgs,
  ProcessLLMRequestResult,
  Processor,
} from '@mastra/core/processors';

import { cavemanInstruction } from './caveman-instruction.js';
import { estimateTokens, neverWorse } from './estimate.js';
import { matchFilter, dedupeLogs, looksLikeLog } from './filters/index.js';
import { recordSaving } from './stats.js';
import type { FilterContext, TokenOptLevel } from './types.js';

type WirePrompt = ProcessLLMRequestArgs['prompt'];
type WireMessage = WirePrompt[number];
type ToolMessage = Extract<WireMessage, { role: 'tool' }>;
type ToolResultPart = ToolMessage['content'][number];
type ToolResultOutput = ToolResultPart['output'];

/** Minimal structural slice of AgentControllerRequestContext we depend on. */
interface ControllerContextSlice {
  getState?: () => { tokenOptLevel?: TokenOptLevel } | undefined;
}

/** Aging thresholds per level: results older than `turns` assistant turns and larger than `cap` tokens get trimmed. */
const AGING = {
  on: { turns: 3, cap: 1200 },
  ultra: { turns: 2, cap: 500 },
} as const;

const AGE_HEAD_LINES = 30;
const AGE_TAIL_LINES = 10;
/** Stale unmatched log-shaped outputs above this estimate get the log-dedupe fallback. */
const DEDUPE_THRESHOLD_TOKENS = 4000;
/**
 * Staleness advances in coarse batches of this many assistant turns. Provider
 * prompt caches miss from the first changed byte onward, so a per-step
 * rolling age boundary would mutate one interior message on EVERY step and
 * re-bill the whole tail at full input price. Batching keeps the boundary
 * byte-stable across a batch of steps (a result's age and the threshold grow
 * in lockstep), so interior rewrites happen at most once per batch.
 */
const AGING_BATCH_TURNS = 4;

/**
 * Extract the plain-text payload of a tool result, only for shapes we can
 * rebuild losslessly. Error shapes (`error-text`/`error-json`) are never
 * touched — filters must never mask failures.
 */
function extractText(output: ToolResultOutput): string | undefined {
  if (output.type === 'text') return output.value;
  if (output.type === 'json' && typeof output.value === 'string') return output.value;
  if (output.type === 'content' && output.value.length === 1) {
    const item = output.value[0];
    if (item?.type === 'text') return item.text;
  }
  return undefined;
}

/** Rebuild the tool result output with rewritten text, preserving its shape. */
function withText(output: ToolResultOutput, text: string): ToolResultOutput {
  if (output.type === 'text' || output.type === 'json') return { ...output, value: text };
  if (output.type === 'content') return { ...output, value: [{ type: 'text', text }] };
  return output;
}

/**
 * Head+tail truncation for stale tool output (keeps errors near the end
 * visible). Line-poor content (minified JSON, single-line blobs) falls back
 * to a character-based head+tail slice so the token cap holds regardless of
 * line shape.
 */
function ageOut(text: string, cap: number): string {
  const lines = text.split('\n');
  const omitted = lines.length - AGE_HEAD_LINES - AGE_TAIL_LINES;
  if (omitted > 1) {
    return [
      ...lines.slice(0, AGE_HEAD_LINES),
      `[t0 token-opt: trimmed ${omitted} lines of stale tool output]`,
      ...lines.slice(-AGE_TAIL_LINES),
    ].join('\n');
  }
  const headChars = cap * 3;
  const tailChars = cap;
  if (text.length <= headChars + tailChars) return text;
  const omittedChars = text.length - headChars - tailChars;
  return [
    text.slice(0, headChars),
    `[t0 token-opt: trimmed ${omittedChars} chars of stale tool output]`,
    text.slice(-tailChars),
  ].join('\n');
}

export class TokenOptProcessor implements Processor<'token-opt'> {
  readonly id = 'token-opt' as const;

  private readLevel(requestContext: ProcessLLMRequestArgs['requestContext']): TokenOptLevel {
    try {
      const controller = requestContext?.get('controller') as ControllerContextSlice | undefined;
      return controller?.getState?.()?.tokenOptLevel ?? 'off';
    } catch {
      return 'off';
    }
  }

  processInputStep(args: ProcessInputStepArgs): ProcessInputStepResult | void {
    const level = this.readLevel(args.requestContext);
    if (level === 'off') return;
    return {
      systemMessages: [...args.systemMessages, { role: 'system', content: cavemanInstruction(level) }],
    };
  }

  processLLMRequest(args: ProcessLLMRequestArgs): ProcessLLMRequestResult {
    const level = this.readLevel(args.requestContext);
    if (level === 'off') return;
    const filterContext: FilterContext = { level };
    const aging = AGING[level];

    // Index assistant tool-call parts by id so tool results can be traced
    // back to the command that produced them.
    const callsById = new Map<string, { toolName: string; input: unknown }>();
    for (const message of args.prompt) {
      if (message.role !== 'assistant') continue;
      for (const part of message.content) {
        if (part.type === 'tool-call') callsById.set(part.toolCallId, { toolName: part.toolName, input: part.input });
      }
    }

    // Assistant turns after each message index (age of tool results).
    const assistantAfter: number[] = new Array<number>(args.prompt.length);
    let seen = 0;
    for (let i = args.prompt.length - 1; i >= 0; i--) {
      assistantAfter[i] = seen;
      if (args.prompt[i]?.role === 'assistant') seen += 1;
    }
    // Batched staleness threshold: as the conversation grows one assistant
    // turn per step, both a result's age and this threshold advance together
    // within a batch, so the set of stale messages (and their rewritten
    // bytes) only changes at batch boundaries — see AGING_BATCH_TURNS.
    const staleAfterTurns = aging.turns + (seen % AGING_BATCH_TURNS);

    let changed = false;
    const newPrompt: WirePrompt = args.prompt.map((message, index) => {
      if (message.role !== 'tool') return message;
      let messageChanged = false;
      const content = message.content.map(part => {
        if (part.type !== 'tool-result') return part;
        const original = extractText(part.output);
        if (original === undefined || original.length === 0) return part;
        let text = original;

        // 1. Per-command output filter (shell tool results only).
        const call = callsById.get(part.toolCallId);
        const command =
          call && part.toolName.includes('execute_command') && typeof (call.input as { command?: unknown })?.command === 'string'
            ? ((call.input as { command: string }).command)
            : undefined;
        const filter = command !== undefined ? matchFilter(command) : undefined;
        if (filter) {
          const filtered = neverWorse(text, filter.apply(text, filterContext));
          if (filtered !== text) {
            recordSaving(`cmd:${filter.id}`, estimateTokens(text), estimateTokens(filtered));
            text = filtered;
          }
        }

        // Fresh results (within the batched turn window) are NEVER rewritten
        // by the lossy passes below — the model must always see the content
        // it just requested.
        const age = assistantAfter[index] ?? 0;
        const stale = age > staleAfterTurns;

        // 2. Fallback for huge stale unmatched outputs that are genuinely
        // log-shaped: dedupe to a severity summary (keeps error/warn lines).
        // Runs before aging so log errors survive instead of being head+tail
        // truncated away.
        if (!filter && stale && estimateTokens(text) > DEDUPE_THRESHOLD_TOKENS && looksLikeLog(text)) {
          const deduped = neverWorse(text, dedupeLogs(text));
          if (deduped !== text) {
            recordSaving('dedupe', estimateTokens(text), estimateTokens(deduped));
            text = deduped;
          }
        }

        // 3. Aging: stale + still big → head+tail truncation.
        if (stale && estimateTokens(text) > aging.cap) {
          const aged = neverWorse(text, ageOut(text, aging.cap));
          if (aged !== text) {
            recordSaving('aging', estimateTokens(text), estimateTokens(aged));
            text = aged;
          }
        }

        if (text === original) return part;
        messageChanged = true;
        return { ...part, output: withText(part.output, text) };
      });
      if (!messageChanged) return message;
      changed = true;
      return { ...message, content };
    });

    return changed ? { prompt: newPrompt } : undefined;
  }
}
