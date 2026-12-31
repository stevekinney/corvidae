import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import type { GenerateContext } from '@lostgradient/operative/provider-kit';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { createAnthropicProvider, createAnthropicProviderStream } from '../src/anthropic.ts';
import {
  anthropicStreamTextEvents,
  anthropicTextResponse,
} from '../src/test/anthropic-fixtures.ts';
import {
  createMockAnthropicClient,
  createMockAnthropicStreamingClient,
} from '../src/test/anthropic-mock-clients.ts';

const lookup = createTool({
  name: 'lookup',
  description: 'Look up a record',
  input: z.object({ id: z.string() }),
  execute: async ({ id }) => ({ id }),
});

function context(responseFormat?: GenerateContext['responseFormat']) {
  return {
    conversation: new Conversation(),
    step: 0,
    toolbox: createToolbox([lookup]),
    responseFormat,
    streaming: { update: () => {}, messageId: 'structured-message' },
  };
}

for (const streaming of [false, true]) {
  describe(`Anthropic response formats (${streaming ? 'streaming' : 'nonstreaming'})`, () => {
    function setup(effort?: 'high') {
      const client = streaming
        ? createMockAnthropicStreamingClient(
            Array.from({ length: 3 }, () => anthropicStreamTextEvents),
          )
        : createMockAnthropicClient(Array.from({ length: 3 }, () => anthropicTextResponse));
      const options = { model: 'claude-sonnet-4-6', effort, toolChoice: 'auto' as const };
      // Separate clients keep each factory's structural contract checked by TypeScript.
      if ('_eventSequences' in client) {
        return { client, generate: createAnthropicProviderStream({ ...options, client }) };
      }
      return { client, generate: createAnthropicProvider({ ...options, client }) };
    }

    it('sends a transformed Zod JSON schema beside effort and tools without changing the caller schema', async () => {
      const schema = z.toJSONSchema(
        z.object({
          title: z.string().min(2),
          score: z.number().min(0).max(1),
          details: z.object({ tags: z.array(z.string()).min(2) }),
        }),
        { io: 'input' },
      );
      const before = structuredClone(schema);
      const { client, generate } = setup('high');
      await generate(context({ type: 'json_schema', name: 'answer', schema }));
      expect(client._calls[0]?.output_config).toEqual({
        effort: 'high',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', description: '{minLength: 2}' },
              score: { type: 'number', description: '{minimum: 0, maximum: 1}' },
              details: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  tags: { type: 'array', items: { type: 'string' }, description: '{minItems: 2}' },
                },
                required: ['tags'],
              },
            },
            required: ['title', 'score', 'details'],
          },
        },
      });
      expect(client._calls[0]?.tools).toEqual(await context().toolbox.toAnthropicTools());
      expect(client._calls[0]?.tool_choice).toEqual({ type: 'auto' });
      expect(schema).toEqual(before);
    });

    it('reads the format per call and leaves text and unspecified requests alone', async () => {
      const { client, generate } = setup();
      await generate(context({ type: 'json_schema', schema: { type: 'object', properties: {} } }));
      await generate(context({ type: 'text' }));
      await generate(context());
      expect(client._calls[0]?.output_config).toEqual({
        format: {
          type: 'json_schema',
          schema: { type: 'object', properties: {}, additionalProperties: false },
        },
      });
      expect(client._calls[1]).not.toHaveProperty('output_config');
      expect(client._calls[2]).not.toHaveProperty('output_config');
    });

    it('preserves effort when an explicit text response is requested', async () => {
      const { client, generate } = setup('high');
      await generate(context({ type: 'text' }));
      expect(client._calls[0]?.output_config).toEqual({ effort: 'high' });
    });

    it('rejects JSON without a schema before sending a request', async () => {
      const { client, generate } = setup();
      expect(await throwingRejectionOf(generate(context({ type: 'json' })))).toThrow('json_schema');
      expect(client._calls).toHaveLength(0);
    });

    it('rejects a non-object root schema before sending a request', async () => {
      const { client, generate } = setup();
      expect(
        await throwingRejectionOf(
          generate(context({ type: 'json_schema', schema: { type: 'string' } })),
        ),
      ).toThrow('object');
      expect(client._calls).toHaveLength(0);
    });
  });
}
