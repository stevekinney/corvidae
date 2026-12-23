/**
 * COR-3232 — revision 2 model observations, one test or table row for each situation of the issue's
 * outcome matrix that a run held in memory can show. A real provider is replaced by a counting fake
 * `generate`. The durable restarts are in `semantic-model-observations-recovery.test.ts`.
 */
import { semanticModelCallKey } from '@lostgradient/backchannel/semantic-events';
import {
  readSemanticEvent,
  SemanticEventV2Schema,
  type SemanticEventV2,
} from '@lostgradient/backchannel/semantic-events-v2';
import { createManualRuntimeServices, HookRegistry } from '@lostgradient/lifecycle';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { noToolCalls } from './conditions/predicates';
import { createActiveRun } from './create-run';
import type { OperativeHookMap } from './hooks';
import { ProviderContractError, ProviderError, ToolCallParseError } from './providers/errors';
import { createFalloverGenerate } from './providers/fallover/index';
import { ProviderStopError } from './providers/provider-stop';
import {
  createSemanticEventExporter,
  observeSemanticExecution,
  type SemanticEventExporter,
  type SemanticExecutionObservation,
} from './semantic-events';
import {
  createModelObserver,
  observedGenerate,
  stepExecutionReader,
  type SemanticDispatch,
  type SemanticDispatchDescription,
  type SemanticDispatchSource,
} from './semantic-model-observations';
import type { GenerateContext, GenerateFunction, GenerateResponse, RunOptions } from './types';

type ModelEvent = Extract<SemanticEventV2, { kind: 'model' }>;

const description = {
  billing: 'api-key',
  purpose: 'model-inference',
  senderClaim: { runtime: 'hosted' },
} as const;

const reported = {
  ...description,
  usage: {
    inputTokens: 'provider-reported',
    outputTokens: 'provider-reported',
    cachedInputTokens: 'provider-reported',
  },
} as const;

const unknownUsage = {
  inputTokens: { source: 'unknown' },
  outputTokens: { source: 'unknown' },
  cachedInputTokens: { source: 'unknown' },
  reasoningTokens: { source: 'unknown' },
} as const;

const answer: GenerateResponse = {
  content: 'answer',
  toolCalls: [],
  usage: { prompt: 10, completion: 2, total: 16, cacheReadTokens: 4, reportedCost: 0.04 },
};

interface Scenario {
  readonly generate?: GenerateFunction;
  readonly source?: SemanticDispatchSource;
  readonly run?: Partial<Omit<RunOptions, 'conversation'>> & { conversation?: Conversation };
  readonly exporter?: SemanticEventExporter;
  readonly observations?: SemanticExecutionObservation[];
  readonly includeCost?: boolean;
  readonly deadlineMilliseconds?: number;
}

function start(scenario: Scenario = {}) {
  const observations = scenario.observations ?? [];
  const exporter =
    scenario.exporter ??
    createSemanticEventExporter({
      write(observation) {
        observations.push(observation);
      },
    });
  const run = createActiveRun(
    {
      generate: scenario.generate ?? (async () => answer),
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen: noToolCalls(),
      ...scenario.run,
    } as RunOptions,
    undefined,
    {
      semanticEvents: {
        exporter,
        scope: 'host',
        includeCost: scenario.includeCost ?? false,
        revision2: {
          describeDispatch: scenario.source ?? (() => reported),
          deadlineMilliseconds: scenario.deadlineMilliseconds,
        },
      },
    },
  );
  return { run, exporter, observations };
}

async function observe(scenario: Scenario = {}) {
  const started = start(scenario);
  const result = await started.run.result;
  await started.exporter.flush();
  return { ...started, result, events: modelEvents(started.observations) };
}

function modelEvents(observations: readonly SemanticExecutionObservation[]): ModelEvent[] {
  return observations.flatMap((entry) =>
    entry.kind === 'event-v2' && entry.event.kind === 'model' ? [entry.event] : [],
  );
}

const outcomes = (events: readonly ModelEvent[]) =>
  events.map((event) => event.observation.outcome);
const callKey = (event: ModelEvent) => semanticModelCallKey('producer', event);

