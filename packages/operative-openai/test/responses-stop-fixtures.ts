/**
 * The stopped-response contract's fixtures for the Responses endpoint, shared by the API-key and
 * the ChatGPT plan suites: how the vendor ends each stop, over the real SDK on the fake endpoint.
 */
import type OpenAI from 'openai';

import type {
  GenerateFunction,
  StreamingGenerateFunction,
} from '@lostgradient/operative/provider-kit';
import type {
  ProviderStopBuilders,
  ProviderStopFixtures,
  ProviderStopScenario,
  ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import {
  createResponsesFake,
  type ResponsesFakeOptions,
  type ResponsesScript,
} from './responses-fake.ts';

export const REFUSAL = 'I cannot help with that.';

/** How the Responses vendor ends each stop the suite exercises. */
export function stoppedScript(stop: ProviderStoppedKind): Partial<ResponsesScript> {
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

/** The two responses of a scenario: a tool round, then the response under test. */
export function scriptsFor(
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

/** How a suite builds its provider over an SDK client. */
export interface ResponsesProviderBuilder {
  whole(client: OpenAI): GenerateFunction;
  streamed(client: OpenAI): StreamingGenerateFunction;
}

/** The `stops` and `invalidToolArguments` fixtures for one way of building the provider. */
export function responsesStopFixtures(
  build: ResponsesProviderBuilder,
  fakeOptions: ResponsesFakeOptions = {},
): Pick<ProviderStopFixtures, 'stops' | 'invalidToolArguments'> {
  const sdkFor = (scenario: ProviderStopScenario, stopped: Partial<ResponsesScript>) =>
    createResponsesFake(scriptsFor(scenario, stopped), fakeOptions).sdk();
  const buildersFor = (stop: ProviderStoppedKind): ProviderStopBuilders => ({
    whole: (scenario) => build.whole(sdkFor(scenario, stoppedScript(stop))),
    streamed: (scenario) => build.streamed(sdkFor(scenario, stoppedScript(stop))),
  });
  return {
    stops: {
      'output-limit': buildersFor('output-limit'),
      'content-filter': buildersFor('content-filter'),
      refusal: buildersFor('refusal'),
      unrecognized: buildersFor('unrecognized'),
      'provider-error': buildersFor('provider-error'),
      // The Responses endpoint has no paused turn.
      paused: 'not-applicable',
    },
    invalidToolArguments: (scenario) =>
      build.whole(
        sdkFor(scenario, {
          calls: [
            { id: scenario.stopped.id, name: scenario.toolName, arguments: '{"note": oops}' },
          ],
        }),
      ),
  };
}
