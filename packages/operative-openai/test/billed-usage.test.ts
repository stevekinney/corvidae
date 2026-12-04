/**
 * COR-3029 (H5a): an error the adapter throws after the response reported usage carries that
 * usage, so the run's total counts what the vendor billed. Each case reports the usage once and
 * asserts the run's total equals it.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { ProviderError, ToolCallParseError } from '@lostgradient/operative/provider-kit';

import { createOpenAIProvider, createOpenAIProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';

const usage = { prompt: 20, completion: 12_000, total: 12_020 };
const wireUsage = { prompt_tokens: 20, completion_tokens: 12_000, total_tokens: 12_020 };

function streaming(scripts: VendorScript[]) {
  return withStreaming(
    createOpenAIProviderStream({ model: 'gpt-4o', client: sdkOver(servingScripts(scripts)) }),
  );
}

async function runWith(generate: GenerateFunction) {
  const agent = createAgent({
    generate,
    tools: {
      prune: createTool({
        name: 'prune',
        description: 'Prunes old records',
        input: z.object({ olderThanDays: z.number().optional() }),
        execute: async () => 'pruned',
      }),
    },
  });
  return agent.run('Prune.').result();
}

function chunk(extra: Record<string, unknown>) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o',
    ...extra,
  };
}

describe('billed usage on an adapter failure, through an agent', () => {
  it('counts the usage of a streamed call whose tool arguments are cut off', async () => {
    const result = await runWith(
      streaming([
        {
          finish: 'tool_calls',
          calls: [{ id: 'call_1', name: 'prune', arguments: '{"olderThanDays":3650,"dryRu' }],
          usage,
        },
      ]),
    );

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ToolCallParseError);
    expect(result.usage).toMatchObject(usage);
  });

  it('fails typed, with the usage, a whole choice that carries no message', async () => {
    const result = await runWith(
      createOpenAIProvider({
        model: 'gpt-4o',
        client: sdkOver(
          servingScripts([
            {
              rawBody: {
                id: 'chatcmpl-test',
                object: 'chat.completion',
                created: 1,
                model: 'gpt-4o',
                choices: [{ index: 0, finish_reason: 'stop' }],
                usage: wireUsage,
              },
            },
          ]),
        ),
      }),
    );

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(ProviderError);
    expect((cause as Error).message).toContain('carried no message');
    expect(result.usage).toMatchObject(usage);
  });

  it('counts the usage of a stream that reports it and then fails', async () => {
    const result = await runWith(
      streaming([
        {
          rawEvents: [
            chunk({ choices: [{ index: 0, delta: { content: 'Partial' } }] }),
            chunk({ choices: [], usage: wireUsage }),
            chunk({ error: { code: 502, message: 'Upstream dropped the stream' } }),
          ],
        },
      ]),
    );

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ProviderError);
    expect(result.usage).toMatchObject(usage);
  });
});
