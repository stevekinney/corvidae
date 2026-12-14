/**
 * COR-3125 AC5: a response that is a reasoning item and a tool call, with no text, commits no
 * assistant row, so the loop carries the reasoning key to the step's first tool-call row, as it
 * does the input lineage. The outbound conversion reads it from there.
 */
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation, OPENAI_RESPONSES_REASONING_METADATA_KEY } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from '../src/conditions/predicates';
import { createActiveRun } from '../src/create-run';
import type { GenerateFunction } from '../src/types';

const reasoning = {
  type: 'reasoning',
  summary: [],
  encrypted_content: 'opaque-reasoning',
};

const noop = createTool({
  name: 'noop',
  description: 'does nothing',
  input: z.object({}),
  async execute() {
    return 'ok';
  },
});

async function run(first: Awaited<ReturnType<GenerateFunction>>) {
  let calls = 0;
  const generate: GenerateFunction = async () => {
    calls += 1;
    return calls === 1 ? first : { content: 'done', toolCalls: [] };
  };
  const conversation = new Conversation();
  conversation.appendUserMessage('go');
  await createActiveRun({
    generate,
    toolbox: createToolbox([noop]),
    conversation,
    stopWhen: noToolCalls(),
  }).result;
  return conversation.getMessages();
}

describe('the loop carries the reasoning key to a step with no assistant row', () => {
  it('stamps one reasoning item on the first tool-call row, and only that row', async () => {
    const messages = await run({
      content: '',
      toolCalls: [
        { id: 'call-1', name: 'noop', arguments: {} },
        { id: 'call-2', name: 'noop', arguments: {} },
      ],
      metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: reasoning },
    });
    const toolCalls = messages.filter((message) => message.role === 'tool-call');
    expect(toolCalls[0]?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toEqual(reasoning);
    expect(toolCalls[1]?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toBeUndefined();
  });

  it('carries an array of reasoning items whole', async () => {
    const messages = await run({
      content: '',
      toolCalls: [{ id: 'call-1', name: 'noop', arguments: {} }],
      metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: [reasoning, reasoning] },
    });
    const toolCall = messages.find((message) => message.role === 'tool-call');
    expect(toolCall?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toEqual([
      reasoning,
      reasoning,
    ]);
  });

  it('carries the reasoning key and the input lineage together', async () => {
    const lineage = [{ messageId: 'm', partIndex: 0 }];
    const messages = await run({
      content: '',
      toolCalls: [{ id: 'call-1', name: 'noop', arguments: {} }],
      metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: reasoning, inputLineage: lineage },
    });
    const toolCall = messages.find((message) => message.role === 'tool-call');
    expect(toolCall?.metadata['inputLineage']).toEqual(lineage);
    expect(toolCall?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toEqual(reasoning);
  });

  it('leaves the reasoning on the assistant row when the response has text', async () => {
    const messages = await run({
      content: 'thinking aloud',
      toolCalls: [{ id: 'call-1', name: 'noop', arguments: {} }],
      metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: reasoning },
    });
    const assistant = messages.find((message) => message.role === 'assistant');
    const toolCall = messages.find((message) => message.role === 'tool-call');
    expect(assistant?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toEqual(reasoning);
    expect(toolCall?.metadata[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toBeUndefined();
  });
});
