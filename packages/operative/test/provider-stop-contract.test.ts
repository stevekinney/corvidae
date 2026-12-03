import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, it } from 'bun:test';

import {
  checkProviderInvalidToolArguments,
  checkProviderStoppedRun,
  runProviderStopContract,
  type ProviderStopBuilders,
  type ProviderStopScenario,
} from '../src/provider-testing.ts';
import { isProviderContractError } from '../src/providers/errors.ts';
import {
  assertProviderStop,
  ProviderStopError,
  type ProviderStop,
} from '../src/providers/provider-stop.ts';
import { withStreaming } from '../src/streaming.ts';
import type {
  GenerateFunction,
  GenerateResponse,
  StreamingGenerateFunction,
} from '../src/types.ts';

/** A fake vendor's response: its own finish value (or none), text, one optional call, usage. */
interface VendorResponse {
  readonly finish: string | undefined;
  readonly text: string;
  readonly call?: { readonly id: string; readonly arguments: string };
  readonly usage: GenerateResponse['usage'];
}

const VENDOR_FINISH: Readonly<Record<string, ProviderStop>> = {
  end: 'stop',
  tools: 'tool-calls',
  max: 'output-limit',
  filtered: 'content-filter',
  refused: 'refusal',
  paused: 'paused',
  failed: 'provider-error',
};

const VENDOR_VALUE_BY_STOP: Readonly<Record<string, string | undefined>> = {
  'tool-calls': 'tools',
  'output-limit': 'max',
  'content-filter': 'filtered',
  refusal: 'refused',
  paused: 'paused',
  'provider-error': 'failed',
  unrecognized: 'something-new',
  'no-terminal-signal': undefined,
};

function vendorResponses(
  scenario: ProviderStopScenario,
  invalidArguments = false,
): VendorResponse[] {
  const round: VendorResponse = {
    finish: 'tools',
    text: '',
    call: { id: scenario.toolRound.id, arguments: JSON.stringify(scenario.toolRound.arguments) },
    usage: scenario.toolRound.usage,
  };
  const stopped: VendorResponse = {
    finish: VENDOR_VALUE_BY_STOP[scenario.stop],
    text: scenario.stopped.text,
    ...(scenario.withToolCall
      ? {
          call: {
            id: scenario.stopped.id,
            arguments: invalidArguments
              ? '{"note": "sec'
              : JSON.stringify(scenario.stopped.arguments),
          },
        }
      : {}),
    usage: scenario.stopped.usage,
  };
  return [round, stopped];
}

/** What a vendor response becomes. `keepStop` false is the defect: the finish value is dropped. */
function adapt(
  vendor: VendorResponse,
  options: { keepStop: boolean; stream: boolean },
): GenerateResponse {
  const toolCalls = vendor.call === undefined ? [] : [vendor.call];
  if (options.keepStop) {
    const stop: ProviderStop =
      vendor.finish === undefined
        ? 'no-terminal-signal'
        : (VENDOR_FINISH[vendor.finish] ?? 'unrecognized');
    assertProviderStop({
      provider: 'fake',
      stop,
      rawStop: vendor.finish,
      usage: vendor.usage,
      toolCallCount: toolCalls.length,
    });
  }
  return {
    content: vendor.text,
    toolCalls: toolCalls.map((call) => ({
      id: call.id,
      name: 'record_note',
      arguments: options.keepStop ? parseStrict(call.arguments) : parseLoose(call.arguments),
    })),
    usage: vendor.usage,
  };
}

function parseStrict(text: string): unknown {
  return JSON.parse(text);
}

function parseLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function fakeBuilders(keepStop: boolean): ProviderStopBuilders {
  const sequence = (scenario: ProviderStopScenario, stream: boolean) => {
    const queue = vendorResponses(scenario);
    return async () => {
      const next = queue.shift();
      if (next === undefined) throw new Error('the fake ran out of responses');
      return adapt(next, { keepStop, stream });
    };
  };
  return {
    whole: (scenario): GenerateFunction => sequence(scenario, false),
    streamed: (scenario): StreamingGenerateFunction => sequence(scenario, true),
  };
}

