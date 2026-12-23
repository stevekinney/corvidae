/** Usage mapping (AC5): cached and cache-write tokens, the reported cost, and absent fields. */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import {
  createActiveRun,
  createSemanticEventExporter,
  estimateCost,
  type SemanticExecutionObservation,
} from '@lostgradient/operative';
import type { GenerateContext } from '@lostgradient/operative/provider-kit';

import {
  buildOpenRouterUsage,
  createOpenRouterProvider,
  createOpenRouterProviderStream,
  openRouterRowsFromModels,
} from '../src/index.ts';
import {
  openRouterCachedResponse,
  openRouterPlainResponse,
  openRouterStreamCachedChunks,
  openRouterStreamPlainChunks,
} from './openrouter-fixtures.ts';
import {
  createMockOpenRouterClient,
  createMockOpenRouterStreamingClient,
} from './openrouter-mock-clients.ts';

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

const streaming = { update: () => {}, messageId: 'message' };
const MODEL = 'anthropic/claude-sonnet-4.5';

describe('usage', () => {
  it('maps cached tokens, cache-write tokens and the reported cost from a whole response', async () => {
    const client = createMockOpenRouterClient([openRouterCachedResponse]);

    const { usage } = await createOpenRouterProvider({ model: MODEL, client })(context());

    expect(usage).toEqual({
      prompt: 50,
      completion: 20,
      total: 120,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      reportedCost: 0.00123,
    });
  });

  it('maps the same fields from a stream whose usage arrives with a non-empty choices array', async () => {
    const client = createMockOpenRouterStreamingClient([openRouterStreamCachedChunks]);
    const finalChunk = openRouterStreamCachedChunks.at(-1)!;
    expect(finalChunk.choices).toHaveLength(1);

    const { usage, content } = await createOpenRouterProviderStream({ model: MODEL, client })({
      ...context(),
      streaming,
    });

    expect(content).toBe('Hello from OpenRouter!');
    expect(usage).toEqual({
      prompt: 50,
      completion: 20,
      total: 120,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      reportedCost: 0.00123,
    });
  });

  it('leaves an absent field absent, never zero, whole and streamed', async () => {
    const whole = await createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([openRouterPlainResponse]),
    })(context());
    const streamed = await createOpenRouterProviderStream({
      model: MODEL,
      client: createMockOpenRouterStreamingClient([openRouterStreamPlainChunks]),
    })({ ...context(), streaming });

    for (const { usage } of [whole, streamed]) {
      expect(usage).toEqual({ prompt: 10, completion: 5, total: 15 });
      for (const field of ['cacheReadTokens', 'cacheCreationTokens', 'reportedCost']) {
        expect(Object.hasOwn(usage!, field)).toBe(false);
      }
    }
  });

  it.each([
    { written: 'with no cache reads', read: undefined, write: 100, prompt: 94 },
    { written: 'and reads that add up to more than the prompt', read: 150, write: 100, prompt: 0 },
  ])('takes cache writes out of the prompt, $written', ({ read, write, prompt }) => {
    expect(
      buildOpenRouterUsage({
        prompt_tokens: 194,
        completion_tokens: 2,
        total_tokens: 196,
        prompt_tokens_details: {
          ...(read === undefined ? {} : { cached_tokens: read }),
          cache_write_tokens: write,
        },
      }),
    ).toMatchObject({ prompt, total: 196, cacheCreationTokens: write });
  });

  it('prices a response with no reported cost at each token once', () => {
    const usage = buildOpenRouterUsage({
      prompt_tokens: 100,
      completion_tokens: 0,
      prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 },
    });

    const estimate = estimateCost(usage, MODEL, {
      customPricing: {
        [MODEL]: {
          promptCostPerMillionTokens: 1_000_000,
          completionCostPerMillionTokens: 0,
          cacheReadCostPerMillionTokens: 1_000_000,
          cacheWriteCostPerMillionTokens: 1_000_000,
        },
      },
    });

    expect(estimate.totalCost).toBe(100);
  });

  // `estimateCost` costs a cache token with no rate at 0, so a host's own price that names no
  // write rate counts writes as free. Only the catalog rows fill one in.
  it('estimates a write at nothing when the price names no write rate', () => {
    const usage = buildOpenRouterUsage({
      prompt_tokens: 100,
      completion_tokens: 0,
      prompt_tokens_details: { cache_write_tokens: 40 },
    });

    const estimate = estimateCost(usage, MODEL, {
      customPricing: {
        [MODEL]: { promptCostPerMillionTokens: 1_000_000, completionCostPerMillionTokens: 0 },
      },
    });

    expect(estimate).toMatchObject({ promptCost: 60, cacheWriteCost: 0, totalCost: 60 });
  });

  /**
   * A listed model with no write price, priced as Bureau's `usdPricingOfRow` prices its row.
   * `main` counted the writes inside `prompt`, so these are its figures too.
   */
  function listedPricing() {
    const [row] = openRouterRowsFromModels({
      data: [
        {
          id: MODEL,
          context_length: 100_000,
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          pricing: { prompt: '0.00001', completion: '0' },
          supported_parameters: [],
        },
      ],
    }).rows;
    const price = row!.pricing!;
    const written = price.cacheWritePerMillionTokens;
    return {
      customPricing: {
        [MODEL]: {
          promptCostPerMillionTokens: price.inputPerMillionTokens,
          completionCostPerMillionTokens: price.outputPerMillionTokens,
          ...(written === undefined ? {} : { cacheWriteCostPerMillionTokens: written }),
        },
      },
    };
  }

  const written = {
    prompt_tokens: 1000,
    completion_tokens: 0,
    total_tokens: 1000,
    prompt_tokens_details: { cache_write_tokens: 400 },
  };

  it('estimates the writes of a listed model with no write price as input', () => {
    const estimate = estimateCost(buildOpenRouterUsage(written), MODEL, listedPricing());

    expect(estimate.totalCost).toBeCloseTo(0.01, 10);
  });

  it('stops a run at its budget after the step that would have stopped it on main', async () => {
    // $0.01 a step with the writes priced, $0.006 with them free: $0.015 parts the two.
    const response = { ...openRouterPlainResponse, usage: written };
    const client = createMockOpenRouterClient([response, response, response, response]);
    const run = createActiveRun({
      generate: createOpenRouterProvider({ model: MODEL, client }),
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen: () => false,
      maximumSteps: 4,
      costEstimation: { model: MODEL, pricing: listedPricing() },
      costBudget: { perRunUsd: 0.015 },
    });

    const result = await run.result;

    expect(result.finishReason).toBe('budget-exceeded');
    expect(result.steps).toHaveLength(2);
  });

  it('exports the whole prompt as input, each token once', async () => {
    const observations: SemanticExecutionObservation[] = [];
    const exporter = createSemanticEventExporter({
      write: (observation) => {
        observations.push(observation);
      },
    });
    const run = createActiveRun(
      {
        generate: createOpenRouterProvider({
          model: MODEL,
          client: createMockOpenRouterClient([openRouterCachedResponse]),
        }),
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: () => true,
      },
      undefined,
      {
        semanticEvents: {
          exporter,
          scope: 'host',
          revision2: {
            describeDispatch: () => ({
              billing: 'api-key',
              purpose: 'model-inference',
              senderClaim: { runtime: 'hosted' },
              usage: { inputTokens: 'provider-reported' },
            }),
          },
        },
      },
    );

    await run.result;
    await exporter.flush();

    const succeeded = observations.flatMap((entry) =>
      entry.kind === 'event-v2' && entry.event.kind === 'model' ? [entry.event.observation] : [],
    );
    expect(succeeded.at(-1)).toMatchObject({
      outcome: 'succeeded',
      usage: { inputTokens: { tokens: 100 } },
    });
  });

  it('keeps a reported cost of zero, a reported cache count of zero, and a zero fresh prompt', () => {
    expect(
      buildOpenRouterUsage({
        prompt_tokens: 50,
        completion_tokens: 1,
        cost: 0,
        prompt_tokens_details: { cached_tokens: 50, cache_write_tokens: 0 },
      }),
    ).toEqual({
      prompt: 0,
      completion: 1,
      total: 51,
      cacheReadTokens: 50,
      cacheCreationTokens: 0,
      reportedCost: 0,
    });
  });

  it('never reports a negative prompt, and drops a cost that is negative or not finite', () => {
    for (const cost of [-0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      const usage = buildOpenRouterUsage({
        prompt_tokens: 5,
        completion_tokens: 1,
        cost,
        prompt_tokens_details: { cached_tokens: 9 },
      });

      expect(usage.prompt).toBe(0);
      expect(Object.hasOwn(usage, 'reportedCost')).toBe(false);
    }
  });

  it('reads a null prompt_tokens_details as absent', () => {
    expect(
      buildOpenRouterUsage({ prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: null }),
    ).toEqual({ prompt: 7, completion: 3, total: 10 });
  });
});
