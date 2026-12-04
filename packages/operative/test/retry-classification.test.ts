/**
 * COR-3029 (LOOP-7, ANT-5): what the loop retries. An abort is never retried, a model's malformed
 * tool arguments are not retried unless the caller says so, and Anthropic's overloaded status (529)
 * is retryable.
 */
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { noToolCalls } from '../src/conditions/predicates';
import { createActiveRun } from '../src/create-run';
import {
  ProviderError,
  ToolCallParseError,
  shouldRetryProviderError,
} from '../src/providers/errors';
import type { GenerateFunction, GenerateResponse, RetryOptions } from '../src/types';

const ok: GenerateResponse = {
  content: 'ok',
  toolCalls: [],
  usage: { prompt: 1, completion: 1, total: 2 },
};

function failingThenOk(failures: Error[]): GenerateFunction & { calls: number } {
  const generate = Object.assign(
    async () => {
      generate.calls += 1;
      const failure = failures[generate.calls - 1];
      if (failure !== undefined) throw failure;
      return ok;
    },
    { calls: 0 },
  );
  return generate;
}

function run(
  generate: GenerateFunction,
  retry: RetryOptions,
  extra: { signal?: AbortSignal } = {},
) {
  return createActiveRun({
    conversation: new Conversation(),
    stopWhen: noToolCalls(),
    toolbox: createTestToolbox([]),
    generate,
    retry,
    ...extra,
  }).result;
}

const providerError = (status?: number) =>
  new ProviderError({
    provider: 'anthropic',
    cause: Object.assign(new Error('failed'), status === undefined ? {} : { status }),
  });

describe('a run that is aborted does not retry', () => {
  it('calls generate once when the abort surfaces as an AbortError and no shouldRetry is set', async () => {
    const controller = new AbortController();
    let calls = 0;
    const generate: GenerateFunction = async () => {
      calls += 1;
      controller.abort();
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    };

    const result = await run(generate, { attempts: 3 }, { signal: controller.signal });

    expect(calls).toBe(1);
    expect(result.finishReason).toBe('aborted');
  });

  it('calls generate once when a shouldRetry that always says yes meets an aborted signal', async () => {
    const controller = new AbortController();
    let calls = 0;
    const generate: GenerateFunction = async () => {
      calls += 1;
      controller.abort();
      throw providerError(503);
    };

    const result = await run(
      generate,
      { attempts: 3, shouldRetry: () => true },
      { signal: controller.signal },
    );

    expect(calls).toBe(1);
    expect(result.finishReason).toBe('aborted');
  });
});

describe('a model that emitted malformed tool arguments is not retried by default', () => {
  const parseError = () =>
    new ToolCallParseError({
      provider: 'openai',
      toolName: 'lookup',
      toolCallId: 'call_1',
      rawArguments: '{"query": "cut o',
      cause: new SyntaxError('Unexpected end of JSON input'),
    });

  it('calls generate once and ends the run in error', async () => {
    const generate = failingThenOk([parseError(), parseError()]);

    const result = await run(generate, { attempts: 3 });

    expect(generate.calls).toBe(1);
    expect(result.finishReason).toBe('error');
  });

  it('still retries when the caller supplies shouldRetry and it says yes', async () => {
    const generate = failingThenOk([parseError()]);

    const result = await run(generate, { attempts: 3, shouldRetry: () => true });

    expect(generate.calls).toBe(2);
    expect(result.content).toBe('ok');
  });
});

describe('an overloaded provider is retried', () => {
  it('treats HTTP 529 as retryable', () => {
    expect(shouldRetryProviderError(providerError(529))).toBe(true);
  });

  it('retries a 529 through the loop with shouldRetryProviderError', async () => {
    const generate = failingThenOk([providerError(529), providerError(529)]);

    const result = await run(generate, { attempts: 3, shouldRetry: shouldRetryProviderError });

    expect(generate.calls).toBe(3);
    expect(result.content).toBe('ok');
  });

  it('keeps the statuses that were retryable and the ones that were not', () => {
    for (const status of [429, 500, 502, 503, 504]) {
      expect(shouldRetryProviderError(providerError(status))).toBe(true);
    }
    for (const status of [400, 401, 403, 404]) {
      expect(shouldRetryProviderError(providerError(status))).toBe(false);
    }
  });
});