function fakeFixtures(keepStop: boolean) {
  const builders = fakeBuilders(keepStop);
  return {
    name: keepStop ? 'fake adapter' : 'fake adapter that drops the stop',
    stops: {
      'output-limit': builders,
      'content-filter': builders,
      refusal: builders,
      paused: builders,
      'provider-error': builders,
      unrecognized: builders,
    },
    noTerminalSignal: builders.streamed,
    invalidToolArguments: (scenario: ProviderStopScenario) => {
      const queue = vendorResponses(scenario, true);
      return async () => {
        const next = queue.shift();
        if (next === undefined) throw new Error('the fake ran out of responses');
        return adapt({ ...next, finish: next.finish }, { keepStop, stream: false });
      };
    },
  } as const;
}

// An adapter that uses the helper correctly passes the whole suite.
runProviderStopContract(fakeFixtures(true));

describe('the stop suite catches an adapter that drops the stop reason', () => {
  const droppingBuilders = fakeBuilders(false);
  const scenario: ProviderStopScenario = {
    stop: 'output-limit',
    withToolCall: true,
    toolName: 'record_note',
    toolRound: {
      id: 'call_round',
      arguments: { note: 'first' },
      usage: { prompt: 10, completion: 5, total: 15 },
    },
    stopped: {
      id: 'call_stopped',
      arguments: { note: 'second' },
      text: 'cut off',
      usage: { prompt: 20, completion: 7, total: 27 },
    },
  };

  it('fails a capped response, whole', async () => {
    const failure = await rejectionOf(
      checkProviderStoppedRun((counted) => {
        const generate = droppingBuilders.whole(scenario);
        return (context) => {
          counted.calls += 1;
          return generate(context);
        };
      }),
    );

    expect(failure).toBeInstanceOf(Error);
  });

  it('fails a streamed response with no terminal signal', async () => {
    const failure = await rejectionOf(
      checkProviderStoppedRun((counted) =>
        withStreaming((context) => {
          counted.calls += 1;
          return droppingBuilders.streamed({ ...scenario, stop: 'no-terminal-signal' })(context);
        }),
      ),
    );

    expect(failure).toBeInstanceOf(Error);
  });

  it('fails a tool call with unparseable arguments that runs as {}', async () => {
    const dropping = fakeFixtures(false);
    const failure = await rejectionOf(
      checkProviderInvalidToolArguments(() =>
        dropping.invalidToolArguments({ ...scenario, stop: 'tool-calls' }),
      ),
    );

    expect(failure).toBeInstanceOf(Error);
  });
});

describe('assertProviderStop', () => {
  const base = { provider: 'fake', rawStop: 'raw', usage: { prompt: 1, completion: 2, total: 3 } };

  it('returns for the two normal stops', () => {
    expect(() => assertProviderStop({ ...base, stop: 'stop', toolCallCount: 0 })).not.toThrow();
    expect(() =>
      assertProviderStop({ ...base, stop: 'tool-calls', toolCallCount: 2 }),
    ).not.toThrow();
  });

  it('throws a contract error carrying usage, the normalized stop and the raw value', () => {
    let thrown: unknown;
    try {
      assertProviderStop({ ...base, stop: 'content-filter', toolCallCount: 2 });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ProviderStopError);
    expect(isProviderContractError(thrown)).toBe(true);
    const error = thrown as ProviderStopError;
    expect(error.retryable).toBe(false);
    expect(error.usage).toEqual(base.usage);
    expect(error.stop).toBe('content-filter');
    expect(error.rawStop).toBe('raw');
    expect(error.message).toContain('2 tool call(s) were discarded unexecuted');
  });

  it('keeps the truncated-stream reason for the output limit', () => {
    expect(() => assertProviderStop({ ...base, stop: 'output-limit', toolCallCount: 0 })).toThrow(
      expect.objectContaining({ reason: 'truncated-stream' }),
    );
  });
});
