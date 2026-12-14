import { describe, expect, it } from 'bun:test';

import { createMediaPart, sourceFromUrl } from '../src/adapters/media';
import { fromOpenAIResponsesOutput } from '../src/adapters/openai/inbound';
import { toOpenAIResponsesInput } from '../src/adapters/openai/outbound';
import { OPENAI_RESPONSES_REASONING_METADATA_KEY } from '../src/adapters/openai/types';
import { appendMessages, createConversationHistory } from '../src/conversation/index';
import { ConversationalistError, UnsupportedContentError } from '../src/errors';
import type { MessageInput } from '../src/types';
import { createToolCallConversation, testEnvironment } from './adapter-test-fixtures';

function conversationOf(...messages: MessageInput[]) {
  return appendMessages(
    createConversationHistory({ id: 'responses' }, testEnvironment),
    ...messages,
    testEnvironment,
  );
}

function unsupportedPartType(messages: MessageInput[]): string {
  try {
    toOpenAIResponsesInput(conversationOf(...messages));
  } catch (error) {
    if (error instanceof UnsupportedContentError) return error.partType;
    throw error;
  }
  throw new Error('Expected the conversion to reject the part');
}

const reasoningItem = {
  type: 'reasoning' as const,
  id: 'rs_123',
  summary: [{ type: 'summary_text', text: 'Weighed the options.' }],
  encrypted_content: 'gAAAA+/==opaque',
};
const { id: _dropped, ...reasoningWithoutIdentifier } = reasoningItem;

describe('toOpenAIResponsesInput', () => {
  it('converts user, assistant and tool messages to items in order (AC1)', () => {
    const { input, instructions } = toOpenAIResponsesInput(createToolCallConversation());
    expect(instructions).toEqual([]);
    expect(input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'What is the weather?' }],
      },
      {
        type: 'function_call',
        call_id: 'call-123',
        name: 'get_weather',
        arguments: JSON.stringify({ location: 'NYC' }),
      },
      {
        type: 'function_call_output',
        call_id: 'call-123',
        output: JSON.stringify({ temperature: 72, conditions: 'sunny' }),
      },
      { type: 'message', role: 'assistant', content: 'The weather in NYC is 72°F and sunny.' },
    ]);
  });

  it('returns system and developer content apart, in order, with its role (AC2)', () => {
    const { input, instructions } = toOpenAIResponsesInput(
      conversationOf(
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
        {
          role: 'developer',
          content: [
            { type: 'text', text: 'Use ' },
            { type: 'text', text: 'tools.' },
          ],
        },
      ),
    );
    expect(instructions).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'developer', content: 'Use tools.' },
    ]);
    expect(input).toHaveLength(1);
    expect(input.some((item) => 'role' in item && (item.role as string) === 'system')).toBe(false);
  });

  it('converts an image part to input_image and a document part to input_file (AC3)', () => {
    const { input } = toOpenAIResponsesInput(
      conversationOf({
        role: 'user',
        content: [
          { type: 'text', text: 'Look' },
          createMediaPart('image', sourceFromUrl('https://example.com/cat.jpg')),
          createMediaPart('document', sourceFromUrl('data:application/pdf;base64,JVBERi0='), {
            name: 'a.pdf',
          }),
        ],
      }),
    );
    expect(input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'Look' },
          { type: 'input_image', image_url: 'https://example.com/cat.jpg', detail: 'auto' },
          {
            type: 'input_file',
            file_data: 'data:application/pdf;base64,JVBERi0=',
            filename: 'a.pdf',
          },
        ],
      },
    ]);
  });

  it('rejects an audio part (AC3)', () => {
    expect(
      unsupportedPartType([
        {
          role: 'user',
          content: [createMediaPart('audio', sourceFromUrl('https://example.com/a.mp3'))],
        },
      ]),
    ).toBe('audio');
  });

  it('rejects a video part (AC3)', () => {
    expect(
      unsupportedPartType([
        {
          role: 'user',
          content: [createMediaPart('video', sourceFromUrl('https://example.com/a.mp4'))],
        },
      ]),
    ).toBe('video');
  });

  it('rejects a generic file part (AC3)', () => {
    expect(
      unsupportedPartType([
        {
          role: 'user',
          content: [createMediaPart('file', sourceFromUrl('https://example.com/a.bin'))],
        },
      ]),
    ).toBe('file');
  });

  it('rejects a server-tool part (AC3)', () => {
    expect(
      unsupportedPartType([
        {
          role: 'assistant',
          content: [{ type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: {} }],
        },
      ]),
    ).toBe('server_tool_use');
  });

  it('emits one function_call per parallel call and keeps each result paired by call_id (AC4)', () => {
    const call = (id: string, name: string): MessageInput => ({
      role: 'tool-call',
      content: '',
      toolCall: { id, name, arguments: { id } },
    });
    const result = (callId: string): MessageInput => ({
      role: 'tool-result',
      content: '',
      toolResult: { callId, outcome: 'success', content: `result ${callId}` },
    });
    const { input } = toOpenAIResponsesInput(
      conversationOf(
        { role: 'user', content: 'Go' },
        call('call-a', 'first'),
        call('call-b', 'second'),
        result('call-b'),
        result('call-a'),
      ),
    );
    expect(input.slice(1)).toEqual([
      { type: 'function_call', call_id: 'call-a', name: 'first', arguments: '{"id":"call-a"}' },
      { type: 'function_call', call_id: 'call-b', name: 'second', arguments: '{"id":"call-b"}' },
      { type: 'function_call_output', call_id: 'call-b', output: 'result call-b' },
      { type: 'function_call_output', call_id: 'call-a', output: 'result call-a' },
    ]);
  });

  it('does not send thinking parts, and sends a kept reasoning item unchanged (AC7)', () => {
    const { input } = toOpenAIResponsesInput(
      conversationOf(
        { role: 'user', content: 'Hi' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'secret', signature: 'sig' },
            { type: 'redacted_thinking', data: 'opaque' },
            { type: 'text', text: 'Hello' },
          ],
          metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: reasoningWithoutIdentifier },
        },
      ),
    );
    expect(input.slice(1)).toEqual([
      reasoningWithoutIdentifier,
      { type: 'message', role: 'assistant', content: 'Hello' },
    ]);
    expect(JSON.stringify(input)).not.toContain('secret');
  });
});

