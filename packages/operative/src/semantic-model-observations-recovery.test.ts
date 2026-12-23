/**
 * COR-3232 — revision 2 call identity across a crash, on a real run engine over a SQLite file. A
 * process "crashes" by parking on a barrier it never leaves while another engine adopts the run. Each
 * row reports the provider calls each process made and the call keys each exported.
 *
 * | Process A stops          | A calls | B calls | Call keys                               |
 * | ------------------------ | ------- | ------- | --------------------------------------- |
 * | before the call          | 0       | 1       | B's only                                |
 * | during the call          | 1       | 1       | A's stays open; B's is new              |
 * | answered, before save    | 1       | 1       | A's is never committed; B's is new      |
 * | after the step was saved | 1       | 0       | A's only; B reads the step and is quiet |
 */
import { semanticModelCallKey } from '@lostgradient/backchannel/semantic-events';
import type { SemanticEventV2 } from '@lostgradient/backchannel/semantic-events-v2';
import { HookRegistry } from '@lostgradient/lifecycle';
import { textValueStore } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { awakeTurns, waitUntil } from '@lostgradient/testing/wait-until';
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation, createConversationHistory } from 'conversationalist';

import { noToolCalls } from './conditions/predicates';
import { createActiveRun } from './create-run';
import { createRecoveredRunEventSurface } from './durable/active-run-event-surface';
import { reattachDurableActiveRun } from './durable/active-run-reattach';
import { createCheckpointStore, type CheckpointStore } from './durable/checkpoint-store';
import { createRunEngine } from './durable/create-run-engine';
import { createRunWorkflow } from './durable/run-workflow';
import type { DurableRunDeps } from './durable/types';
import type { OperativeHookMap } from './hooks';
import { ProviderError } from './providers/errors';
import { createSemanticEventExporter } from './semantic-events';
import { stepExecutionReader } from './semantic-model-observations';
import type { GenerateResponse, RunOptions } from './types';

type ModelEvent = Extract<SemanticEventV2, { kind: 'model' }>;
type Point = 'before' | 'during' | 'answered' | 'saved';

const runId = 'recovered-run';
const never = () => new Promise<never>(() => {});
const answer: GenerateResponse = {
  content: 'done',
  toolCalls: [],
  usage: { prompt: 3, completion: 1, total: 4 },
};
const continuing: GenerateResponse = {
  content: 'more',
  toolCalls: [{ name: 'absent', arguments: {} }],
};

/** `answerWhen` holds each description until it resolves. */
function observationsOf(answerWhen?: () => Promise<void>) {
  const events: ModelEvent[] = [];
  const exporter = createSemanticEventExporter({
    write(observation) {
      if (observation.kind === 'event-v2' && observation.event.kind === 'model') {
        events.push(observation.event);
      }
    },
  });
  const semanticEvents = {
    exporter,
    scope: 'host',
    revision2: {
      describeDispatch: () => {
        const described = {
          billing: 'plan',
          purpose: 'model-inference',
          senderClaim: { runtime: 'hosted' },
          usage: { inputTokens: 'provider-reported', outputTokens: 'provider-reported' },
        } as const;
        return answerWhen === undefined ? described : answerWhen().then(() => described);
      },
    },
  };
  return { events, exporter, semanticEvents };
}

const keyOf = (event: ModelEvent) => semanticModelCallKey('producer', event);
const shape = (events: readonly ModelEvent[]) =>
  events.map((event) => `${event.observation.outcome}/${event.phase}`);

/** A store whose transcript save after step `step`'s memo never returns: saved, then "crashed". */
function parkingAfterSave(
  store: CheckpointStore,
  calls: readonly number[],
  reached: () => void,
): CheckpointStore {
  return {
    ...store,
    saveConversation: async (...input) => {
      // The first save seeds the run; the one after a call follows that call's committed step.
      if (calls.length === 0) return store.saveConversation(...input);
      reached();
      return never();
    },
  };
}

type ParkingHook = 'prepareStep' | 'beforeGenerate';

