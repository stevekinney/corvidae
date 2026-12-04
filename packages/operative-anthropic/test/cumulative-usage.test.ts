/**
 * COR-3029 (ANT-7): the usage on `message_delta` is cumulative for every counter the SDK types
 * there, so a stream that reports input and cache tokens late is billed for the later values.
 */
import { describe, expect, it } from 'bun:test';

import { createAgent, withStreaming } from '@lostgradient/operative';

import { createAnthropicProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, textBlock } from './messages-fake.ts';

describe('usage on message_delta, through an agent', () => {
  it('replaces message_start counters with the cumulative ones', async () => {
    const generate = withStreaming(
      createAnthropicProviderStream({
        model: 'claude-sonnet-4-5',
        client: sdkOver(
          servingScripts([
            {
              content: [textBlock('Done.')],
              stopReason: 'end_turn',
              usage: { input: 5, output: 1 },
              deltaUsage: {
                input_tokens: 100,
                output_tokens: 20,
                cache_creation_input_tokens: 10,
                cache_read_input_tokens: 40,
              },
            },
          ]),
        ),
      }),
    );

    const result = await createAgent({ generate }).run('Go.').result();

    expect(result.usage).toMatchObject({
      prompt: 100,
      completion: 20,
      total: 120,
      cacheCreationTokens: 10,
      cacheReadTokens: 40,
    });
  });

  it('keeps the message_start counters a message_delta does not repeat', async () => {
    const generate = withStreaming(
      createAnthropicProviderStream({
        model: 'claude-sonnet-4-5',
        client: sdkOver(
          servingScripts([
            {
              content: [textBlock('Done.')],
              stopReason: 'end_turn',
              usage: { input: 5, output: 1, cacheRead: 7 },
              deltaUsage: { output_tokens: 20 },
            },
          ]),
        ),
      }),
    );

    const result = await createAgent({ generate }).run('Go.').result();

    expect(result.usage).toMatchObject({ prompt: 5, completion: 20, cacheReadTokens: 7 });
  });
});
