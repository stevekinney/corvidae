/**
 * COR-3029 (H10b): a `custom` tool call has no mapping, so the response fails typed as an unmapped
 * block with its usage, whole and streamed, and no nameless call is ever returned.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming, type GenerateFunction } from '@lostgradient/operative';

import { createOpenRouterProvider, createOpenRouterProviderStream } from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const MODEL = 'anthropic/claude-sonnet-4.5';
const usage = { prompt: 20, completion: 7, total: 27 };
const wireUsage = { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 };
const custom = { id: 'call_c', type: 'custom', custom: { name: 'prune', input: 'old records' } };

const options = (script: VendorScript) => ({
  model: MODEL,
  apiKey: 'sk-or-test',
  fetch: servingScripts([script]),
});

function chunk(delta: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: 'gen-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta, ...extra }],
  };
}

async function runWith(generate: GenerateFunction, runs: unknown[]) {
  const agent = createAgent({
    generate,
    tools: {
      prune: createTool({
        name: 'prune',
        description: 'Prunes old records',
        input: z.object({}),
        execute: async () => {
          runs.push(1);
          return 'pruned';
        },
      }),
    },
  });
  return agent.run('Prune.').result();
}

describe('a custom tool call, through an agent', () => {
  it('fails typed as an unmapped block with the usage, whole, and runs nothing', async () => {
    const runs: unknown[] = [];
    const result = await runWith(
      createOpenRouterProvider(
        options({
          rawBody: {
            id: 'gen-test',
            object: 'chat.completion',
            created: 1,
            model: MODEL,
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: { role: 'assistant', content: null, tool_calls: [custom] },
              },
            ],
            usage: wireUsage,
          },
        }),
      ),
      runs,
    );

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toMatchObject({ name: 'ProviderContractError', reason: 'unlisted-block' });
    expect(result.usage).toMatchObject(usage);
    expect(runs).toEqual([]);
  });

  it('fails typed as an unmapped block with the usage, streamed, and runs nothing', async () => {
    const runs: unknown[] = [];
    const result = await runWith(
      withStreaming(
        createOpenRouterProviderStream(
          options({
            rawEvents: [
              chunk({ tool_calls: [{ index: 0, ...custom }] }),
              chunk({}, { finish_reason: 'tool_calls' }),
              { ...chunk({}), choices: [], usage: wireUsage },
            ],
          }),
        ),
      ),
      runs,
    );

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toMatchObject({ name: 'ProviderContractError', reason: 'unlisted-block' });
    expect(result.usage).toMatchObject(usage);
    expect(runs).toEqual([]);
  });
});
