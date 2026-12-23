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
import { waitUntil } from '@lostgradient/testing/wait-until';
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

function observationsOf() {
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
      describeDispatch: () =>
        ({
          billing: 'plan',
          purpose: 'model-inference',
          senderClaim: { runtime: 'hosted' },
          usage: { inputTokens: 'provider-reported', outputTokens: 'provider-reported' },
        }) as const,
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

/** A hook that parks inside the step, before its provider call. */
function parkingBeforeCall(park: () => Promise<never>): HookRegistry<OperativeHookMap> {
  const hooks = new HookRegistry<OperativeHookMap>();
  hooks.on('prepareStep', park);
  return hooks;
}

async function crashAndRecover(point: Point, ownership: 'none' | 'workflow-lease') {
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

  const park = () => {
    reached.resolve();
    return never();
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
        executions.a.push(await readA!(step));
        return point === 'during' ? park() : answer;
      },
      toolbox: createToolbox([]),
      conversation: new Conversation(),
      stopWhen:
        point === 'answered'
          ? async () => {
              // After the response and its events, before the step's memo is saved.
              await waitUntil(() => a.events.length === 2);
              return park();
            }
          : noToolCalls(),
      ...(point === 'before' ? { hooks: parkingBeforeCall(park) } : {}),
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
  const readBack = await stepExecutionReader(second.engine, runId)(0);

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
  async function durable(options: Pick<RunOptions, 'generate' | 'retry'>) {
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
