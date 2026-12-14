/**
 * COR-3126 AC8, AC3 and AC10: the shared provider contract and the stopped-response contract, run
 * for a ChatGPT plan configuration over the real `openai` SDK on the fake endpoint in its plan
 * mode (which refuses what the plan endpoint refuses), and the whole call collecting a stream.
 */
import { describe, expect, it } from 'bun:test';

import type { ProviderDefinition } from '@lostgradient/operative/provider-kit';
import {
  runProviderContract,
  runProviderStopContract,
} from '@lostgradient/operative/provider-testing';

import { openAIResponsesRows } from '../src/openai-catalog.ts';
import { openaiResponsesProvider } from '../src/openai-definition.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from '../src/openai-responses.ts';
import { createResponsesFake, type ResponsesScript } from './responses-fake.ts';
import { responsesStopFixtures } from './responses-stop-fixtures.ts';

const TEXT = 'Hello from a plan!';
const token = () => 'plan-token';

/** The definition with a token function added to every configuration, as a host on a plan would. */
const planDefinition: ProviderDefinition = {
  name: 'openai-responses',
  generate: (configuration) =>
    openaiResponsesProvider.generate!(
      { ...configuration, token } as Parameters<
        NonNullable<typeof openaiResponsesProvider.generate>
      >[0],
      {},
    ),
  stream: (configuration) =>
    openaiResponsesProvider.stream!(
      { ...configuration, token } as Parameters<
        NonNullable<typeof openaiResponsesProvider.stream>
      >[0],
      {},
    ),
};

runProviderContract<Record<string, unknown>>({
  definition: planDefinition,
  createMockClient() {
    const fake = createResponsesFake([{ text: TEXT }], { plan: true });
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
    // A plan request cannot carry the cap, so the suite asserts none was sent.
    sendsMaximumTokens: false,
    readToolNames: (call) =>
      (call['tools'] as Array<{ name: string }> | undefined)?.map((tool) => tool.name),
  },
});

runProviderStopContract({
  name: 'openai-responses',
  ...responsesStopFixtures(
    {
      whole: (client) => createOpenAIResponsesProvider({ model: 'gpt-4o', client, token }),
      streamed: (client) => createOpenAIResponsesProviderStream({ model: 'gpt-4o', client, token }),
    },
    { plan: true },
  ),
  noTerminalSignal: 'not-applicable',
});

describe('the whole call on a plan (COR-3126 AC3)', () => {
  const script: ResponsesScript = {
    reasoning: [{ id: 'rs_1', encrypted: 'enc-one', summary: ['Weighed it.'] }],
    text: 'Checking.',
    calls: [{ id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' }],
    usage: { prompt: 10, completion: 5, total: 15, cached: 3 },
  };

  it('returns the result the API-key whole path returns for one script', async () => {
    const { Conversation } = await import('conversationalist');
    const { createToolbox } = await import('armorer');
    const conversation = new Conversation();
    conversation.appendUserMessage('Hi');
    const context = { conversation, step: 0, toolbox: createToolbox([]) };

    const apiKey = await createOpenAIResponsesProvider({
      model: 'gpt-4o',
      client: createResponsesFake([script]).sdk(),
    })(context);
    const fake = createResponsesFake([script], { plan: true });
    const plan = await createOpenAIResponsesProvider({
      model: 'gpt-4o',
      client: fake.sdk(),
      token,
    })(context);

    expect(plan).toEqual(apiKey);
    // The plan call streamed: that is the only way the endpoint answers.
    expect(fake.requests[0]!.body['stream']).toBe(true);
  });
});
