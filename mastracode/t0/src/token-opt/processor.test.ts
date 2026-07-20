import { beforeEach, describe, expect, it } from 'vitest';

import type { ProcessInputStepArgs, ProcessLLMRequestArgs } from '@mastra/core/processors';
import { TokenOptProcessor } from './processor.js';
import { getStats, resetStats } from './stats.js';
import type { TokenOptLevel } from './types.js';

type WirePrompt = ProcessLLMRequestArgs['prompt'];

function fakeRequestContext(level: TokenOptLevel): ProcessLLMRequestArgs['requestContext'] {
  return new Map([['controller', { getState: () => ({ tokenOptLevel: level }) }]]) as never;
}

function llmArgs(prompt: WirePrompt, level: TokenOptLevel): ProcessLLMRequestArgs {
  return {
    prompt,
    requestContext: fakeRequestContext(level),
    stepNumber: 0,
    steps: [],
    state: {},
    retryCount: 0,
    abort: (() => {
      throw new Error('abort');
    }) as never,
    model: {} as never,
  };
}

function shellExchange(command: string, output: string, trailingAssistantTurns = 0): WirePrompt {
  const prompt: WirePrompt = [
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'call-1', toolName: 'mastra_workspace_execute_command', input: { command } },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'mastra_workspace_execute_command',
          output: { type: 'text', value: output },
        },
      ],
    },
  ];
  for (let i = 0; i < trailingAssistantTurns; i++) {
    prompt.push({ role: 'assistant', content: [{ type: 'text', text: `turn ${i}` }] });
  }
  return prompt;
}

const GIT_STATUS_OUTPUT = [
  'On branch main',
  "Your branch is up to date with 'origin/main'.",
  '',
  'Changes not staged for commit:',
  '  (use "git add <file>..." to update what will be committed)',
  '  (use "git restore <file>..." to discard changes in working directory)',
  '\tmodified:   src/index.ts',
  '\tdeleted:    src/old.ts',
  '',
  'Untracked files:',
  '  (use "git add <file>..." to include in what will be committed)',
  '\tsrc/new.ts',
  '',
  'no changes added to commit (use "git add" and/or "git commit -a")',
].join('\n');