describe('the revision 2 wire format', () => {
  const funding = [
    { fixture: 'plan', billing: 'plan', runtime: 'hosted' },
    { fixture: 'API key', billing: 'api-key', runtime: 'hosted' },
    { fixture: 'platform', billing: 'platform', runtime: 'customer-managed' },
    { fixture: 'local', billing: 'none', runtime: 'local' },
  ] as const;
  const cases = funding.flatMap((row) =>
    (['model-inference', 'agent-harness'] as const).map((purpose) => ({ ...row, purpose })),
  );

  it.each(cases)('accepts a $fixture call for $purpose', async ({ billing, runtime, purpose }) => {
    const { events } = await observe({
      source: () => ({ billing, purpose, senderClaim: { runtime } }),
    });
    expect(outcomes(events)).toEqual(['started', 'succeeded']);
    for (const event of events) {
      expect(SemanticEventV2Schema.safeParse(event).success).toBe(true);
      expect(readSemanticEvent(JSON.parse(JSON.stringify(event)))).toMatchObject({
        ok: true,
        revision: 2,
      });
      expect(event.observation).toMatchObject({ billing, purpose, senderClaim: { runtime } });
      expect(event.phase).toBe('provisional');
    }
  });

  it('gives one call one key and two events, and tool events the same revision', async () => {
    const lookup = createTool({
      name: 'lookup',
      description: 'Look something up',
      input: z.object({}),
      execute: async () => 'found',
    });
    const { events, observations } = await observe({
      run: { toolbox: createToolbox([lookup]) },
      generate: async ({ step }) =>
        step === 0 ? { content: '', toolCalls: [{ name: 'lookup', arguments: {} }] } : answer,
    });
    const [first, second, third, fourth] = events;
    expect(callKey(second!)).toBe(callKey(first!));
    expect(callKey(fourth!)).toBe(callKey(third!));
    expect(callKey(third!)).not.toBe(callKey(first!));
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 1, 2]);
    expect(new Set(events.map((event) => event.eventId)).size).toBe(4);
    const all = observations.flatMap((entry) => (entry.kind === 'event-v2' ? [entry.event] : []));
    expect(all.filter((event) => event.kind === 'tool')).toHaveLength(2);
    expect(observations.some((entry) => entry.kind === 'event')).toBe(false);
  });

  it('tells two runs under one id apart by the execution token, read once', async () => {
    let reads = 0;
    const engine = (token: string) => ({
      get: async () => {
        reads += 1;
        return { workflowExecutionToken: token };
      },
      getCurrentCheckpointStep: async () => 3,
      getTimeline: async () => [{ step: 3, operationLabel: 'step-0' }],
    });
    const first = stepExecutionReader(engine('first'), 'run');
    const second = stepExecutionReader(engine('second'), 'run');
    expect(await first.current()).not.toBe(await second.current());
    const saved = await first.saved();
    const current = await first.current();
    expect(current).toBeDefined();
    expect(saved(0)).toBe(current);
    expect(saved(1)).toBeUndefined();
    expect(reads).toBe(2);
  });

  it('names a call with the cursor held as it is asked, not after the token answers', async () => {
    let cursor = 3;
    const token = Promise.withResolvers<{ workflowExecutionToken: string }>();
    const reader = stepExecutionReader(
      {
        get: () => token.promise,
        getCurrentCheckpointStep: async () => cursor,
        getTimeline: async () => [],
      },
      'run',
    );
    const asked = reader.current();
    cursor = 4;
    token.resolve({ workflowExecutionToken: 'token' });
    expect(await asked).toBe(JSON.stringify(['token', 3]));
  });

  it('reads the execution token again after a read that failed', async () => {
    let reads = 0;
    const reader = stepExecutionReader(
      {
        get: async () => {
          reads += 1;
          if (reads === 1) throw new Error('unavailable');
          return { workflowExecutionToken: 'token' };
        },
        getCurrentCheckpointStep: async () => 3,
        getTimeline: async () => [],
      },
      'run',
    );
    expect(await throwingRejectionOf(reader.current())).toThrow('unavailable');
    expect(await reader.current()).toBe(JSON.stringify(['token', 3]));
  });

  it('reads the counts of an answer whose `unstated` is not a list, and throws nothing', async () => {
    const { events, call } = observerOf({ options: { describeDispatch: () => reported } });
    await call({ ...answer, usage: { ...answer.usage!, unstated: 5 as never } });
    await waitUntil(() => events.length === 2);
    const succeeded = events[1] as ModelEvent;
    expect(succeeded.observation.usage.outputTokens).toEqual({
      source: 'provider-reported',
      tokens: 2,
    });
  });

  it('gives the host the run, step, call identity and redacted labels, frozen', async () => {
    const asked: SemanticDispatch[] = [];
    const { events, run } = await observe({
      source: (dispatch) => {
        asked.push(dispatch);
        return reported;
      },
    });
    expect(asked.map((dispatch) => dispatch.phase)).toEqual(['started', 'succeeded']);
    expect(asked[0]).toEqual({
      run: { scope: 'host', id: run.runId },
      step: 0,
      dispatch: { streamId: events[0]!.streamId, observationId: 'model' },
      phase: 'started',
      provider: 'redacted',
      model: 'redacted',
    });
    expect(Object.isFrozen(asked[0])).toBe(true);
    expect(Object.isFrozen(asked[0]!.dispatch)).toBe(true);
  });

  /** A model observer on its own, over a step execution the test names. */
  function observerOf(
    overrides: Partial<Parameters<typeof createModelObserver>[1]> & {
      execution?: () => string;
    } = {},
  ) {
    const emitter = {};
    const events: SemanticEventV2[] = [];
    const unconfirmed: number[] = [];
    const reads = { current: 0, saved: 0 };
    const { execution = () => 'execution', ...rest } = overrides;
    const observer = createModelObserver(emitter, {
      run: { scope: 'host', id: 'run' },
      identity: { run: { kind: 'agent-run', scope: 'host', id: 'run' } },
      incarnation: 'unused',
      runtime: createManualRuntimeServices(),
      options: { describeDispatch: () => description },
      readStepExecution: {
        current: async () => {
          reads.current += 1;
          return execution();
        },
        saved: async () => {
          reads.saved += 1;
          const latest = execution();
          return () => latest;
        },
      },
      label: () => 'redacted',
      offer: (event) => events.push(event),
      reject: () => {},
      unconfirmed: (steps) => unconfirmed.push(steps),
      pending: () => {},
      ...rest,
    });
    const context = { conversation: new Conversation() } as GenerateContext;
    const call = (response: GenerateResponse = answer) =>
      observedGenerate(emitter, async () => response)(context);
    const savedSteps = async () => [0];
    const phases = () => events.map((event) => event.phase);
    return { emitter, observer, events, unconfirmed, reads, call, savedSteps, phases };
  }

  it('names a step’s execution once, so a late retry cannot take a later one', async () => {
    let executions = 0;
    const { emitter, observer, events, reads, call } = observerOf({
      execution: () => `execution-${++executions}`,
    });
    await call();
    await call();
    await waitUntil(() => events.length === 4);
    expect(reads.current).toBe(1);
    observer.began(0);
    // Named as the step starts, before its hooks can hold it past a later execution.
    expect(reads.current).toBe(2);
    await call();
    await waitUntil(() => events.length === 6);
    expect(reads.current).toBe(2);
    observer.stop();
    const generate = async () => answer;
    expect(observedGenerate(emitter, generate)).toBe(generate);
  });

  it('commits no call of an execution other than the one that saved the step', async () => {
    let latest = 'execution-1';
    const { observer, events, unconfirmed, call, savedSteps, phases } = observerOf({
      execution: () => latest,
    });
    await call();
    await waitUntil(() => events.length === 2);
    latest = 'execution-2';
    await observer.commit(savedSteps);
    expect(phases()).toEqual(['provisional', 'provisional']);
    expect(unconfirmed).toEqual([1]);
    latest = 'execution-1';
    await observer.commit(savedSteps);
    expect(phases()).toEqual(['provisional', 'provisional', 'committed']);
    expect(unconfirmed).toEqual([1]);
  });

  it('counts a step whose saved record is gone, or whose read fails', async () => {
    const { observer, events, unconfirmed, call, phases } = observerOf();
    await call();
    await waitUntil(() => events.length === 2);
    await observer.commit(async () => []);
    const failed = observer.commit(async () => {
      throw new Error('canary-store-error');
    });
    expect(await throwingRejectionOf(failed)).toThrow('canary-store-error');
    expect(unconfirmed).toEqual([1, 1]);
    expect(phases()).toEqual(['provisional', 'provisional']);
  });

  it('does not take a call it could not name for the one a nameless step saved', async () => {
    const { observer, unconfirmed, call, savedSteps } = observerOf({
      readStepExecution: {
        current: async () => undefined,
        saved: async () => () => undefined,
      },
    });
    await call();
    await observer.commit(savedSteps);
    expect(unconfirmed).toEqual([1]);
  });

  it('reads nothing for a run that made no successful call', async () => {
    const { observer, reads } = observerOf();
    await observer.commit(async () => {
      throw new Error('never read');
    });
    expect(reads.saved).toBe(0);
  });

  it('commits only the last call of an execution, or none when that one was refused', async () => {
    let asked = 0;
    const { observer, events, call, savedSteps, phases } = observerOf({
      // The second call's success is refused.
      options: {
        describeDispatch: ({ phase }) => {
          if (phase === 'succeeded') asked += 1;
          return phase === 'succeeded' && asked === 2 ? undefined : description;
        },
      },
    });
    await call();
    await call();
    await waitUntil(() => events.length === 3);
    await observer.commit(savedSteps);
    expect(phases()).not.toContain('committed');
  });

  it('asks the source it was given, whatever the caller does to the options later', async () => {
    const options = { describeDispatch: () => description as SemanticDispatchDescription };
    const { events, call } = observerOf({ options });
    options.describeDispatch = () => ({ ...description, billing: 'plan' });
    await call();
    await waitUntil(() => events.length === 2);
    expect(
      events.map((event) => 'billing' in event.observation && event.observation.billing),
    ).toEqual(['api-key', 'api-key']);
  });

  it('never marks a run held in memory as committed', async () => {
    const { events } = await observe();
    expect(events.map((event) => event.phase)).toEqual(['provisional', 'provisional']);
  });
});

