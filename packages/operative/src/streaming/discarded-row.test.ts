/**
 * COR-3029 (LOOP-5): a response the loop discards leaves no finalized assistant row in the run's
 * conversation, whichever streaming wrapper wrote it. Before, the row was finalized with the raw
 * response and stayed after a tripwire, a hook that threw, or an abort.
 */
import { HookRegistry } from '@lostgradient/lifecycle';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { noToolCalls } from '../conditions/predicates';
import { createActiveRun } from '../create-run';
import { GuardrailTripwireError } from '../errors';
import type { OperativeHookMap } from '../hooks';
import { ProviderStopError } from '../providers/provider-stop';
import { withStreaming } from '../streaming';
import type { GenerateFunction, StreamingGenerateFunction } from '../types';
import { withEnhancedStreaming } from './enhanced-streaming';

const FLAGGED = 'SSN 123-45-6789';

const flaggedStream: StreamingGenerateFunction = async ({ streaming }) => {
  streaming.update(FLAGGED);
  return { content: FLAGGED, toolCalls: [], usage: { prompt: 10, completion: 5, total: 15 } };
};

const wrappers: ReadonlyArray<
  readonly [string, (fn: StreamingGenerateFunction) => GenerateFunction]
> = [
  ['withStreaming', withStreaming],
  ['withEnhancedStreaming', withEnhancedStreaming],
];

async function runWith(
  wrap: (fn: StreamingGenerateFunction) => GenerateFunction,
  setup: (hooks: HookRegistry<OperativeHookMap>) => void,
  extra: { signal?: AbortSignal; stream?: StreamingGenerateFunction } = {},
) {
  const hooks = new HookRegistry<OperativeHookMap>();
  setup(hooks);
  const active = createActiveRun({
    conversation: new Conversation(),
    stopWhen: noToolCalls(),
    toolbox: createTestToolbox([]),
    generate: wrap(extra.stream ?? flaggedStream),
    hooks,
    ...(extra.signal === undefined ? {} : { signal: extra.signal }),
  });
  const result = await active.result;
  const assistantRows = result.conversation
    .getMessages({ includeHidden: true })
    .filter((message) => message.role === 'assistant');
  return { result, assistantRows };
}

describe.each(wrappers)('a response the loop discards, streamed through %s', (_name, wrap) => {
  it('leaves no assistant row after a guardrail tripwire', async () => {
    const { result, assistantRows } = await runWith(wrap, (hooks) => {
      hooks.on('validateResponse', async () => {
        throw new GuardrailTripwireError('PII in the response', {
          guardrailName: 'pii',
          category: 'ssn',
          phase: 'output',
          confidence: 1,
        });
      });
    });

    expect(result.finishReason).toBe('tripwire');
    expect(assistantRows).toEqual([]);
  });

  it('leaves no assistant row after an afterGenerate hook throws', async () => {
    const { result, assistantRows } = await runWith(wrap, (hooks) => {
      hooks.on('afterGenerate', async () => {
        throw new Error('boom');
      });
    });

    expect(result.finishReason).toBe('error');
    expect(assistantRows).toEqual([]);
  });

  it('leaves no assistant row after an abort that follows the stream', async () => {
    const controller = new AbortController();
    const { result, assistantRows } = await runWith(
      wrap,
      (hooks) => {
        hooks.on('afterGenerate', async () => {
          controller.abort();
        });
      },
      { signal: controller.signal },
    );

    expect(result.finishReason).toBe('aborted');
    expect(assistantRows).toEqual([]);
  });

  it('leaves no assistant row after a typed stop error from the provider', async () => {
    const { result, assistantRows } = await runWith(wrap, () => undefined, {
      stream: async ({ streaming }) => {
        streaming.update('Cut off mid-sentence');
        throw new ProviderStopError({
          provider: 'openai',
          stop: 'output-limit',
          rawStop: 'length',
          usage: { prompt: 10, completion: 5, total: 15 },
          toolCallCount: 0,
        });
      },
    });

    expect(result.finishReason).toBe('error');
    expect(assistantRows).toEqual([]);
  });
});
