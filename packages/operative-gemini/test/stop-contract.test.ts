/**
 * COR-3029 (GEM-1, GEM-2, GEM-3, GEM-5): the stopped-response contract, run against the real
 * `@google/genai` client over a fake `fetch`. The suite lives in
 * `@lostgradient/operative/provider-testing`.
 */
import { describe, expect, it } from 'bun:test';

import { createAgent, withStreaming } from '@lostgradient/operative';
import type {
  GenerateFunction,
  StreamingGenerateFunction,
} from '@lostgradient/operative/provider-kit';
import {
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
  type ProviderStoppedKind,
} from '@lostgradient/operative/provider-testing';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';
import {
  functionCall,
  geminiClient,
  installFetch,
  servingScripts,
  textPart,
  type GenerateScript,
} from './generate-content-fake.ts';

const MODEL = 'gemini-2.5-flash';

/** The vendor's `finishReason` for each stop the suite exercises. */
const FINISH_REASON: Readonly<Partial<Record<ProviderStoppedKind, string>>> = {
  'output-limit': 'MAX_TOKENS',
  'content-filter': 'SAFETY',
  'provider-error': 'MALFORMED_FUNCTION_CALL',
  unrecognized: 'FUTURE_REASON',
};

function scriptsFor(scenario: ProviderStopScenario, stopped: Partial<GenerateScript>) {
  const call = (note: string) => functionCall(scenario.toolName, { note });
  const usage = (value: { prompt: number; completion: number }) => ({
    prompt: value.prompt,
    candidates: value.completion,
  });
  const round: GenerateScript = {
    parts: [call(scenario.toolRound.arguments.note)],
    finishReason: 'STOP',
    usage: usage(scenario.toolRound.usage),
  };
  const response: GenerateScript = {
    parts: [
      textPart(scenario.stopped.text),
      ...(scenario.withToolCall ? [call(scenario.stopped.arguments.note)] : []),
    ],
    usage: usage(scenario.stopped.usage),
    ...stopped,
  };
  return [round, response];
}

/** Routes the SDK's requests to the scripts before every call, then calls the provider. */
function serving<Generate extends (context: never) => Promise<unknown>>(
  scripts: GenerateScript[],
  build: (client: ReturnType<typeof geminiClient>) => Generate,
): Generate {
  const generate = build(geminiClient());
  const served = servingScripts(scripts);
  return ((context: never) => {
    installFetch(served);
    return generate(context);
  }) as Generate;
}

function buildersFor(stop: ProviderStoppedKind): ProviderStopBuilders {
  const scripts = (scenario: ProviderStopScenario) =>
    scriptsFor(scenario, { finishReason: FINISH_REASON[stop] });
  return {
    whole: (scenario): GenerateFunction =>
      serving(scripts(scenario), (client) => createGeminiProvider({ model: MODEL, client })),
    streamed: (scenario): StreamingGenerateFunction =>
      serving(scripts(scenario), (client) => createGeminiProviderStream({ model: MODEL, client })),
  };
}

runProviderStopContract({
  name: 'gemini',
  stops: {
    'output-limit': buildersFor('output-limit'),
    'content-filter': buildersFor('content-filter'),
    'provider-error': buildersFor('provider-error'),
    unrecognized: buildersFor('unrecognized'),
    // Gemini has no refusal or paused-turn finish reason.
    refusal: 'not-applicable',
    paused: 'not-applicable',
  },
  // The stream's last chunk carries the usage but no `finishReason`: it closes cleanly regardless.
  noTerminalSignal: (scenario) =>
    serving(scriptsFor(scenario, { finishReason: undefined }), (client) =>
      createGeminiProviderStream({ model: MODEL, client }),
    ),
  invalidToolArguments: 'not-applicable',
});

describe('a prompt Gemini blocks, or a response with no candidate, through an agent', () => {
  const cases: Array<[string, GenerateScript, string]> = [
    [
      'a blocked prompt',
      {
        promptFeedback: { blockReason: 'PROHIBITED_CONTENT', blockReasonMessage: 'Not allowed' },
        usage: { prompt: 20, candidates: 0 },
      },
      'PROHIBITED_CONTENT',
    ],
    ['an empty candidates array', { noCandidates: true, usage: { prompt: 20, candidates: 0 } }, ''],
  ];
  for (const [label, script, mention] of cases) {
    for (const mode of ['whole', 'streamed'] as const) {
      it(`fails ${label} typed, with the usage, ${mode}`, async () => {
        const generate =
          mode === 'whole'
            ? serving([script], (client) => createGeminiProvider({ model: MODEL, client }))
            : withStreaming(
                serving([script], (client) => createGeminiProviderStream({ model: MODEL, client })),
              );

        const result = await createAgent({ generate }).run('Go.').result();

        expect(result.finishReason).toBe('error');
        const cause = (result.error as { cause?: unknown }).cause;
        expect(cause).toMatchObject({ name: 'ProviderContractError' });
        expect((cause as Error).message).toContain(mention);
        expect(result.usage.prompt).toBe(20);
      });
    }
  }
});