describe('flush and a description under way', () => {
  /** A source that answers only when released. */
  function heldSource() {
    const release = Promise.withResolvers<void>();
    return {
      source: () => release.promise.then(() => reported),
      release: () => release.resolve(),
    };
  }

  function watch(flush: Promise<void>) {
    const state = { settled: false };
    void flush.then(() => (state.settled = true));
    return state;
  }

  it.each([
    { call: 'a successful', generate: async () => answer, expected: ['started', 'succeeded'] },
    {
      call: 'a failed',
      generate: async (): Promise<GenerateResponse> => {
        throw new ProviderError({ provider: 'openai', cause: new Error('no'), statusCode: 400 });
      },
      expected: ['started', 'failed'],
    },
  ])('waits for the descriptions of $call call', async ({ generate, expected }) => {
    const held = heldSource();
    const { run, exporter, observations } = start({ generate, source: held.source });
    await run.result;
    const flush = exporter.flush();
    const state = watch(flush);
    await quietFor(20);
    expect(state.settled).toBe(false);
    held.release();
    await flush;
    exporter.close();
    expect(outcomes(modelEvents(observations)).join()).toBe(expected.join());
  });

  it('waits for the writes of an answer that arrives during the flush', async () => {
    const held = heldSource();
    const sink = Promise.withResolvers<void>();
    const written: SemanticExecutionObservation[] = [];
    const exporter = createSemanticEventExporter({
      async write(observation) {
        await sink.promise;
        written.push(observation);
      },
    });
    const { run } = start({ exporter, source: held.source });
    await run.result;
    const flush = exporter.flush();
    const state = watch(flush);
    held.release();
    await waitUntil(() => exporter.stats().pending === 2);
    await quietFor(20);
    expect(state.settled).toBe(false);
    sink.resolve();
    await flush;
    expect(written).toHaveLength(2);
  });

  it('waits for a call whose execution has not been read yet', async () => {
    const written: SemanticExecutionObservation[] = [];
    const exporter = createSemanticEventExporter({
      write: (observation) => {
        written.push(observation);
      },
    });
    const read = Promise.withResolvers<string>();
    const emitter = new EventTarget();
    observeSemanticExecution(
      emitter as never,
      'run',
      createManualRuntimeServices(),
      { scope: 'host', exporter, revision2: { describeDispatch: () => reported } },
      { current: () => read.promise, saved: async () => () => undefined },
    );
    const context = { conversation: new Conversation() } as GenerateContext;
    await observedGenerate(emitter, async () => answer)(context);
    const flush = exporter.flush();
    const state = watch(flush);
    await quietFor(20);
    expect(state.settled).toBe(false);
    read.resolve('execution');
    await flush;
    expect(written).toHaveLength(2);
  });

  it('holds the process for a pending description only while a flush waits on it', async () => {
    const runtime = createManualRuntimeServices();
    /** Whether each deadline keeps the process open, in the order they started. */
    const holds: boolean[] = [];
    const timers = {
      ...runtime.timers,
      setTimeout: () => {
        const index = holds.push(true) - 1;
        return { ref: () => (holds[index] = true), unref: () => (holds[index] = false) };
      },
      clearTimeout: () => {},
    };
    const held = heldSource();
    const answered = Promise.withResolvers<GenerateResponse>();
    const { run, exporter } = start({
      source: held.source,
      generate: () => answered.promise,
      run: { runtime: { ...runtime, timers } },
    });
    await waitUntil(() => holds.length === 1);
    expect(holds).toEqual([false]);
    const flush = exporter.flush();
    expect(holds).toEqual([true]);
    // A deadline that starts while the flush waits holds the process too.
    answered.resolve(answer);
    await run.result;
    expect(holds).toEqual([true, true]);
    // So does one of another run that starts on the same exporter meanwhile.
    await start({ exporter, source: held.source, run: { runtime: { ...runtime, timers } } }).run
      .result;
    expect(holds).toEqual([true, true, true, true]);
    exporter.close();
    await flush;
    expect(holds).toEqual([false, false, false, false]);
    held.release();
  });
});

