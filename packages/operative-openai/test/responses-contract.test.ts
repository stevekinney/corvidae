/**
 * COR-3125 AC2: the shared provider contract and the stopped-response contract, run against the
 * Responses definition over the real `openai` SDK on a fake Responses endpoint.
 */
import { describe, expect, it } from 'bun:test';
import type OpenAI from 'openai';

import { createAgent, withStreaming } from '@lostgradient/operative';
import {
  runProviderContract,
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
  type ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import { createModelCatalog } from '@lostgradient/operative/provider-kit';

import { openAIResponsesRows, openAIRows } from '../src/openai-catalog.ts';
import { openaiResponsesProvider } from '../src/openai-definition.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from '../src/openai-responses.ts';
import { createResponsesFake, type ResponsesScript } from './responses-fake.ts';

const TEXT = 'Hello from OpenAI!';

runProviderContract<Record<string, unknown>>({
  definition: openaiResponsesProvider,
  createMockClient() {
    const fake = createResponsesFake([{ text: TEXT }]);
    return {
      client: fake.sdk(),
      get calls() {
        return fake.requests.map((request) => request.body);
      },
    };
  },
  fixtures: {
    name: 'openai-responses',
    rows: openAIResponsesRows(),
    model: 'gpt-4o',
    unknownModel: 'gpt-does-not-exist-in-the-seed',
    text: TEXT,
    readModel: (call) => call['model'],
    readMaximumTokens: (call) => call['max_output_tokens'],
    readToolNames: (call) =>
      (call['tools'] as Array<{ name: string }> | undefined)?.map((tool) => tool.name),
  },
});

const REFUSAL = 'I cannot help with that.';

/** How the Responses vendor ends each stop the suite exercises. */
function stoppedScript(stop: ProviderStoppedKind): Partial<ResponsesScript> {
  switch (stop) {
    case 'output-limit':
      return { status: 'incomplete', incompleteReason: 'max_output_tokens' };
    case 'content-filter':
      return { status: 'incomplete', incompleteReason: 'content_filter' };
    case 'refusal':
      return { text: undefined, refusal: REFUSAL };
    case 'unrecognized':
      return { status: 'incomplete', incompleteReason: 'future_reason' };
    case 'provider-error':
      return { status: 'failed', failure: { code: 'server_error', message: 'The model broke.' } };
    default:
      throw new Error(`the Responses endpoint has no ${stop} stop`);
  }
}

function scriptsFor(
  scenario: ProviderStopScenario,
  stopped: Partial<ResponsesScript>,
): ResponsesScript[] {
  const call = (id: string, note: string) => ({
    id,
    name: scenario.toolName,
    arguments: JSON.stringify({ note }),
  });
  return [
    {
      calls: [call(scenario.toolRound.id, scenario.toolRound.arguments.note)],
      usage: scenario.toolRound.usage,
    },
    {
      text: scenario.stopped.text,
      calls: scenario.withToolCall
        ? [call(scenario.stopped.id, scenario.stopped.arguments.note)]
        : undefined,
      usage: scenario.stopped.usage,
      ...stopped,
    },
  ];
}

function buildersFor(stop: ProviderStoppedKind): ProviderStopBuilders {
  const sdkFor = (scenario: ProviderStopScenario) =>
    createResponsesFake(scriptsFor(scenario, stoppedScript(stop))).sdk();
  return {
    whole: (scenario) =>
      createOpenAIResponsesProvider({ model: 'gpt-4o', client: sdkFor(scenario) }),
    streamed: (scenario) =>
      createOpenAIResponsesProviderStream({ model: 'gpt-4o', client: sdkFor(scenario) }),
  };
}

runProviderStopContract({
  name: 'openai-responses',
  stops: {
    'output-limit': buildersFor('output-limit'),
    'content-filter': buildersFor('content-filter'),
    refusal: buildersFor('refusal'),
    unrecognized: buildersFor('unrecognized'),
    'provider-error': buildersFor('provider-error'),
    // The Responses endpoint has no paused turn.
    paused: 'not-applicable',
  },
  // A cut Responses stream reports no usage to total, so the suite's usage totals cannot hold;
  // responses-turns.test.ts covers the cut stream (AC9).
  noTerminalSignal: 'not-applicable',
  invalidToolArguments: (scenario) =>
    createOpenAIResponsesProvider({
      model: 'gpt-4o',
      client: createResponsesFake(
        scriptsFor(scenario, {
          calls: [
            { id: scenario.stopped.id, name: scenario.toolName, arguments: '{"note": oops}' },
          ],
        }),
      ).sdk(),
    }),
});

describe('a refusal, through an agent', () => {
  for (const [mode, build] of [
    ['whole', (client: OpenAI) => createOpenAIResponsesProvider({ model: 'gpt-4o', client })],
    [
      'streamed',
      (client: OpenAI) =>
        withStreaming(createOpenAIResponsesProviderStream({ model: 'gpt-4o', client })),
    ],
  ] as const) {
    it(`puts the refusal text in the error, ${mode}`, async () => {
      const fake = createResponsesFake([{ refusal: REFUSAL }]);
      const agent = createAgent({ generate: build(fake.sdk()) });

      const result = await agent.run('Go.').result();

      expect(result.finishReason).toBe('error');
      expect(String((result.error as { cause?: Error }).cause?.message)).toContain(REFUSAL);
    });
  }
});

describe('the Responses rows (AC11)', () => {
  const FIXED_NOW = '2026-09-02T12:00:00.000Z';
  const chatRows = openAIRows({ freshness: FIXED_NOW });
  const responsesRows = openAIResponsesRows({ freshness: FIXED_NOW });

  it('has one row per Chat Completions model, on the responses endpoint', () => {
    expect(responsesRows.map((row) => row.model)).toEqual(chatRows.map((row) => row.model));
    for (const row of responsesRows) {
      expect([row.provider, row.endpoint]).toEqual(['openai-responses', 'responses']);
    }
  });

  it('keeps everything but the provider, endpoint, parameters and batches', () => {
    responsesRows.forEach((row, index) => {
      const {
        provider: _provider,
        endpoint: _endpoint,
        parameterCompatibility,
        batchInference,
        ...rest
      } = row;
      const {
        provider: _chatProvider,
        endpoint: _chatEndpoint,
        parameterCompatibility: chatParameters,
        batchInference: _chatBatches,
        ...chatRest
      } = chatRows[index]!;
      expect(rest).toEqual(chatRest);
      expect(parameterCompatibility).toEqual(
        chatParameters.filter((name) => name !== 'stopSequences'),
      );
      expect(parameterCompatibility).not.toContain('stopSequences');
      expect(batchInference).toBe(false);
    });
  });

  it('applies the base URL rule: a custom endpoint is ambiguous in both sets', () => {
    for (const row of openAIResponsesRows({ baseURL: 'https://proxy.invalid/v1' })) {
      expect(row.endpointAmbiguous).toBe(true);
      expect(row.availability).toBe('unknown');
    }
  });

  it('leaves openAIRows as it was, and one catalog accepts both sets', () => {
    expect(
      chatRows.every((row) => row.provider === 'openai' && row.endpoint === 'chat.completions'),
    ).toBe(true);
    const catalog = createModelCatalog({ descriptors: [...chatRows, ...responsesRows] });
    expect(catalog.descriptors).toHaveLength(chatRows.length + responsesRows.length);
  });
});

describe('the package root (AC1)', () => {
  it('exports the Responses factories, definition, rows and client types', async () => {
    const root = await import('../src/index.ts');
    expect(typeof root.createOpenAIResponsesProvider).toBe('function');
    expect(typeof root.createOpenAIResponsesProviderStream).toBe('function');
    expect(root.openaiResponsesProvider.name).toBe('openai-responses');
    expect(typeof root.openAIResponsesRows).toBe('function');
    expect(typeof root.createOpenAIProvider).toBe('function');
    expect(root.openaiProvider.name).toBe('openai');
  });
});