describe('TokenOptProcessor', () => {
  beforeEach(() => {
    resetStats();
  });

  describe('processLLMRequest', () => {
    it('returns void when the level is off', () => {
      const processor = new TokenOptProcessor();
      const result = processor.processLLMRequest(llmArgs(shellExchange('git status', GIT_STATUS_OUTPUT), 'off'));
      expect(result).toBeUndefined();
    });

    it('compresses a git-status shell result when on', () => {
      const processor = new TokenOptProcessor();
      const prompt = shellExchange('git status', GIT_STATUS_OUTPUT);
      const result = processor.processLLMRequest(llmArgs(prompt, 'on'));
      expect(result?.prompt).toBeDefined();
      const toolMessage = result!.prompt!.find(m => m.role === 'tool');
      const part = toolMessage!.content[0]!;
      const output = (part as { output: { type: string; value: string } }).output;
      expect(output.type).toBe('text');
      expect(output.value).toContain('M src/index.ts');
      expect(output.value).toContain('D src/old.ts');
      expect(output.value).not.toContain('(use "git');
      expect(output.value.length).toBeLessThan(GIT_STATUS_OUTPUT.length);
    });

    it('records inferred savings per rewritten part', () => {
      const processor = new TokenOptProcessor();
      processor.processLLMRequest(llmArgs(shellExchange('git status', GIT_STATUS_OUTPUT), 'on'));
      const stats = getStats();
      expect(stats.byCategory['cmd:git-status']?.count).toBe(1);
      expect(stats.saved).toBeGreaterThan(0);
    });

    it('leaves fresh small results untouched (returns void)', () => {
      const processor = new TokenOptProcessor();
      const prompt = shellExchange('cat notes.txt', 'small output');
      const result = processor.processLLMRequest(llmArgs(prompt, 'on'));
      expect(result).toBeUndefined();
    });

    it('ages out stale big results but never fresh ones', () => {
      const processor = new TokenOptProcessor();
      const bigOutput = Array.from({ length: 300 }, (_, i) => `line ${i} with some padding text here`).join('\n');

      const fresh = processor.processLLMRequest(llmArgs(shellExchange('cat big.txt', bigOutput, 2), 'on'));
      expect(fresh).toBeUndefined();

      const stale = processor.processLLMRequest(llmArgs(shellExchange('cat big.txt', bigOutput, 7), 'on'));
      expect(stale?.prompt).toBeDefined();
      const toolMessage = stale!.prompt!.find(m => m.role === 'tool');
      const output = (toolMessage!.content[0] as { output: { value: string } }).output;
      expect(output.value).toContain('trimmed');
      expect(output.value).toContain('stale tool output');
      expect(output.value.split('\n').length).toBeLessThan(50);
      expect(getStats().byCategory['aging']?.count).toBe(1);
    });

    it('ultra ages sooner than on', () => {
      const processor = new TokenOptProcessor();
      const bigOutput = Array.from({ length: 300 }, (_, i) => `line ${i} with some padding text here`).join('\n');
      const prompt = shellExchange('cat big.txt', bigOutput, 3);

      expect(processor.processLLMRequest(llmArgs(prompt, 'on'))).toBeUndefined();
      expect(processor.processLLMRequest(llmArgs(prompt, 'ultra'))?.prompt).toBeDefined();
    });

    it('dedupes huge STALE unmatched log-shaped output', () => {
      const processor = new TokenOptProcessor();
      const logs = Array.from(
        { length: 400 },
        (_, i) => `2026-07-19T10:00:${String(i % 60).padStart(2, '0')} ERROR connection refused to host-${i} on port 5432`,
      ).join('\n');
      const result = processor.processLLMRequest(llmArgs(shellExchange('some-daemon --verbose', logs, 7), 'on'));
      expect(result?.prompt).toBeDefined();
      const toolMessage = result!.prompt!.find(m => m.role === 'tool');
      const output = (toolMessage!.content[0] as { output: { value: string } }).output;
      expect(output.value).toContain('Log summary:');
      expect(getStats().byCategory['dedupe']?.count).toBe(1);
    });

    it('never rewrites fresh huge unmatched non-log results (e.g. a file view)', () => {
      const processor = new TokenOptProcessor();
      const source = Array.from(
        { length: 450 },
        (_, i) => `export const generatedValue${i} = computeSomething(${i}) + ' fairly long line of source';`,
      ).join('\n');
      expect(processor.processLLMRequest(llmArgs(shellExchange('./generate-report.sh', source), 'on'))).toBeUndefined();
    });

    it('never rewrites fresh huge MCP content-shaped results', () => {
      const processor = new TokenOptProcessor();
      const payload = Array.from({ length: 500 }, (_, i) => `{"row":${i},"name":"item-${i}","status":"open","assignee":"someone"},`).join('\n');
      const prompt: WirePrompt = [
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call-mcp',
              toolName: 'mcp_github_list_issues',
              output: { type: 'content', value: [{ type: 'text', text: payload }] },
            },
          ],
        },
      ];
      expect(processor.processLLMRequest(llmArgs(prompt, 'on'))).toBeUndefined();
    });

    it('ages stale non-log output head+tail instead of collapsing it to a log summary', () => {
      const processor = new TokenOptProcessor();
      const source = Array.from(
        { length: 450 },
        (_, i) => `export const generatedValue${i} = computeSomething(${i}) + ' fairly long line of source';`,
      ).join('\n');
      const result = processor.processLLMRequest(llmArgs(shellExchange('./generate-report.sh', source, 7), 'on'));
      expect(result?.prompt).toBeDefined();
      const toolMessage = result!.prompt!.find(m => m.role === 'tool');
      const output = (toolMessage!.content[0] as { output: { value: string } }).output;
      expect(output.value).not.toContain('Log summary:');
      expect(output.value).toContain('lines of stale tool output');
      expect(output.value).toContain('export const generatedValue0');
      expect(getStats().byCategory['dedupe']).toBeUndefined();
    });

    it('char-trims stale line-poor output that exceeds the token cap', () => {
      const processor = new TokenOptProcessor();
      const minified = `{"data":[${Array.from({ length: 900 }, (_, i) => `"v${i}"`).join(',')}]}`;
      expect(minified.includes('\n')).toBe(false);
      expect(minified.length).toBeGreaterThan(500 * 4);
      const result = processor.processLLMRequest(llmArgs(shellExchange('curl -s https://api.example.com/data', minified, 10), 'ultra'));
      expect(result?.prompt).toBeDefined();
      const toolMessage = result!.prompt!.find(m => m.role === 'tool');
      const output = (toolMessage!.content[0] as { output: { value: string } }).output;
      expect(output.value).toContain('chars of stale tool output');
      expect(output.value.length).toBeLessThan(minified.length);
      expect(output.value.startsWith('{"data":[')).toBe(true);
    });

    it('advances the aging boundary in coarse batches (prompt-cache stability)', () => {
      const processor = new TokenOptProcessor();
      const bigOutput = Array.from({ length: 300 }, (_, i) => `line ${i} with some padding text here`).join('\n');
      const agedAt = (turns: number) =>
        processor.processLLMRequest(llmArgs(shellExchange('cat big.txt', bigOutput, turns), 'on')) !== undefined;
      // Inside the batch window nothing is rewritten yet...
      expect([4, 5, 6].map(agedAt)).toEqual([false, false, false]);
      // ...then the whole batch ages at once and stays aged.
      expect([7, 8, 9, 10].map(agedAt)).toEqual([true, true, true, true]);
    });

    it('never mutates the input prompt', () => {
      const processor = new TokenOptProcessor();
      const prompt = shellExchange('git status', GIT_STATUS_OUTPUT);
      const snapshot = JSON.parse(JSON.stringify(prompt)) as unknown;
      processor.processLLMRequest(llmArgs(prompt, 'on'));
      expect(prompt).toEqual(snapshot);
    });

    it('leaves error-shaped tool outputs untouched', () => {
      const processor = new TokenOptProcessor();
      const prompt: WirePrompt = [
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call-err',
              toolName: 'mastra_workspace_execute_command',
              output: { type: 'error-text', value: 'fatal: something exploded\n'.repeat(200) },
            },
          ],
        },
      ];
      expect(processor.processLLMRequest(llmArgs(prompt, 'ultra'))).toBeUndefined();
    });
  });

  describe('processInputStep', () => {
    function stepArgs(level: TokenOptLevel): ProcessInputStepArgs {
      return {
        systemMessages: [{ role: 'system', content: 'base instructions' }],
        requestContext: fakeRequestContext(level),
      } as never;
    }

    it('returns void when off', () => {
      const processor = new TokenOptProcessor();
      expect(processor.processInputStep(stepArgs('off'))).toBeUndefined();
    });

    it('appends the caveman instruction after existing system messages when on', () => {
      const processor = new TokenOptProcessor();
      const result = processor.processInputStep(stepArgs('on'));
      expect(result?.systemMessages).toHaveLength(2);
      expect(result?.systemMessages?.[0]).toEqual({ role: 'system', content: 'base instructions' });
      expect(result?.systemMessages?.[1]?.content).toContain('Terse fragments');
    });

    it('ultra appends the stricter ruleset', () => {
      const processor = new TokenOptProcessor();
      const result = processor.processInputStep(stepArgs('ultra'));
      expect(String(result?.systemMessages?.[1]?.content)).toContain('State each fact once');
    });
  });
});
