/**
 * COR-3029 (ANT-1, ANT-4): the stopped-response contract, run against the real `@anthropic-ai/sdk`
 * over a fake `fetch`. The suite lives in `@lostgradient/operative/provider-testing`.
 */
import { describe, expect, it } from 'bun:test';

import { createAgent, withStreaming } from '@lostgradient/operative';
import type { GenerateFunction } from '@lostgradient/operative/provider-kit';
import {
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
  type ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import { createAnthropicProvider, createAnthropicProviderStream } from '../src/index.ts';
import {
  sdkOver,
  servingScripts,
  textBlock,
  toolUse,
  type MessageScript,
} from './messages-fake.ts';

const MODEL = 'claude-sonnet-4-5';

/** The vendor's `stop_reason` for each stop the suite exercises. */
const STOP_REASON: Readonly<Partial<Record<ProviderStoppedKind, string>>> = {
  'output-limit': 'max_tokens',
  refusal: 'refusal',
  paused: 'pause_turn',
  unrecognized: 'future_reason',
};

function scriptsFor(scenario: ProviderStopScenario, stopped: Partial<MessageScript>) {
  const call = (id: string, note: string) => toolUse(id, { note });
  const usage = (value: { prompt: number; completion: number }) => ({
    input: value.prompt,
    output: value.completion,
  });
  const round: MessageScript = {
    content: [call(scenario.toolRound.id, scenario.toolRound.arguments.note)],
    stopReason: 'tool_use',
    usage: usage(scenario.toolRound.usage),
  };
  const response: MessageScript = {
    content: [
      textBlock(scenario.stopped.text),
      ...(scenario.withToolCall
        ? [call(scenario.stopped.id, scenario.stopped.arguments.note)]
        : []),
    ],
    usage: usage(scenario.stopped.usage),
    ...stopped,
  };
  return [round, response];
}

function buildersFor(stop: ProviderStoppedKind): ProviderStopBuilders {
  const scripts = (scenario: ProviderStopScenario) =>
    scriptsFor(scenario, { stopReason: STOP_REASON[stop] });
  return {
    whole: (scenario): GenerateFunction =>
      createAnthropicProvider({
        model: MODEL,
        client: sdkOver(servingScripts(scripts(scenario))),
      }),
    streamed: (scenario) =>
      createAnthropicProviderStream({
        model: MODEL,
        client: sdkOver(servingScripts(scripts(scenario))),
      }),
  };
}

runProviderStopContract({
  name: 'anthropic',
  stops: {
    'output-limit': buildersFor('output-limit'),
    refusal: buildersFor('refusal'),
    paused: buildersFor('paused'),
    unrecognized: buildersFor('unrecognized'),
    // The Messages API has no content filter or provider-error stop reason.
    'content-filter': 'not-applicable',
    'provider-error': 'not-applicable',
  },
  // The stream's body closes after its blocks, with no `message_delta`: no stop reason arrived.
  noTerminalSignal: (scenario) =>
    createAnthropicProviderStream({
      model: MODEL,
      client: sdkOver(servingScripts(scriptsFor(scenario, { noTerminal: true }))),
    }),
  invalidToolArguments: 'not-applicable',
});

describe('the stop reasons the SDK lists beyond max_tokens, through an agent', () => {
  for (const stopReason of ['model_context_window_exceeded', null]) {
    for (const mode of ['whole', 'streamed'] as const) {
      // A streamed `null` is a `message_delta` that carries no reason, which is no terminal signal;
      // either way the run fails typed and the text is not committed as an answer.
      it(`fails the run typed on stop_reason ${String(stopReason)}, ${mode}`, async () => {
        const served = servingScripts([
          { content: [textBlock('Partial')], stopReason, usage: { input: 20, output: 7 } },
        ]);
        const generate =
          mode === 'whole'
            ? createAnthropicProvider({ model: MODEL, client: sdkOver(served) })
            : withStreaming(
                createAnthropicProviderStream({ model: MODEL, client: sdkOver(served) }),
              );

        const result = await createAgent({ generate }).run('Go.').result();

        expect(result.finishReason).toBe('error');
        expect(result.usage.total).toBe(27);
        expect(result.content).not.toContain('Partial');
      });
    }
  }
});