describe('a hold on the process after a flush or a close', () => {
  /** Observed calls on one exporter whose descriptions answer only when told to. */
  function probe() {
    const runtime = createManualRuntimeServices();
    /** Whether each deadline keeps the process open, in the order they started. */
    const holds: boolean[] = [];
    const timers = {
      ...runtime.timers,
      setTimeout: () => {
        const index = holds.push(true) - 1;
        return { ref: () => (holds[index] = true), unref: () => (holds[index] = false) };
      },
      clearTimeout: () => {},
    };
    const unanswered: PromiseWithResolvers<SemanticDispatchDescription>[] = [];
    const exporter = createSemanticEventExporter({ write: () => {} });
    const observed = (durable: boolean) => {
      const emitter = new EventTarget();
      observeSemanticExecution(
        emitter as never,
        'run',
        { ...runtime, timers },
        {
          scope: 'host',
          exporter,
          revision2: {
            describeDispatch: () => {
              const answered = Promise.withResolvers<SemanticDispatchDescription>();
              unanswered.push(answered);
              return answered.promise;
            },
          },
        },
        durable
          ? { current: async () => 'execution', saved: async () => () => undefined }
          : undefined,
      );
      return async () => {
        const context = { conversation: new Conversation() } as GenerateContext;
        await observedGenerate(emitter, async () => answer)(context);
      };
    };
    /** Answers the oldest `count` descriptions, as they are asked for. */
    const reply = async (count: number) => {
      for (let replied = 0; replied < count; replied += 1) {
        await waitUntil(() => unanswered.length > 0);
        unanswered.shift()!.resolve(reported);
      }
    };
    /** The holds of the deadlines of one more call, both of which go unanswered. */
    const hanging = async (call: () => Promise<void>) => {
      const before = holds.length;
      await call();
      await waitUntil(() => holds.length === before + 2);
      return holds.slice(before);
    };
    return { exporter, holds, observed, reply, hanging };
  }

  it.each([{ order: 'a saved run', durable: true }, { order: 'a run held in memory' }])(
    'leaves a later description of $order unheld after a flush',
    async ({ durable = false }) => {
      const { exporter, observed, reply, hanging } = probe();
      const call = observed(durable);
      await call();
      const flush = exporter.flush();
      await reply(2);
      await flush;
      expect(await hanging(call)).toEqual([false, false]);
    },
  );

  it('releases every hold at close, and holds nothing afterwards', async () => {
    const { exporter, holds, observed, hanging } = probe();
    const call = observed(false);
    await call();
    const flush = exporter.flush();
    expect(holds).toEqual([true, true]);
    exporter.close();
    expect(holds).toEqual([false, false]);
    // Work that starts before the closed flush has returned, after it, and during another one.
    expect(await hanging(call)).toEqual([false, false]);
    await flush;
    expect(await hanging(call)).toEqual([false, false]);
    await exporter.flush();
    expect(holds).not.toContain(true);
  });

  it('holds a run that already answered while another is still flushed, and no longer', async () => {
    const { exporter, observed, reply, hanging } = probe();
    const first = observed(false);
    const second = observed(false);
    await first();
    await second();
    let settled = false;
    const flush = exporter.flush().then(() => (settled = true));
    await reply(2);
    expect(await hanging(first)).toEqual([true, true]);
    expect(settled).toBe(false);
    await reply(4);
    await flush;
    expect(await hanging(first)).toEqual([false, false]);
    expect(await hanging(second)).toEqual([false, false]);
  });

  it('leaves a later description unheld after two flushes that overlap', async () => {
    const { exporter, observed, reply, hanging } = probe();
    const call = observed(false);
    await call();
    const flushes = [exporter.flush(), exporter.flush()];
    await reply(2);
    await Promise.all(flushes);
    expect(await hanging(call)).toEqual([false, false]);
  });
});

