/**
 * COR-3029 (OR-1, OR-2, OR-9): the stopped-response contract, run against the real `openai` SDK
 * over a fake `fetch`, plus the in-choice error OpenRouter documents. The suite lives in
 * `@lostgradient/operative/provider-testing`.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming } from '@lostgradient/operative';
import { ProviderError, type GenerateFunction } from '@lostgradient/operative/provider-kit';
import {
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
  type ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import { createOpenRouterProvider, createOpenRouterProviderStream } from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const MODEL = 'anthropic/claude-sonnet-4.5';
const REFUSAL = 'I cannot help with that.';

/** The vendor's `finish_reason` for each stop the suite exercises. */
const FINISH: Readonly<Partial<Record<ProviderStoppedKind, string>>> = {
  'output-limit': 'length',
  'content-filter': 'content_filter',
  // A refusal ends with a plain `stop`: the refusal text is the signal.
  refusal: 'stop',
  'provider-error': 'error',
  unrecognized: 'future_reason',
};

function scriptsFor(scenario: ProviderStopScenario, stopped: Partial<VendorScript>) {
  const call = (id: string, note: string) => ({
    id,
    name: scenario.toolName,
    arguments: JSON.stringify({ note }),
  });
  const round: VendorScript = {
    finish: 'tool_calls',
    calls: [call(scenario.toolRound.id, scenario.toolRound.arguments.note)],
    usage: scenario.toolRound.usage,
  };
  const response: VendorScript = {
    text: scenario.stopped.text,
    calls: scenario.withToolCall
      ? [call(scenario.stopped.id, scenario.stopped.arguments.note)]
      : undefined,
    usage: scenario.stopped.usage,
    ...stopped,
  };
  return [round, response];
}

function stoppedScript(stop: ProviderStoppedKind): Partial<VendorScript> {
  return stop === 'refusal'
    ? { finish: FINISH[stop], text: null, refusal: REFUSAL }
    : { finish: FINISH[stop], nativeFinish: 'native_value' };
}

function buildersFor(stop: ProviderStoppedKind): ProviderStopBuilders {
  const scripts = (scenario: ProviderStopScenario) => scriptsFor(scenario, stoppedScript(stop));
  return {
    whole: (scenario): GenerateFunction =>
      createOpenRouterProvider({
        model: MODEL,
        apiKey: 'sk-or-test',
        fetch: servingScripts(scripts(scenario)),
      }),
    streamed: (scenario) =>
      createOpenRouterProviderStream({
        model: MODEL,
        apiKey: 'sk-or-test',
        fetch: servingScripts(scripts(scenario)),
      }),
  };
}

runProviderStopContract({
  name: 'openrouter',
  stops: {
    'output-limit': buildersFor('output-limit'),
    'content-filter': buildersFor('content-filter'),
    refusal: buildersFor('refusal'),
    'provider-error': buildersFor('provider-error'),
    unrecognized: buildersFor('unrecognized'),
    // Chat Completions has no paused turn.
    paused: 'not-applicable',
  },
  // The stream's body closes with no `finish_reason` chunk: the SDK ends the iteration quietly.
  noTerminalSignal: (scenario) =>
    createOpenRouterProviderStream({
      model: MODEL,
      apiKey: 'sk-or-test',
      fetch: servingScripts(scriptsFor(scenario, { finish: undefined })),
    }),
  invalidToolArguments: (scenario) =>
    createOpenRouterProvider({
      model: MODEL,
      apiKey: 'sk-or-test',
      fetch: servingScripts(
        scriptsFor(scenario, {
          finish: 'tool_calls',
          calls: [
            { id: scenario.stopped.id, name: scenario.toolName, arguments: '{"note": oops}' },
          ],
        }),
      ),
    }),
});

describe('an error OpenRouter puts on the choice, through an agent', () => {
  const usage = { prompt: 20, completion: 7, total: 27 };
  const failing: VendorScript = {
    finish: 'error',
    text: 'Partial answer',
    choiceError: { code: 502, message: 'Upstream provider unavailable' },
    usage,
  };

  for (const [mode, build] of [
    [
      'whole',
      (scripts: VendorScript[]) =>
        createOpenRouterProvider({
          model: MODEL,
          apiKey: 'sk-or-test',
          fetch: servingScripts(scripts),
        }),
    ],
    [
      'streamed',
      (scripts: VendorScript[]) =>
        withStreaming(
          createOpenRouterProviderStream({
            model: MODEL,
            apiKey: 'sk-or-test',
            fetch: servingScripts(scripts),
          }),
        ),
    ],
  ] as const) {
    it(`ends the run in error with a retryable ProviderError carrying the usage, ${mode}`, async () => {
      const agent = createAgent({
        generate: build([failing]),
        tools: {
          record_note: createTool({
            name: 'record_note',
            description: 'Records a note',
            input: z.object({ note: z.string().optional() }),
            execute: async () => 'noted',
          }),
        },
      });

      const result = await agent.run('Go.').result();

      expect(result.finishReason).toBe('error');
      const cause = (result.error as { cause?: unknown }).cause;
      expect(cause).toBeInstanceOf(ProviderError);
      expect(cause).toMatchObject({ statusCode: 502, retryable: true });
      expect((cause as Error).message).toContain('Upstream provider unavailable');
      expect(result.usage).toMatchObject(usage);
    });
  }
});