describe('fromOpenAIResponsesOutput', () => {
  const output = [
    reasoningItem,
    {
      type: 'function_call',
      id: 'fc_1',
      call_id: 'call-1',
      name: 'lookup',
      arguments: '{"q":"x"}',
    },
    {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
    },
  ];

  it('round-trips output items through a conversation to equivalent input items (AC6, AC7)', () => {
    const imported = fromOpenAIResponsesOutput(output);
    expect(imported.skipped).toEqual([]);
    expect(imported.toolCalls).toEqual([{ id: 'call-1', name: 'lookup', arguments: { q: 'x' } }]);
    const conversation = conversationOf({ role: 'user', content: 'Hi' }, ...imported.messages, {
      role: 'tool-result',
      content: '',
      toolResult: { callId: 'call-1', outcome: 'success', content: 'ok' },
    });
    const { input } = toOpenAIResponsesInput(conversation);
    expect(input.slice(1, 4)).toEqual([
      reasoningWithoutIdentifier,
      { type: 'function_call', call_id: 'call-1', name: 'lookup', arguments: '{"q":"x"}' },
      { type: 'message', role: 'assistant', content: 'Done.' },
    ]);
    expect(JSON.stringify(input)).toContain('gAAAA+/==opaque');
    expect(JSON.stringify(input)).not.toContain('rs_123');
  });

  it('keeps the reasoning item whole in assistant message metadata, not as a content part (AC7)', () => {
    const [message] = fromOpenAIResponsesOutput([reasoningItem]).messages;
    expect(message?.role).toBe('assistant');
    expect(message?.content).toBe('');
    expect(message?.metadata?.[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toEqual(
      reasoningWithoutIdentifier,
    );
  });

  it('names an item of an unknown type in the skipped list (AC8)', () => {
    const webSearch = { type: 'web_search_call', id: 'ws_1', status: 'completed' };
    const imported = fromOpenAIResponsesOutput([webSearch, output[2]!]);
    expect(imported.skipped).toEqual([webSearch]);
    expect(imported.messages).toHaveLength(1);
  });

  it('keeps arguments that are not valid JSON as the raw string, as Chat Completions does (AC8)', () => {
    const { toolCalls } = fromOpenAIResponsesOutput([
      { type: 'function_call', call_id: 'call-2', name: 'lookup', arguments: '{"q":' },
    ]);
    expect(toolCalls[0]?.arguments).toBe('{"q":');
  });

  it('throws a typed error for a function call with no call_id (AC8)', () => {
    expect(() =>
      fromOpenAIResponsesOutput([{ type: 'function_call', name: 'lookup', arguments: '{}' }]),
    ).toThrow(ConversationalistError);
  });

  it('yields nothing for an empty output (AC8)', () => {
    expect(fromOpenAIResponsesOutput([])).toEqual({ messages: [], toolCalls: [], skipped: [] });
  });
});

describe('reasoning replay on tool-call rows and as arrays (COR-3125 AC5)', () => {
  const second = { type: 'reasoning' as const, summary: [], encrypted_content: 'second-opaque' };

  it('sends a reasoning item kept on a tool-call row directly before its function call', () => {
    const { input } = toOpenAIResponsesInput(
      conversationOf(
        { role: 'user', content: 'Hi' },
        {
          role: 'tool-call',
          content: '',
          toolCall: { id: 'call-1', name: 'lookup', arguments: {} },
          metadata: { [OPENAI_RESPONSES_REASONING_METADATA_KEY]: reasoningWithoutIdentifier },
        },
      ),
    );
    expect(input.slice(1)).toEqual([
      reasoningWithoutIdentifier,
      { type: 'function_call', call_id: 'call-1', name: 'lookup', arguments: '{}' },
    ]);
  });

  it('sends every item of a reasoning array, in order, before the row’s own item', () => {
    const { input } = toOpenAIResponsesInput(
      conversationOf(
        { role: 'user', content: 'Hi' },
        {
          role: 'assistant',
          content: 'Hello',
          metadata: {
            [OPENAI_RESPONSES_REASONING_METADATA_KEY]: [reasoningWithoutIdentifier, second],
          },
        },
      ),
    );
    expect(input.slice(1)).toEqual([
      reasoningWithoutIdentifier,
      second,
      { type: 'message', role: 'assistant', content: 'Hello' },
    ]);
  });
});

describe('a refusal in a Responses output (COR-3125 AC10)', () => {
  const refusalOnly = {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
  };

  it('leaves a refusal-only message out of the messages and lists it as skipped', () => {
    const imported = fromOpenAIResponsesOutput([refusalOnly]);
    expect(imported.messages).toEqual([]);
    expect(imported.skipped).toEqual([refusalOnly]);
  });

  it('converts a message with text and a refusal as before', () => {
    const imported = fromOpenAIResponsesOutput([
      {
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'output_text', text: 'Partly.' },
          { type: 'refusal', refusal: 'But not that.' },
        ],
      },
    ]);
    expect(imported.skipped).toEqual([]);
    expect(imported.messages).toEqual([
      { role: 'assistant', content: 'Partly.', metadata: { refusal: 'But not that.' } },
    ]);
  });
});
