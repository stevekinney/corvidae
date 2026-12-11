/**
 * COR-3029 (OAI-2, LOOP-2): a whole response whose tool-call arguments are not valid JSON fails
 * typed, as the streamed path does, instead of running the tool with `{}`. The tool's parameters
 * are all optional, which is what let the defect through: a required field would fail validation.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent } from '@lostgradient/operative';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';

import { createOpenAIProvider } from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';

const usage = { prompt: 20, completion: 12_000, total: 12_020 };
const roundUsage = { prompt: 10, completion: 5, total: 15 };

function scripts(brokenArguments: string): VendorScript[] {
  return [
    {
      finish: 'tool_calls',
      calls: [{ id: 'call_1', name: 'prune', arguments: '{"olderThanDays":30}' }],
      usage: roundUsage,
    },
    {
      finish: 'tool_calls',
      calls: [{ id: 'call_2', name: 'prune', arguments: brokenArguments }],
      usage,
    },
  ];
}

const MODES = [
  [
    'whole',
    (served: VendorScript[]) =>
      createOpenAIProvider({ model: 'gpt-4o', client: sdkOver(servingScripts(served)) }),
  ],
] as const;

describe('tool-call arguments that are not valid JSON, through an agent', () => {
  for (const [mode, build] of MODES) {
    for (const broken of ['{"note": oops}', '{"olderThanDays":3650,"dryRu']) {
      it(`ends the run in a ToolCallParseError with the usage, and runs nothing, ${mode}: ${broken}`, async () => {
        const runs: unknown[] = [];
        const prune = createTool({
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
        const agent = createAgent({ generate: build(scripts(broken)), tools: { prune } });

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
  }

  it('still runs a call with no arguments at all, whole', async () => {
    const runs: unknown[] = [];
    const prune = createTool({
      name: 'prune',
      description: 'Prunes old records',
      input: z.object({ dryRun: z.boolean().default(false) }),
      execute: async (input) => {
        runs.push(input);
        return 'pruned';
      },
    });
    const agent = createAgent({
      generate: createOpenAIProvider({
        model: 'gpt-4o',
        client: sdkOver(
          servingScripts([
            {
              finish: 'tool_calls',
              calls: [{ id: 'call_1', name: 'prune', arguments: '' }],
              usage: roundUsage,
            },
            { finish: 'stop', text: 'done', usage: roundUsage },
          ]),
        ),
      }),
      tools: { prune },
    });

    const result = await agent.run('Prune.').result();

    expect(result.finishReason).toBe('stop-condition');
    expect(runs).toEqual([{ dryRun: false }]);
  });
});
