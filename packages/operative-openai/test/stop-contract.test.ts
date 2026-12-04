/**
 * COR-3029 (OAI-1, OAI-6): the stopped-response contract, run against the real `openai` SDK over a
 * fake `fetch`. The suite lives in `@lostgradient/operative/provider-testing`.
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createAgent, withStreaming } from '@lostgradient/operative';
import type { GenerateFunction } from '@lostgradient/operative/provider-kit';
import {
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
  type ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import { createOpenAIProvider, createOpenAIProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';

/** The vendor's `finish_reason` for each stop the suite exercises. */
const FINISH: Readonly<Partial<Record<ProviderStoppedKind, string>>> = {
  'output-limit': 'length',
  'content-filter': 'content_filter',
  // A refusal ends with a plain `stop`: the refusal text is the signal.
  refusal: 'stop',
  unrecognized: 'future_reason',
};

const REFUSAL = 'I cannot help with that.';

function noteTool(notes: string[]) {
  return createTool({
    name: 'record_note',
    description: 'Records a note',
    input: z.object({ note: z.string().optional() }),
    execute: async ({ note }) => {
      notes.push(note ?? '(no note)');
      return 'noted';
    },
  });
}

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
    : { finish: FINISH[stop] };
}

function buildersFor(stop: ProviderStoppedKind): ProviderStopBuilders {
  const scripts = (scenario: ProviderStopScenario) => scriptsFor(scenario, stoppedScript(stop));
  return {
    whole: (scenario): GenerateFunction =>
      createOpenAIProvider({
        model: 'gpt-4o',
        client: sdkOver(servingScripts(scripts(scenario))),
      }),
    streamed: (scenario) =>
      createOpenAIProviderStream({
        model: 'gpt-4o',
        client: sdkOver(servingScripts(scripts(scenario))),
      }),
  };
}

describe('a refusal, through an agent', () => {
  const refusalScenario = scriptsFor(
    {
      stop: 'refusal',
      withToolCall: false,
      toolName: 'record_note',
      toolRound: {
        id: 'call_round',
        arguments: { note: 'first' },
        usage: { prompt: 1, completion: 1, total: 2 },
      },
      stopped: {
        id: 'call_stopped',
        arguments: { note: 'second' },
        text: '',
        usage: { prompt: 1, completion: 1, total: 2 },
      },
    },
    stoppedScript('refusal'),
  );

  for (const [mode, build] of [
    [
      'whole',
      () =>
        createOpenAIProvider({
          model: 'gpt-4o',
          client: sdkOver(servingScripts(refusalScenario)),
        }),
    ],
    [
      'streamed',
      () =>
        withStreaming(
          createOpenAIProviderStream({
            model: 'gpt-4o',
            client: sdkOver(servingScripts(refusalScenario)),
          }),
        ),
    ],
  ] as const) {
    it(`puts the refusal text in the error, ${mode}`, async () => {
      const agent = createAgent({
        generate: build(),
        tools: { record_note: noteTool([]) },
      });

      const result = await agent.run('Go.').result();

      expect(result.finishReason).toBe('error');
      expect(String((result.error as { cause?: Error }).cause?.message)).toContain(REFUSAL);
    });
  }
});

runProviderStopContract({
  name: 'openai',
  stops: {
    'output-limit': buildersFor('output-limit'),
    'content-filter': buildersFor('content-filter'),
    refusal: buildersFor('refusal'),
    unrecognized: buildersFor('unrecognized'),
    // Chat Completions has no paused turn and no in-body provider error finish.
    paused: 'not-applicable',
    'provider-error': 'not-applicable',
  },
  // The stream's body closes with no `finish_reason` chunk: the SDK ends the iteration quietly.
  noTerminalSignal: (scenario) =>
    createOpenAIProviderStream({
      model: 'gpt-4o',
      client: sdkOver(servingScripts(scriptsFor(scenario, { finish: undefined }))),
    }),
  invalidToolArguments: (scenario) =>
    createOpenAIProvider({
      model: 'gpt-4o',
      client: sdkOver(
        servingScripts(
          scriptsFor(scenario, {
            finish: 'tool_calls',
            calls: [
              { id: scenario.stopped.id, name: scenario.toolName, arguments: '{"note": oops}' },
            ],
          }),
        ),
      ),
    }),
});