describe('usage and amounts', () => {
  const usageOf = (events: readonly ModelEvent[]) => events.at(-1)!.observation.usage;

  it('counts cached input as input and says where each count came from', async () => {
    const { events } = await observe();
    expect(usageOf(events)).toEqual({
      inputTokens: { source: 'provider-reported', tokens: 14 },
      outputTokens: { source: 'provider-reported', tokens: 2 },
      cachedInputTokens: { source: 'provider-reported', tokens: 4 },
      reasoningTokens: { source: 'unknown' },
    });
    expect(events[0]!.observation.usage).toEqual(unknownUsage);
  });

  it.each<{ situation: string; response: GenerateResponse; evidence?: typeof description }>([
    { situation: 'the response carries no counts', response: { content: '', toolCalls: [] } },
    { situation: 'the host states no source', response: answer, evidence: description },
  ])('leaves every count unknown when $situation', async ({ response, evidence }) => {
    const { events } = await observe({
      generate: async () => response,
      source: () => evidence ?? reported,
    });
    expect(usageOf(events)).toEqual(unknownUsage);
  });

  it('keeps a known zero and an estimate apart from unknown', async () => {
    const { events } = await observe({
      generate: async () => ({ ...answer, usage: { prompt: 0, completion: 7, total: 7 } }),
      source: () => ({
        ...description,
        usage: { inputTokens: 'provider-reported', outputTokens: 'estimated' },
      }),
    });
    expect(usageOf(events)).toEqual({
      ...unknownUsage,
      inputTokens: { source: 'provider-reported', tokens: 0 },
      outputTokens: { source: 'estimated', tokens: 7 },
    });
  });

  it('copies the response counts before a hook or a late answer can change them', async () => {
    const response = { content: '', toolCalls: [], usage: { prompt: 3, completion: 1, total: 4 } };
    const hooks = new HookRegistry<OperativeHookMap>();
    hooks.on('afterGenerate', async () => {
      response.usage.prompt = 999;
    });
    const answered = Promise.withResolvers<void>();
    const { run, exporter, observations } = start({
      generate: async () => response,
      run: { hooks },
      source: async () => {
        await answered.promise;
        return reported;
      },
    });
    await run.result;
    response.usage.completion = 999;
    answered.resolve();
    await waitUntil(() => observations.length === 2);
    await exporter.flush();
    expect(usageOf(modelEvents(observations))).toMatchObject({
      inputTokens: { source: 'provider-reported', tokens: 3 },
      outputTokens: { source: 'provider-reported', tokens: 1 },
    });
  });

  it('keeps run totals on the cost channel and takes a charge only from the host', async () => {
    const plain = await observe({ includeCost: true });
    expect(plain.observations.filter((entry) => entry.kind === 'cost')).toMatchObject([
      { observedTotalUsd: 0.04 },
    ]);
    for (const event of plain.events) {
      expect(event.observation).not.toHaveProperty('charge');
      expect(event.observation).not.toHaveProperty('modeledRetailValue');
      expect(event.observation).not.toHaveProperty('quota');
    }

    const charge = { basis: 'authoritative', amount: '0.01', currency: 'USD' } as const;
    const modeledRetailValue = { basis: 'modeled', amount: '0.5', currency: 'USD' } as const;
    const quota = {
      unit: 'requests',
      remaining: '0',
      window: 'day',
      observedAt: '2026-01-01T00:00:00.000Z',
    } as const;
    const charged = await observe({
      source: () => ({ ...reported, charge, modeledRetailValue, quota }),
    });
    expect(charged.events[0]!.observation).not.toHaveProperty('charge');
    expect(charged.events[0]!.observation).not.toHaveProperty('modeledRetailValue');
    expect(charged.events[1]!.observation).toMatchObject({ charge, modeledRetailValue, quota });
  });
});

