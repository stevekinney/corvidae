/**
 * COR-3029 (H10): a 200 response that carries an error, or no choice, or a `custom` tool call, fails
 * typed with what the vendor said and the usage it reported, in both modes. No nameless tool call
 * is ever returned.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { ProviderError } from '@lostgradient/operative/provider-kit';

import { createOpenAIProvider, createOpenAIProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';

const usage = { prompt: 20, completion: 7, total: 27 };
const wireUsage = { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 };

const whole = (script: VendorScript) =>
  createOpenAIProvider({ model: 'gpt-4o', client: sdkOver(servingScripts([script])) });
const streamed = (script: VendorScript) =>
  withStreaming(
    createOpenAIProviderStream({ model: 'gpt-4o', client: sdkOver(servingScripts([script])) }),
  );

function body(extra: Record<string, unknown>) {
  return { id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'gpt-4o', ...extra };
}

function chunk(delta: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o',
    choices: [{ index: 0, delta, ...extra }],
  };
}

async function runWith(generate: GenerateFunction, runs: unknown[] = []) {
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

describe('a 200 response that is not a completion, through an agent', () => {
  it('turns an error body into a ProviderError carrying the vendor message', async () => {
    const result = await runWith(
      whole({
        rawBody: body({ error: { message: 'The server had an error processing your request' } }),
      }),
    );

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(ProviderError);
    expect((cause as Error).message).toContain('The server had an error processing your request');
  });

  it('fails an empty choices array as a stream with no terminal signal, with the usage', async () => {
    const result = await runWith(whole({ rawBody: body({ choices: [], usage: wireUsage }) }));

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toMatchObject({ name: 'ProviderContractError', reason: 'no-terminal-signal' });
    expect(result.usage).toMatchObject(usage);
  });
});

describe('a custom tool call, through an agent', () => {
  const custom = { id: 'call_c', type: 'custom', custom: { name: 'prune', input: 'old records' } };

  it('fails typed as an unmapped block with the usage, whole, and runs nothing', async () => {
    const runs: unknown[] = [];
    const result = await runWith(
      whole({
        rawBody: body({
          choices: [
            {
              index: 0,
              finish_reason: 'tool_calls',
              message: { role: 'assistant', content: null, tool_calls: [custom] },
            },
          ],
          usage: wireUsage,
        }),
      }),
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
      streamed({
        rawEvents: [
          chunk({ tool_calls: [{ index: 0, ...custom }] }),
          chunk({}, { finish_reason: 'tool_calls' }),
          { ...chunk({}), choices: [], usage: wireUsage },
        ],
      }),
      runs,
    );

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toMatchObject({ name: 'ProviderContractError', reason: 'unlisted-block' });
    expect(result.usage).toMatchObject(usage);
    expect(runs).toEqual([]);
  });
});
