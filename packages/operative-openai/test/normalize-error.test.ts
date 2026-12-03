/**
 * COR-3029 (H11, ANT-8's sibling): the public stream normalizer reports an `error` chunk as
 * `stream:error` and does not report the stream complete.
 */
import { describe, expect, it } from 'bun:test';

import type { StreamEvent } from '@lostgradient/operative/provider-kit';
import { ProviderError } from '@lostgradient/operative/provider-kit';

import { normalizeOpenAIStream } from '../src/index.ts';
import type { OpenAIChatCompletionChunk } from '../src/openai-types.ts';

async function* iterate(chunks: readonly OpenAIChatCompletionChunk[]) {
  for (const chunk of chunks) yield chunk;
}

describe('normalizeOpenAIStream and an error chunk', () => {
  it('ends with stream:error after content, and never reports completion', async () => {
    const events: StreamEvent[] = [];
    for await (const event of normalizeOpenAIStream(
      iterate([
        { choices: [{ delta: { content: 'Hi' } }] },
        { choices: [], error: { message: 'The server had an error', code: 500 } },
      ]),
    )) {
      events.push(event);
    }

    const errors = events.filter((event) => event.type === 'stream:error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.error).toBeInstanceOf(ProviderError);
    expect(errors[0]?.error).toMatchObject({
      message: expect.stringContaining('The server had an error'),
    });
    expect(events.some((event) => event.type === 'stream:complete')).toBe(false);
  });
});