/** A hook that parks inside the step, before its provider call. */
function parkingBeforeCall(
  hook: ParkingHook,
  park: () => Promise<void>,
): HookRegistry<OperativeHookMap> {
  const hooks = new HookRegistry<OperativeHookMap>();
  hooks.on(hook, async () => park());
  return hooks;
}

/** `resume` releases process A after B has finished: a stalled process, not a dead one. */
async function crashAndRecover(
  point: Point,
  ownership: 'none' | 'workflow-lease',
  { resume = false, hook = 'prepareStep' }: { resume?: boolean; hook?: ParkingHook } = {},
) {
  const path = createTemporaryPath('semantic-recovery', '.sqlite');
  const disposals: (() => void)[] = [];
  let now = 1_000_000;
  const reached = Promise.withResolvers<void>();
  const calls = { a: [] as number[], b: [] as number[] };
  const executions = { a: [] as (string | undefined)[] };
  const a = observationsOf();
  const b = observationsOf();

  async function engine(
    store: (base: CheckpointStore) => CheckpointStore,
    services: DurableRunDeps,
    recovered?: Parameters<typeof createRunEngine>[0]['onRecoveredWorkflow'],
  ) {
    const storage = new BunSQLiteStorage(path);
    const checkpointStore = store(
      createCheckpointStore(textValueStore(storage, { disposeUnderlyingStorage: false })),
    );
    const built = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      checkpointStore,
      recover: false,
      ownership,
      getNow: () => now,
      backgroundTasks: 'manual',
      workflowClaimTtlMs: 30,
      workflowClaimRenewIntervalMs: 10,
      resolveWorkflowServices: () => ({ status: 'available', services }),
      ...(recovered === undefined ? {} : { onRecoveredWorkflow: recovered }),
    });
    disposals.push(() => built.engine[Symbol.dispose]());
    return built;
  }

  function services(generate: RunOptions['generate']): DurableRunDeps {
    const toolbox = createToolbox([]) as unknown as DurableRunDeps['toolbox'];
    return {
      toolbox,
      options: {
        generate,
        toolbox,
        conversation: createConversationHistory(),
        stopWhen: noToolCalls(),
      },
    };
  }

  const release = Promise.withResolvers<void>();
  const park = () => {
    reached.resolve();
    return release.promise;
  };
  let readA: ReturnType<typeof stepExecutionReader> | undefined;
  const first = await engine(
    (base) => (point === 'saved' ? parkingAfterSave(base, calls.a, () => reached.resolve()) : base),
    services(async () => answer),
  );
  readA = stepExecutionReader(first.engine, runId);
  const run = createActiveRun(
    {
      generate: async ({ step }) => {
        calls.a.push(step);
        executions.a.push(await readA.current());
        if (point === 'during') await park();
        return answer;
      },
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen:
        point === 'answered'
          ? async () => {
              // After the response and its events, before the step's memo is saved.
              await waitUntil(() => a.events.length === 2);
              await park();
              return true;
            }
          : noToolCalls(),
      ...(point === 'before' ? { hooks: parkingBeforeCall(hook, park) } : {}),
    },
    { engine: first.engine, checkpointStore: first.checkpointStore, runId, sessionId: 'session' },
    { semanticEvents: a.semanticEvents },
  );
  void run.result.catch(() => {});
  await reached.promise;
  await a.exporter.flush();
  now += 1_000;

  const settled = Promise.withResolvers<unknown>();
  let adopted = false;
  const second = await engine(
    (base) => base,
    services(async ({ step }) => {
      calls.b.push(step);
      return answer;
    }),
    (info) => {
      const recoveredServices = info.services as DurableRunDeps;
      const surface = createRecoveredRunEventSurface(recoveredServices, info.workflowId, '');
      const recovered = reattachDurableActiveRun(
        { engine: second.engine, checkpointStore: second.checkpointStore },
        {
          runId: info.workflowId,
          handle: info.handle,
          emitter: surface.emitter,
          semanticEvents: b.semanticEvents,
        },
      );
      adopted = true;
      settled.resolve(recovered.result);
    },
  );
  // Under `workflow-lease` the sweep may find nothing to take; maintenance then reclaims the run.
  await second.engine.recoverAll();
  if (!adopted) await second.engine.runMaintenance(now);
  if (!adopted) await second.engine.resume(runId);
  await settled.promise;
  // A step this process ran commits after the run settles; a replayed one commits nothing.
  if (calls.b.length > 0) await waitUntil(() => b.events.length === 3);
  await b.exporter.flush();
  if (resume) {
    release.resolve();
    // Under a lease the engine that lost the run never settles it.
    if (ownership === 'none') await run.result.catch(() => {});
    await waitUntil(() => a.events.length >= 2);
    await a.exporter.flush();
  }
  const saved = await stepExecutionReader(second.engine, runId).saved();
  const readBack = saved(0);

  return {
    calls,
    a: a.events,
    b: b.events,
    readBack,
    executions,
    [Symbol.dispose]() {
      for (const dispose of disposals) dispose();
      removeTemporaryPath(path);
    },
  };
}

