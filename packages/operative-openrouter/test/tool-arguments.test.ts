/**
 * COR-3029 (OR-7, LOOP-2): a whole response whose tool-call arguments are not valid JSON fails
 * typed, as the streamed path does, instead of running the tool with `{}`. The tool's parameters
 * are all optional, which is what let the defect through: a required field would fail validation.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent } from '@lostgradient/operative';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';

import { createOpenRouterProvider } from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const usage = { prompt: 20, completion: 12_000, total: 12_020 };
const roundUsage = { prompt: 10, completion: 5, total: 15 };

function prune(runs: unknown[]) {
  return createTool({
    name: 'prune',
    description: 'Prunes old records',
    input: z.object({
      olderThanDays: z.number().optional(),
      dryRun: z.boolean().default(false),
    }),
    execute: async (input) => {
      runs.push(input);
      return 'pruned';
    },
  });
}

function provider(served: VendorScript[]) {
  return createOpenRouterProvider({
    model: 'anthropic/claude-sonnet-4.5',
    apiKey: 'sk-or-test',
    fetch: servingScripts(served),
  });
}

describe('tool-call arguments that are not valid JSON, through an agent', () => {
  for (const broken of ['{"note": oops}', '{"olderThanDays":3650,"dryRu']) {
    it(`ends the run in a ToolCallParseError with the usage, and runs nothing, whole: ${broken}`, async () => {
      const runs: unknown[] = [];
      const agent = createAgent({
        generate: provider([
          {
            finish: 'tool_calls',
            calls: [{ id: 'call_1', name: 'prune', arguments: '{"olderThanDays":30}' }],
            usage: roundUsage,
          },
          {
            finish: 'tool_calls',
            calls: [{ id: 'call_2', name: 'prune', arguments: broken }],
            usage,
          },
        ]),
        tools: { prune: prune(runs) },
      });

      const result = await agent.run('Prune.').result();

      expect(result.finishReason).toBe('error');
      const cause = (result.error as { cause?: unknown }).cause;
      expect(cause).toBeInstanceOf(ToolCallParseError);
      expect(cause).toMatchObject({ toolName: 'prune', rawArguments: broken });
      // Only the first round's call ran, and both responses' usage counts once.
      expect(runs).toEqual([{ olderThanDays: 30, dryRun: false }]);
      expect(result.usage.completion).toBe(roundUsage.completion + usage.completion);
      expect(result.usage.total).toBe(roundUsage.total + usage.total);
    });
  }

  it('still runs a call with no arguments at all', async () => {
    const runs: unknown[] = [];
    const agent = createAgent({
      generate: provider([
        {
          finish: 'tool_calls',
          calls: [{ id: 'call_1', name: 'prune', arguments: '' }],
          usage: roundUsage,
        },
        { finish: 'stop', text: 'done', usage: roundUsage },
      ]),
      tools: { prune: prune(runs) },
    });

    const result = await agent.run('Prune.').result();

    expect(result.finishReason).toBe('stop-condition');
    expect(runs).toEqual([{ dryRun: false }]);
  });
});
