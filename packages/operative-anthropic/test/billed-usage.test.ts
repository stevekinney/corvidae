/**
 * COR-3029 (ANT-2, ANT-3): a stream that fails after the response reported usage still counts it,
 * and a response capped inside a tool call's JSON is the output limit, not malformed arguments.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming } from '@lostgradient/operative';
import { ProviderError, ToolCallParseError } from '@lostgradient/operative/provider-kit';

import { createAnthropicProvider, createAnthropicProviderStream } from '../src/index.ts';
import {
  sdkOver,
  servingScripts,
  textBlock,
  toolUse,
  type MessageScript,
} from './messages-fake.ts';

async function runStreamed(script: MessageScript) {
  const generate = withStreaming(
    createAnthropicProviderStream({
      model: 'claude-sonnet-4-5',
      client: sdkOver(servingScripts([script])),
    }),
  );
  const agent = createAgent({
    generate,
    tools: {
      record_note: createTool({
        name: 'record_note',
        description: 'Records a note',
        input: z.object({ note: z.string().optional() }),
        execute: async () => 'noted',
      }),
    },
  });
  return agent.run('Go.').result();
}

describe('billed usage when an Anthropic stream fails, through an agent', () => {
  it('fails typed, with the usage, a whole response that carries no content', async () => {
    const generate = createAnthropicProvider({
      model: 'claude-sonnet-4-5',
      client: sdkOver(
        servingScripts([
          {
            content: [],
            stopReason: 'end_turn',
            usage: { input: 30, output: 7 },
            extra: { content: undefined },
          },
        ]),
      ),
    });

    const result = await createAgent({ generate }).run('Go.').result();

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(ProviderError);
    expect((cause as Error).message).toContain('carried no content');
    expect(result.usage).toMatchObject({ prompt: 30, completion: 7, total: 37 });
  });

  it('reports a tool call capped inside its JSON as the output limit, with the usage', async () => {
    const result = await runStreamed({
      content: [toolUse('toolu_1', { note: 'a long note that is cut short' })],
      stopReason: 'max_tokens',
      usage: { input: 30, output: 4096 },
      cutToolJson: true,
    });

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).not.toBeInstanceOf(ToolCallParseError);
    expect(cause).toMatchObject({ name: 'ProviderContractError', reason: 'truncated-stream' });
    expect(result.usage).toMatchObject({ prompt: 30, completion: 4096, total: 4126 });
  });

  it('counts the usage message_start reported when an SSE error event follows a complete block', async () => {
    const result = await runStreamed({
      content: [textBlock('Done so far.')],
      errorAfterBlocks: { type: 'overloaded_error', message: 'Overloaded' },
      usage: { input: 30, output: 1, cacheCreation: 500 },
    });

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ProviderError);
    expect(result.usage).toMatchObject({ prompt: 30, cacheCreationTokens: 500 });
  });

  it('carries the usage on a tool call whose complete JSON is malformed', async () => {
    const result = await runStreamed({
      content: [],
      rawEvents: [
        {
          type: 'message_start',
          message: {
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            content: [],
            stop_reason: null,
            usage: { input_tokens: 30, output_tokens: 1 },
          },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'record_note', input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"note": oops}' },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 12 },
        },
        { type: 'message_stop' },
      ],
    });

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ToolCallParseError);
    expect(result.usage).toMatchObject({ prompt: 30, completion: 12, total: 42 });
  });
});