describe.each(['workflow-lease', 'none'] as const)('recovery under %s ownership', (ownership) => {
  it('makes one call, under one new key, when the process stopped before calling', async () => {
    using outcome = await crashAndRecover('before', ownership);
    expect(outcome.calls).toEqual({ a: [], b: [0] });
    expect(outcome.a).toEqual([]);
    expect(shape(outcome.b)).toEqual([
      'started/provisional',
      'succeeded/provisional',
      'succeeded/committed',
    ]);
    expect(new Set(outcome.b.map(keyOf)).size).toBe(1);
  });

  it('keeps the first call open and keys the second apart when stopped during a call', async () => {
    using outcome = await crashAndRecover('during', ownership);
    expect(outcome.calls).toEqual({ a: [0], b: [0] });
    expect(shape(outcome.a)).toEqual(['started/provisional']);
    expect(shape(outcome.b)).toEqual([
      'started/provisional',
      'succeeded/provisional',
      'succeeded/committed',
    ]);
    expect(keyOf(outcome.b[0]!)).not.toBe(keyOf(outcome.a[0]!));
  });

  it('never commits an answered call whose step was not saved', async () => {
    using outcome = await crashAndRecover('answered', ownership);
    expect(outcome.calls).toEqual({ a: [0], b: [0] });
    expect(shape(outcome.a)).toEqual(['started/provisional', 'succeeded/provisional']);
    expect(outcome.b).toHaveLength(3);
    expect(new Set(outcome.b.map(keyOf)).size).toBe(1);
    expect(keyOf(outcome.b[0]!)).not.toBe(keyOf(outcome.a[0]!));
  });

  it.each([
    { held: 'before the call, in prepareStep', point: 'before', hook: 'prepareStep' },
    { held: 'before the call, in beforeGenerate', point: 'before', hook: 'beforeGenerate' },
    { held: 'during the call', point: 'during', hook: 'prepareStep' },
  ] as const)(
    'keys two calls apart when the first process resumes after the second, held $held',
    async ({ point, hook }) => {
      using outcome = await crashAndRecover(point, ownership, { resume: true, hook });
      expect(outcome.calls).toEqual({ a: [0], b: [0] });
      const events = [...outcome.a, ...outcome.b];
      expect(new Set(events.map(keyOf)).size).toBe(2);
      const ids = events.map((event) => event.eventId);
      expect(new Set(ids).size).toBe(ids.length);
      // A's answer was never the saved one.
      expect(shape(outcome.a)).not.toContain('succeeded/committed');
    },
  );

  it('calls nothing and keeps the identity when the step was already saved', async () => {
    using outcome = await crashAndRecover('saved', ownership);
    expect(outcome.calls).toEqual({ a: [0], b: [] });
    expect(shape(outcome.a)).toEqual(['started/provisional', 'succeeded/provisional']);
    expect(outcome.b).toEqual([]);
    // The durable facts still name the execution that made the call.
    expect(outcome.readBack).toBe(outcome.executions.a[0]);
  });
});

