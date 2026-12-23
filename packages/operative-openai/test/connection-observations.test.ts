/**
 * COR-3232: what a run observes of a model call that did not return, through the OpenAI connection
 * and the plan provider. A call the endpoint rejected, and one refused before any request, is
 * `failed`; a lost connection says only that nothing came back, so it stays `started`.
 */
import { describe, expect, it } from 'bun:test';

import { createToolbox } from 'armorer';
import { Conversation } from 'conversationalist';
import OpenAI from 'openai';

import {
  createActiveRun,
  createSemanticEventExporter,
  noToolCalls,
  type GenerateFunction,
} from '@lostgradient/operative';

import { createOpenAIResponsesConnection } from '@lostgradient/operative-openai/connection';
import { createOpenAIResponsesProvider } from '../src/openai-responses.ts';

import { createHost, createWorld, KEY_BASE_URL, PLAN_BASE_URL } from './connection-host.ts';
import { createResponsesFake, failureResponse, type ResponsesAnswer } from './responses-fake.ts';

/** The revision 2 outcomes a run over `generate` exports for its calls. */
async function observedOutcomes(generate: GenerateFunction): Promise<string[]> {
  const outcomes: string[] = [];
  const exporter = createSemanticEventExporter({
    write(observation) {
      if (observation.kind === 'event-v2' && observation.event.kind === 'model') {
        outcomes.push(observation.event.observation.outcome);
      }
    },
  });
  await createActiveRun(
    {
      generate,
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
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
          }),
        },
      },
    },
  ).result;
  await exporter.flush();
  return outcomes;
}

function connected(mode: 'plan' | 'api-key', answers: readonly ResponsesAnswer[]) {
  const world = createWorld();
  world.serve(mode === 'plan' ? PLAN_BASE_URL : KEY_BASE_URL, answers);
  const host = createHost({ mode });
  const connection = createOpenAIResponsesConnection({
    admission: host.admission,
    connection: host.connection,
    request: host.request,
    fetch: world.fetch,
    planBaseURL: PLAN_BASE_URL,
    apiKeyBaseURL: KEY_BASE_URL,
  });
  return { world, host, generate: connection.generate({ model: 'gpt-5' }) };
}

const rejection = (status: number) => () => failureResponse(status, { error: { message: 'No.' } });

describe.each(['plan', 'api-key'] as const)('a call through a %s connection', (mode) => {
  it.each([400, 401, 429, 500])('is failed when the endpoint answers HTTP %d', async (status) => {
    const { generate } = connected(mode, [rejection(status)]);
    expect(await observedOutcomes(generate)).toEqual(['started', 'failed']);
  });

  it('is failed when the admission refuses it, having sent nothing', async () => {
    const { world, generate } = connected(mode, [rejection(400), { text: 'never' }]);
    await observedOutcomes(generate);
    // The first failure spent the selection.
    expect(await observedOutcomes(generate)).toEqual(['started', 'failed']);
    expect(world.sent).toHaveLength(1);
  });

  it('is failed when a request is refused at the last moment, having sent nothing', async () => {
    const { world, host, generate } = connected(mode, [{ text: 'never' }]);
    host.state.onRead = () => {
      if (host.reads.length === 2) host.state.environment = 'saas';
    };
    expect(await observedOutcomes(generate)).toEqual(['started', 'failed']);
    expect(world.sent).toEqual([]);
  });

  it('stays open when the connection is lost', async () => {
    const { world, generate } = connected(mode, [{ text: 'never' }]);
    world.intercept(async () => {
      throw new TypeError('connection reset');
    });
    expect(await observedOutcomes(generate)).toEqual(['started']);
  });
});

describe('a plan failure with no HTTP status', () => {
  const inStream = {
    status: 'failed',
    failure: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Out.' },
  };

  it('is failed when the stream says so, through the connection', async () => {
    const { generate } = connected('plan', [inStream]);
    expect(await observedOutcomes(generate)).toEqual(['started', 'failed']);
  });

  it.each([
    { failure: 'a failure inside the stream', token: () => 'token' },
    { failure: 'a missing token, so no request', token: () => '' },
  ])('is failed for $failure, from the provider itself', async ({ token }) => {
    const fake = createResponsesFake([inStream], { plan: true });
    const generate = createOpenAIResponsesProvider({
      model: 'gpt-5',
      client: new OpenAI({
        apiKey: 'chatgpt-plan',
        baseURL: PLAN_BASE_URL,
        fetch: fake.fetch as unknown as typeof fetch,
        maxRetries: 0,
      }),
      token,
    });
    expect(await observedOutcomes(generate)).toEqual(['started', 'failed']);
  });
});
