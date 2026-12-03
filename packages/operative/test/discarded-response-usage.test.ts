/**
 * COR-3029 (LOOP-1): a response the loop received and then discarded was still billed. Its usage
 * counts toward the run exactly once, whichever way it was discarded.
 */
import { HookRegistry } from '@lostgradient/lifecycle';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { noToolCalls } from '../src/conditions/predicates';
import { createActiveRun } from '../src/create-run';
import type { UsageAccumulatedEvent } from '../src/events';
import type { OperativeHookMap } from '../src/hooks';
import type { GenerateFunction, GenerateResponse, TokenUsage } from '../src/types';

const usage = (tokens: number): TokenUsage => ({
  prompt: tokens,
  completion: tokens,
  total: tokens * 2,
});

const reply = (content: string, tokens = 100): GenerateResponse => ({
  content,
  toolCalls: [],
  usage: usage(tokens),
});

function sequence(items: Array<GenerateResponse | Error>): GenerateFunction & { calls: number } {
  let index = 0;
  const generate = Object.assign(
    async () => {
      generate.calls += 1;
      const item = items[index++];
      if (item === undefined) throw new Error(`the mock ran out at call ${index}`);
      if (item instanceof Error) throw item;
      return item;
    },
    { calls: 0 },
  );
  return generate;
}

async function run(options: Partial<Parameters<typeof createActiveRun>[0]>) {
  const activeRun = createActiveRun({
    conversation: new Conversation(),
    stopWhen: noToolCalls(),
    toolbox: createTestToolbox([]),
    ...options,
  } as Parameters<typeof createActiveRun>[0]);
  const events: UsageAccumulatedEvent[] = [];
  activeRun.addEventListener('usage.accumulated', (event) =>
    events.push(event as UsageAccumulatedEvent),
  );
  const result = await activeRun.result;
  return { result, events };
}

describe('a response the loop discards still counts its usage, once', () => {
  it('counts a response whose afterGenerate hook throws', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('afterGenerate', async () => {
      throw new Error('hook failed');
    });

    const { result, events } = await run({ generate: sequence([reply('hi')]), hooks });

    expect(result.finishReason).toBe('error');
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
    expect(events[0]?.totalUsage.total).toBe(200);
  });

  it('counts a response returned after the run signal aborted', async () => {
    const controller = new AbortController();
    const generate: GenerateFunction = async () => {
      controller.abort();
      return reply('hi');
    };

    const { result, events } = await run({ generate, signal: controller.signal });

    expect(result.finishReason).toBe('aborted');
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('counts a response whose step a hook aborted', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    let aborted = false;
    hooks.on('validateResponse', async (response, context) => {
      if (!aborted) {
        aborted = true;
        context.abortStep?.('redo this step');
      }
      return response;
    });

    const { result, events } = await run({
      generate: sequence([reply('discarded', 50), reply('kept', 50)]),
      hooks,
    });

    expect(result.content).toBe('kept');
    expect(result.usage.total).toBe(200);
    expect(events.at(-1)?.totalUsage.total).toBe(200);
  });

  it('counts the usage on an error that is not one of the loop classes', async () => {
    const error = Object.assign(new Error('socket closed after output'), { usage: usage(100) });

    const { result, events } = await run({ generate: sequence([error]) });

    expect(result.finishReason).toBe('error');
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('counts the usage on a thrown error from another copy of the package', async () => {
    const error = Object.assign(new Error('copy B'), {
      name: 'ProviderContractError',
      provider: 'fake',
      blockType: 'text',
      partIndex: 0,
      usage: usage(100),
    });

    const { result } = await run({ generate: sequence([error]) });

    expect(result.usage.total).toBe(200);
  });

  it('ignores a usage field that is not well formed', async () => {
    const error = Object.assign(new Error('bad usage'), { usage: { prompt: 'many' } });

    const { result } = await run({ generate: sequence([error]) });

    expect(result.finishReason).toBe('error');
    expect(result.usage.total).toBe(0);
  });

  it('counts a response rejected by validateResponse once', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('validateResponse', async () => {
      throw new Error('guardrail failed');
    });

    const { result, events } = await run({ generate: sequence([reply('hi')]), hooks });

    expect(result.finishReason).toBe('error');
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('counts every discarded attempt of a retried step', async () => {
    const attempt = () => Object.assign(new Error('overloaded'), { usage: usage(100) });
    const generate = sequence([attempt(), attempt(), attempt()]);

    const { result } = await run({ generate, retry: { attempts: 3 } });

    expect(generate.calls).toBe(3);
    expect(result.finishReason).toBe('error');
    expect(result.usage.total).toBe(600);
  });

  it('counts the error that ends the retries once', async () => {
    const failed = Object.assign(new Error('not worth retrying'), { usage: usage(100) });
    const generate = sequence([failed, reply('never reached')]);

    const { result, events } = await run({
      generate,
      retry: { attempts: 3, shouldRetry: () => false },
    });

    expect(generate.calls).toBe(1);
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('counts a retried failure and the response that follows it', async () => {
    const failed = Object.assign(new Error('rate limited'), { usage: usage(100) });

    const { result } = await run({
      generate: sequence([failed, reply('ok', 10)]),
      retry: { attempts: 3 },
    });

    expect(result.content).toBe('ok');
    expect(result.usage.total).toBe(200 + 20);
  });

  it('does not count a successful step twice', async () => {
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('afterGenerate', async () => {});

    const { result, events } = await run({ generate: sequence([reply('hi')]), hooks });

    expect(result.finishReason).toBe('stop-condition');
    expect(result.usage.total).toBe(200);
    expect(events).toHaveLength(1);
  });
});