describe('a durable run that does not crash', () => {
  /** Starts a durable run whose commit reads the steps through `loadSteps`. */
  async function startDurable(
    observed: ReturnType<typeof observationsOf>,
    loadSteps: (read: CheckpointStore['loadSteps']) => CheckpointStore['loadSteps'],
    id = runId,
    generate: RunOptions['generate'] = async () => answer,
  ) {
    const path = createTemporaryPath('semantic-commit', '.sqlite');
    const storage = new BunSQLiteStorage(path);
    const base = createCheckpointStore(
      textValueStore(storage, { disposeUnderlyingStorage: false }),
    );
    const checkpointStore = { ...base, loadSteps: loadSteps(base.loadSteps.bind(base)) };
    const { engine } = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      checkpointStore,
      recover: false,
    });
    const run = createActiveRun(
      {
        generate,
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: noToolCalls(),
      },
      { engine, checkpointStore, runId: id, sessionId: 'session' },
      { semanticEvents: observed.semanticEvents },
    );
    return {
      run,
      [Symbol.dispose]() {
        engine[Symbol.dispose]();
        removeTemporaryPath(path);
      },
    };
  }

  /** A `loadSteps` that waits for `release`, once the run has settled. */
  function heldRead() {
    const asked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const loadSteps =
      (read: CheckpointStore['loadSteps']): CheckpointStore['loadSteps'] =>
      async (...input) => {
        asked.resolve();
        await release.promise;
        return read(...input);
      };
    return { asked: asked.promise, release: () => release.resolve(), loadSteps };
  }

  it('delivers the committed observations before a flush that follows the result settles', async () => {
    const observed = observationsOf();
    const read = heldRead();
    using started = await startDurable(observed, read.loadSteps);
    await started.run.result;
    await read.asked;
    let flushed = false;
    const flush = observed.exporter.flush().then(() => (flushed = true));
    await waitUntil(() => observed.events.length === 2);
    expect(flushed).toBe(false);
    read.release();
    await flush;
    observed.exporter.close();
    expect(shape(observed.events).at(-1)).toBe('succeeded/committed');
  });

  it('ends a flush at close while the store has not answered', async () => {
    const observed = observationsOf();
    const read = heldRead();
    using started = await startDurable(observed, read.loadSteps);
    await started.run.result;
    const flush = observed.exporter.flush();
    observed.exporter.close();
    await flush;
    expect(shape(observed.events)).not.toContain('succeeded/committed');
    read.release();
  });

  it('delivers a run whose calls all failed, when its descriptions answer late', async () => {
    const release = Promise.withResolvers<void>();
    const observed = observationsOf(() => release.promise);
    using started = await startDurable(
      observed,
      (read) => read,
      runId,
      async () => {
        throw new ProviderError({ provider: 'openai', cause: 'no', statusCode: 400 });
      },
    );
    await started.run.result;
    let flushed = false;
    const flush = observed.exporter.flush().then(() => (flushed = true));
    await awakeTurns(5);
    expect(flushed).toBe(false);
    release.resolve();
    await flush;
    observed.exporter.close();
    expect(shape(observed.events)).toEqual(['started/provisional', 'failed/provisional']);
  });

  it('counts a commit read that fails, and sends nothing of its error', async () => {
    const observed = observationsOf();
    using started = await startDurable(observed, () => async () => {
      throw new Error('canary-store-error');
    });
    await started.run.result;
    await observed.exporter.flush();
    expect(observed.exporter.stats()).toMatchObject({ uncommitted: 1 });
    expect(JSON.stringify([observed.events, observed.exporter.stats()])).not.toContain('canary');
  });

  it('waits for every run that shares one exporter', async () => {
    const observed = observationsOf();
    const first = heldRead();
    const second = heldRead();
    using one = await startDurable(observed, first.loadSteps, 'first');
    using two = await startDurable(observed, second.loadSteps, 'second');
    await Promise.all([one.run.result, two.run.result]);
    const flush = observed.exporter.flush();
    first.release();
    await waitUntil(() => shape(observed.events).includes('succeeded/committed'));
    second.release();
    await flush;
    expect(shape(observed.events).filter((entry) => entry === 'succeeded/committed')).toHaveLength(
      2,
    );
  });

  async function durable(
    options: Pick<RunOptions, 'generate' | 'retry'>,
    instrument?: (engine: Awaited<ReturnType<typeof createRunEngine>>['engine']) => void,
  ) {
    const path = createTemporaryPath('semantic-durable', '.sqlite');
    const storage = new BunSQLiteStorage(path);
    const checkpointStore = createCheckpointStore(
      textValueStore(storage, { disposeUnderlyingStorage: false }),
    );
    const { engine } = await createRunEngine({
      storage,
      runWorkflow: createRunWorkflow(checkpointStore),
      checkpointStore,
      recover: false,
    });
    const observed = observationsOf();
    instrument?.(engine);
    const run = createActiveRun(
      {
        toolbox: createToolbox([]),
        conversation: new Conversation(),
        stopWhen: noToolCalls(),
        ...options,
      },
      { engine, checkpointStore, runId, sessionId: 'session' },
      { semanticEvents: observed.semanticEvents },
    );
    await run.result;
    return {
      ...observed,
      [Symbol.dispose]() {
        engine[Symbol.dispose]();
        removeTemporaryPath(path);
      },
    };
  }

  it('commits each saved step’s call, restating the provisional observation', async () => {
    using outcome = await durable({
      generate: async ({ step }) => (step === 0 ? continuing : answer),
    });
    await waitUntil(() => outcome.events.length === 6);
    const committed = outcome.events.filter((event) => event.phase === 'committed');
    expect(committed.map((event) => event.sequence)).toEqual([3, 3]);
    for (const event of committed) {
      const provisional = outcome.events.find(
        (other) => other.streamId === event.streamId && other.sequence === 2,
      )!;
      expect(event.observation).toEqual(provisional.observation);
      expect(event.eventId).not.toBe(provisional.eventId);
      expect(keyOf(event)).toBe(keyOf(provisional));
    }
    expect(committed[0]!.streamId).not.toBe(committed[1]!.streamId);
    // The second response stated counts and the first stated none: a commit adds neither.
    expect(committed[0]!.observation.usage.inputTokens).toEqual({ source: 'unknown' });
  });

  it.each([2, 6])('reads the store a fixed number of times over %i steps', async (steps) => {
    const reads = { get: 0, timeline: 0, checkpoint: 0 };
    using outcome = await durable(
      { generate: async ({ step }) => (step === steps - 1 ? answer : continuing) },
      (engine) => {
        const get = engine.get.bind(engine);
        const timeline = engine.getTimeline.bind(engine);
        const checkpoint = engine.getCurrentCheckpointStep.bind(engine);
        engine.get = (id) => ((reads.get += 1), get(id));
        engine.getTimeline = (id) => ((reads.timeline += 1), timeline(id));
        engine.getCurrentCheckpointStep = (id) => ((reads.checkpoint += 1), checkpoint(id));
      },
    );
    await waitUntil(() => outcome.events.length === steps * 3);
    // One token for the run, one timeline for the commit, one in-memory cursor for each step.
    expect(reads).toEqual({ get: 1, timeline: 1, checkpoint: steps });
  });

  it('commits only the retry whose answer the step saved', async () => {
    let calls = 0;
    using outcome = await durable({
      retry: { attempts: 2 },
      generate: async () => {
        calls += 1;
        if (calls === 1) {
          throw new ProviderError({ provider: 'openai', cause: 'x', statusCode: 503 });
        }
        return answer;
      },
    });
    await waitUntil(() => outcome.events.length === 5);
    expect(shape(outcome.events)).toEqual([
      'started/provisional',
      'failed/provisional',
      'started/provisional',
      'succeeded/provisional',
      'succeeded/committed',
    ]);
    expect(keyOf(outcome.events[4]!)).toBe(keyOf(outcome.events[2]!));
  });
});