describe('failed and canceled calls', () => {
  const partial = { prompt: 8, completion: 1, total: 9 };
  const boom = async (): Promise<never> => {
    throw new Error('boom');
  };

  it.each([
    {
      situation: 'a stream cut off part way',
      error: new ProviderError({ provider: 'anthropic', cause: new Error('cut'), usage: partial }),
    },
    {
      situation: 'a rejection before any output',
      error: new ProviderError({ provider: 'openai', cause: new Error('no'), statusCode: 400 }),
    },
    {
      situation: 'an error that states a status',
      error: Object.assign(new Error('boom'), { status: 500 }),
    },
  ])('reports $situation as failed with unknown counts', async ({ error }) => {
    const { events } = await observe({
      generate: async () => {
        throw error;
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
    expect(events[1]!.observation).not.toHaveProperty('charge');
    expect(callKey(events[1]!)).toBe(callKey(events[0]!));
  });

  it.each([
    { raised: 'an adapter raises before it sends', cause: undefined },
    {
      raised: 'an adapter raises from an error the provider answered with',
      cause: { code: 'invalid_prompt', message: 'No.' },
    },
  ])('reports an error $raised as failed', async ({ cause }) => {
    const { events } = await observe({
      generate: async () => {
        throw new ProviderError({ provider: 'openrouter', cause });
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
  });

  it('keeps the counts of a response the provider finished', async () => {
    const { events } = await observe({
      generate: async () => {
        throw new ProviderContractError({
          provider: 'anthropic',
          reason: 'unlisted-block',
          blockType: 'new',
          partIndex: 0,
          usage: partial,
          stopSeen: true,
        });
      },
    });
    expect(events[1]!.observation).toMatchObject({
      outcome: 'failed',
      usage: { inputTokens: { source: 'provider-reported', tokens: 8 } },
    });
  });

  it.each([
    {
      situation: 'an unmapped block whose response stated no stop',
      error: new ProviderContractError({
        provider: 'anthropic',
        reason: 'unlisted-block',
        blockType: 'new',
        partIndex: 0,
        usage: partial,
      }),
    },
    {
      situation: 'an unadvertised modality whose response stated no stop',
      error: new ProviderContractError({
        provider: 'gemini',
        reason: 'unadvertised-modality',
        blockType: 'audio',
        partIndex: 0,
        usage: partial,
      }),
    },
    {
      situation: 'a response that stated no stop reason at all',
      error: new ProviderStopError({
        provider: 'anthropic',
        stop: 'unrecognized',
        rawStop: undefined,
        usage: partial,
        toolCallCount: 0,
      }),
    },
    {
      // A refusal is read from the message, so a stream can carry one and be cut off.
      situation: 'a refusal whose response stated no stop reason',
      error: new ProviderStopError({
        provider: 'openai',
        stop: 'refusal',
        rawStop: undefined,
        usage: partial,
        toolCallCount: 0,
      }),
    },
    {
      situation: 'a contract error that billed nothing it could say',
      error: new ProviderContractError({
        provider: 'openai',
        reason: 'truncated-stream',
        blockType: 'text',
        partIndex: 0,
        usage: undefined,
      }),
    },
  ])('reports $situation as failed with unknown counts', async ({ error }) => {
    const { events } = await observe({
      generate: async () => {
        throw error;
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
  });

  it('leaves a call whose outcome is unknown open: no success, failure or charge', async () => {
    const asked: string[] = [];
    let calls = 0;
    const { events } = await observe({
      generate: async () => {
        calls += 1;
        throw new ProviderError({ provider: 'openai', cause: new Error('socket hang up') });
      },
      source: (dispatch) => {
        asked.push(dispatch.phase);
        return reported;
      },
    });
    expect(calls).toBe(1);
    expect(outcomes(events)).toEqual(['started']);
    expect(asked).toEqual(['started']);
  });

  const lost = () =>
    new ProviderError({ provider: 'openai', cause: new TypeError('fetch failed') });
  const unreachable = async (): Promise<never> => {
    throw lost();
  };

  it.each<{ situation: string; generate: GenerateFunction }>([
    { situation: 'an unmarked error of the host’s own `generate`', generate: boom },
    {
      situation: 'a lost connection thrown bare',
      generate: async () => {
        throw new TypeError('fetch failed');
      },
    },
    {
      situation: 'a timeout',
      generate: async () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    },
    {
      situation: 'fallover when every provider lost its connection',
      generate: createFalloverGenerate({
        providers: [
          { name: 'first', generate: unreachable },
          { name: 'second', generate: unreachable },
        ],
        // No backoff: what is tested is the error fallover gives up with.
        retryDelay: 0,
      }),
    },
  ])('leaves $situation open, as the call may have run', async ({ generate }) => {
    const { events } = await observe({ generate });
    expect(outcomes(events)).toEqual(['started']);
  });

  it('reports unparseable tool arguments as failed although no usage was billed', async () => {
    const { events } = await observe({
      generate: async () => {
        throw new ToolCallParseError({
          provider: 'openai',
          toolName: 'lookup',
          toolCallId: undefined,
          rawArguments: '{',
          cause: new SyntaxError('bad'),
        });
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
  });

  it('reports a response whose tool arguments do not parse as failed, with its counts', async () => {
    const { events } = await observe({
      generate: async () => {
        throw new ToolCallParseError({
          provider: 'openai',
          toolName: 'lookup',
          toolCallId: 'call',
          rawArguments: '{',
          cause: new SyntaxError('bad'),
          usage: partial,
        });
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage.inputTokens).toEqual({
      source: 'provider-reported',
      tokens: 8,
    });
  });

  it('keeps no count from a canceled call that returns what had arrived', async () => {
    const controller = new AbortController();
    const { events } = await observe({
      run: { signal: controller.signal },
      generate: async () => {
        controller.abort();
        return answer;
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
  });

  it('keeps no count from a canceled call whose provider threw a final response', async () => {
    const controller = new AbortController();
    const { events } = await observe({
      run: { signal: controller.signal },
      generate: async () => {
        controller.abort();
        throw new ProviderStopError({
          provider: 'anthropic',
          stop: 'output-limit',
          rawStop: undefined,
          usage: partial,
          toolCallCount: 0,
        });
      },
    });
    expect(events.at(-1)!.observation.usage).toEqual(unknownUsage);
  });

  it.each([
    {
      situation: 'an output-limit finish reason',
      error: Object.assign(
        new ProviderContractError({
          provider: 'openai',
          reason: 'truncated-stream',
          blockType: 'text',
          partIndex: 0,
          usage: partial,
        }),
        { finishReason: 'length' },
      ),
    },
    {
      situation: 'a modality it does not advertise',
      error: new ProviderContractError({
        provider: 'gemini',
        reason: 'unadvertised-modality',
        blockType: 'audio',
        partIndex: 0,
        usage: partial,
        stopSeen: true,
      }),
    },
  ])('keeps the counts of a response ended by $situation', async ({ error }) => {
    const { events } = await observe({
      generate: async () => {
        throw error;
      },
    });
    expect(events[1]!.observation.usage.inputTokens).toEqual({
      source: 'provider-reported',
      tokens: 8,
    });
  });

  it.each([
    { named: ['prompt'], input: undefined, output: 2 },
    { named: ['completion'], input: 14, output: undefined },
    { named: ['total'], input: 14, output: 2 },
  ] as const)('exports a count the provider did not state, $named, as unknown', async (row) => {
    const { events } = await observe({
      generate: async () => ({
        ...answer,
        usage: { ...answer.usage!, unstated: [...row.named] },
      }),
    });
    const { usage } = events[1]!.observation;
    const exported = (count: number | undefined) =>
      count === undefined
        ? ({ source: 'unknown' } as const)
        : ({ source: 'provider-reported', tokens: count } as const);
    expect(usage.inputTokens).toEqual(exported(row.input));
    expect(usage.outputTokens).toEqual(exported(row.output));
  });

  it('counts each retry inside one step as its own call', async () => {
    let calls = 0;
    const { events } = await observe({
      run: { retry: { attempts: 3 } },
      generate: async () => {
        calls += 1;
        if (calls === 1) {
          throw new ProviderError({ provider: 'openai', cause: new Error('x'), statusCode: 503 });
        }
        return answer;
      },
    });
    expect(calls).toBe(2);
    expect(outcomes(events)).toEqual(['started', 'failed', 'started', 'succeeded']);
    expect(callKey(events[2]!)).toBe(callKey(events[3]!));
    expect(callKey(events[2]!)).not.toBe(callKey(events[0]!));
  });

  it.each([
    { situation: 'a stop the provider stated', stop: 'output-limit', final: true },
    { situation: 'a refusal', stop: 'refusal', final: true },
    { situation: 'a stream with no terminal signal', stop: 'no-terminal-signal', final: false },
    {
      situation: 'an error the provider reported mid-stream',
      stop: 'provider-error',
      final: false,
    },
  ] as const)('keeps counts after $situation only if final', async ({ stop, final }) => {
    const { events } = await observe({
      generate: async () => {
        throw new ProviderStopError({
          provider: 'anthropic',
          stop,
          rawStop: 'vendor-value',
          usage: partial,
          toolCallCount: 0,
        });
      },
    });
    expect(outcomes(events)).toEqual(['started', 'failed']);
    expect(events[1]!.observation.usage.inputTokens).toEqual(
      final ? { source: 'provider-reported', tokens: 8 } : { source: 'unknown' },
    );
  });

  it('keeps no count from a stream that ended inside a block', async () => {
    const { events } = await observe({
      generate: async () => {
        throw new ProviderContractError({
          provider: 'anthropic',
          reason: 'truncated-stream',
          blockType: 'text',
          partIndex: 0,
          usage: partial,
        });
      },
    });
    expect(events[1]!.observation.usage).toEqual(unknownUsage);
  });

  it('reports a call canceled while it ran as failed, with no success', async () => {
    const called = Promise.withResolvers<void>();
    const { run, exporter, observations } = start({
      generate: async ({ signal }) => {
        called.resolve();
        return new Promise((_resolve, reject) => {
          signal!.addEventListener('abort', () =>
            reject(new ProviderError({ provider: 'openai', cause: new Error('aborted') })),
          );
        });
      },
    });
    await called.promise;
    run.abort('stop');
    await run.result;
    await exporter.flush();
    expect(outcomes(modelEvents(observations))).toEqual(['started', 'failed']);
  });

  it('observes nothing for a run canceled before its call', async () => {
    let calls = 0;
    const { events } = await observe({
      run: { signal: AbortSignal.abort() },
      generate: async () => {
        calls += 1;
        return answer;
      },
    });
    expect(calls).toBe(0);
    expect(events).toEqual([]);
  });
});

/** Every text a run or its host holds that no event, error or counter may repeat. */
const CANARIES = [
  'sk-canary-credential',
  'canary-response-header',
  'canary-error-message',
  'canary-prompt',
  'canary-tool-argument',
  'canary-source-error',
  'canary-extra-field',
  'canary-model-content',
];

describe('a host that answers badly', () => {
  const extra = { ...reported, apiKey: 'canary-extra-field' };
  const rows: ReadonlyArray<{ readonly name: string; readonly source: SemanticDispatchSource }> = [
    {
      name: 'throws',
      source: () => {
        throw new Error('canary-source-error');
      },
    },
    { name: 'rejects', source: () => Promise.reject(new Error('canary-source-error')) },
    { name: 'answers nothing', source: () => undefined },
    { name: 'answers a string', source: () => 'canary-extra-field' as never },
    { name: 'omits billing', source: () => ({ ...reported, billing: undefined }) as never },
    {
      name: 'answers a member the schema refuses',
      source: () => ({ ...reported, connection: { scope: 'a', id: 'sk-canary-credential' } }),
    },
    {
      name: 'nests an extra field',
      source: () =>
        ({
          ...reported,
          senderClaim: { runtime: 'local', note: 'canary-extra-field' },
        }) as never,
    },
    {
      name: 'answers through a getter',
      source: () =>
        Object.defineProperty({ ...description }, 'billing', {
          get() {
            throw new Error('canary-source-error');
          },
        }),
    },
    { name: 'only inherits its members', source: () => Object.create(reported) as never },
    {
      name: 'answers a proxy that throws',
      source: () =>
        new Proxy(
          { ...reported },
          {
            getOwnPropertyDescriptor() {
              throw new Error('canary-source-error');
            },
          },
        ),
    },
  ];

  it.each(rows)('leaves the run unchanged and counts a source that $name', async ({ source }) => {
    const { result, events, exporter, observations } = await observe({ source });
    expect(result.content).toBe('answer');
    expect(events).toEqual([]);
    expect(exporter.stats()).toMatchObject({ rejected: 2, dropped: 0, failed: 0 });
    expect(JSON.stringify([observations, exporter.stats()])).not.toContain('canary');
  });

  it('copies only the approved members', async () => {
    const { events } = await observe({ source: () => extra });
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('canary');
  });

  it('is not changed by a host that changes its answer later', async () => {
    const answerObject = { ...description, senderClaim: { runtime: 'hosted' as const } };
    const { events } = await observe({ source: () => answerObject });
    (answerObject.senderClaim as { runtime: string }).runtime = 'local';
    expect(events[1]!.observation.senderClaim).toEqual({ runtime: 'hosted' });
  });

  it('never waits for a source that hangs, and counts it once its deadline passes', async () => {
    const runtime = createManualRuntimeServices({ identifierSeed: 'hang' });
    const { run, exporter, observations } = start({
      run: { runtime },
      deadlineMilliseconds: 10,
      source: () => new Promise<never>(() => {}),
    });
    const { content } = await run.result;
    expect(content).toBe('answer');
    expect(exporter.stats()).toMatchObject({ rejected: 0 });
    await runtime.advance(10);
    expect(exporter.stats()).toMatchObject({ rejected: 2 });
    expect(observations).toEqual([]);
  });

  it('keeps a slow answer that arrives before its deadline', async () => {
    const runtime = createManualRuntimeServices({ identifierSeed: 'slow' });
    const answered = Promise.withResolvers<typeof reported>();
    const { run, exporter, observations } = start({
      run: { runtime },
      source: () => answered.promise,
    });
    await run.result;
    answered.resolve(reported);
    await waitUntil(() => observations.length === 2);
    await exporter.flush();
    expect(outcomes(modelEvents(observations))).toEqual(['started', 'succeeded']);
    expect(runtime.pendingTimers()).toEqual([]);
  });
});

describe('a destination that cannot keep up', () => {
  it.each([
    {
      name: 'a failing sink',
      build: () =>
        createSemanticEventExporter({
          write() {
            throw new Error('canary-error-message');
          },
        }),
      stats: { failed: 2, dropped: 0 },
    },
    {
      name: 'a full queue',
      build: () =>
        createSemanticEventExporter({ capacity: 1, write: () => new Promise<void>(() => {}) }),
      stats: { pending: 1, dropped: 1 },
    },
    {
      name: 'a closed exporter',
      build: () => {
        const exporter = createSemanticEventExporter({ write: () => {} });
        exporter.close();
        return exporter;
      },
      stats: { delivered: 0, dropped: 2 },
    },
  ])('leaves the run unchanged with $name and shows it', async ({ build, stats }) => {
    const exporter = build();
    const { run } = start({ exporter });
    const { content } = await run.result;
    expect(content).toBe('answer');
    expect(exporter.stats()).toMatchObject(stats);
    exporter.close();
  });

  it('copies no credential, header, error, prompt, argument or content into anything it sends', async () => {
    let calls = 0;
    const received: unknown[] = [];
    const conversation = new Conversation();
    conversation.appendUserMessage('canary-prompt');
    const lookup = createTool({
      name: 'lookup',
      description: 'Look something up',
      input: z.object({ term: z.string() }),
      execute: async ({ term }) => {
        received.push(term);
        return 'canary-model-content';
      },
    });
    const { observations, exporter } = await observe({
      run: { conversation, toolbox: createToolbox([lookup]), retry: { attempts: 2 } },
      source: () => ({ ...reported, authorization: 'sk-canary-credential' }),
      generate: async () => {
        calls += 1;
        if (calls === 1) {
          throw new ProviderError({
            provider: 'openai',
            cause: { status: 401, headers: { authorization: 'canary-response-header' } },
            message: 'canary-error-message sk-canary-credential',
          });
        }
        return {
          content: 'canary-model-content',
          toolCalls:
            calls === 2 ? [{ name: 'lookup', arguments: { term: 'canary-tool-argument' } }] : [],
          metadata: { effectiveModel: 'canary-model-content', header: 'canary-response-header' },
        };
      },
    });
    expect(received).toEqual(['canary-tool-argument']);
    expect(observations.length).toBeGreaterThan(0);
    const sent = JSON.stringify([observations, exporter.stats()]);
    for (const canary of CANARIES) expect(sent).not.toContain(canary);
  });
});
