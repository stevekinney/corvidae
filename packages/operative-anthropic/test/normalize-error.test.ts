/**
 * COR-3029 (ANT-8): the public stream normalizer reports a provider `error` event as
 * `stream:error` and does not report the stream complete.
 */
import { describe, expect, it } from 'bun:test';

import type { StreamEvent } from '@lostgradient/operative/provider-kit';
import { ProviderError } from '@lostgradient/operative/provider-kit';

import type { AnthropicStreamEvent } from '../src/anthropic-types.ts';
import { normalizeAnthropicStream } from '../src/index.ts';

async function* iterate(events: readonly AnthropicStreamEvent[]) {
  for (const event of events) yield event;
}

describe('normalizeAnthropicStream and a provider error event', () => {
  it('ends with stream:error after complete blocks, and never reports completion', async () => {
    const events: StreamEvent[] = [];
    for await (const event of normalizeAnthropicStream(
      iterate([
        { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
      ]),
    )) {
      events.push(event);
    }

    const errors = events.filter((event) => event.type === 'stream:error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.error).toBeInstanceOf(ProviderError);
    expect(errors[0]?.error).toMatchObject({ message: expect.stringContaining('Overloaded') });
    expect(events.some((event) => event.type === 'stream:complete')).toBe(false);
    expect(events.at(-1)?.type).toBe('stream:error');
  });
});
