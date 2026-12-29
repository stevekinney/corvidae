import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import {
  MemoryStorage,
  type BatchOperation,
  type StorageCapabilities,
} from '@lostgradient/storage';
import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { ServeOptions } from '../../server/index.ts';
import { minimalServerContext } from '../../server/runtime/server-context.test-support.ts';
import { taskDispatchFromLedgerRecord } from '../../server/runtime/task-dispatch-envelope.ts';
import { cancelTask, dispatchTaskImpl } from '../../server/runtime/task-dispatch.ts';
import { handleTaskHeartbeatRequest } from '../../server/runtime/task-polling.ts';
import { applyWorkerTaskResult } from '../../server/runtime/task-result-application.ts';
import { recordTaskResultDelivery } from '../../server/runtime/task-result-delivery-recorder.ts';
import { KEYS } from '../../storage/keys.ts';
import { encode } from '../codec.ts';
import type { RemoteActivityBroker } from '../remote-activity-broker.ts';
import {
  buildClaimAttemptRecordWrite,
  digestAttemptToken,
} from '../task-ledger/task-attempt-runtime.ts';
import { commitTaskLedgerTransition } from '../task-ledger/task-ledger-runtime.ts';
import {
  beginCompletion,
  claimQueued,
  commitDeadLetter,
} from '../task-ledger/task-ledger-transitions.ts';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../task-ledger/task-ledger.ts';
import { activity, workflow, type WorkflowState } from '../types.ts';
import { asyncActivityWorkflowPrefix } from './async-activity-records.ts';
import {
  clearPurgedWorkflowInMemoryState,
  collectWorkflowPurgeDeleteOperations,
  purgeInternal,
  purgeWorkflow,
} from './bulk-operations-purge.ts';
import { decodeGeneration, encodeGeneration } from './generation-codec.ts';
import { Engine } from './index.ts';
import { encodeEpoch } from './lease-codec.ts';
import { addTaskRecordDeleteKeys } from './purge-task-records.ts';
import { EngineOwnedRemoteActivityBroker } from './remote-activity-broker.ts';
import { createTerminalCleanupTimerId } from './state-utilities.ts';
import { decodeEpoch, encodeWorkflowClaimHolder } from './workflow-claim-codec.ts';

function createWorkflowState(
  workflowId: string,
  updatedAt: number,
  overrides: Partial<WorkflowState> = {},
): WorkflowState {
  return {
    createdAt: updatedAt,
    id: workflowId,
    input: null,
    result: 'done',
    startedAt: updatedAt,
    status: 'completed',
    type: 'workflow',
    updatedAt,
    versionTuple: { workflowVersion: '1' },
    ...overrides,
  };
}

function createInternals(
  storage: MemoryStorage,
  now = 10_000,
  ownershipMode: 'none' | 'lease' | 'workflow-lease' = 'none',
) {
  return {
    checkpoints: new Map(),
    deposed: false,
    eventLogHeads: new Map(),
    handleCache: new Map(),
    heartbeatDetails: new Map(),
    inFlightPurgeWrites: new Set(),
    lastHeartbeatDetailsByStep: new Map(),
    leaseManager: null,
    workflowClaimRegistry: null,
    options: {
      getNow: () => now,
      ownershipMode,
      retention: undefined,
    },
    pendingAsyncActivities: new Map(),
    pendingAsyncActivityResolutions: new Map(),
    pendingTerminalSettlements: new Set(),
    registrations: new Map(),
    resultResolvers: new Map(),
    storage,
    workflowHeaders: new Map(),
    workflowNestingDepths: new Map(),
    workflowTypeByWorkflowId: new Map(),
    workflowVersionTuples: new Map(),
  } as never;
}

describe('bulk purge helpers', () => {
  it('removes pending async activities for the purged workflow only', () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage) as {
      pendingAsyncActivities: Map<string, { workflowId: string }>;
    };

    internals.pendingAsyncActivities.set('token-a', { workflowId: 'purged-workflow' });
    internals.pendingAsyncActivities.set('token-b', { workflowId: 'other-workflow' });

    clearPurgedWorkflowInMemoryState(
      internals as never,
      createWorkflowState('purged-workflow', 1_000),
      () => {},
    );

    expect(internals.pendingAsyncActivities.has('token-a')).toBe(false);
    expect(internals.pendingAsyncActivities.has('token-b')).toBe(true);
  });

  it('settles the purged run result waiter with that run own terminal outcome (COR-1386)', async () => {
    const internals = createInternals(new MemoryStorage()) as {
      resultResolvers: Map<
        string,
        { promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void }
      >;
    };
    const make = () => Promise.withResolvers<unknown>();
    const done = make();
    const failed = make();
    internals.resultResolvers.set('done-run', done);
    internals.resultResolvers.set('failed-run', failed);

    clearPurgedWorkflowInMemoryState(
      internals as never,
      createWorkflowState('done-run', 1_000),
      () => {},
    );
    clearPurgedWorkflowInMemoryState(
      internals as never,
      createWorkflowState('failed-run', 1_000, { status: 'failed', error: 'boom' }),
      () => {},
    );

    expect(await done.promise).toBe('done');
    expect(await throwingRejectionOf(failed.promise)).toThrow('boom');
    expect(internals.resultResolvers.size).toBe(0);
  });

  it('leaves a result waiter bound to a different run alone when it purges an older run', () => {
    const internals = createInternals(new MemoryStorage()) as {
      resultResolvers: Map<string, Record<string, unknown>>;
    };
    const waiter = {
      ...Promise.withResolvers<unknown>(),
      boundToRun: true,
      workflowExecutionToken: 'replacement-run',
    };
    internals.resultResolvers.set('replaced-run', waiter);

    clearPurgedWorkflowInMemoryState(
      internals as never,
      createWorkflowState('replaced-run', 1_000, { workflowExecutionToken: 'purged-run' }),
      () => {},
    );

    expect(internals.resultResolvers.get('replaced-run')).toBe(waiter);
  });

  it('applies the smaller of the filter limit and fallback limit during purge', async () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage);

    for (const [index, workflowId] of ['purge-a', 'purge-b', 'purge-c'].entries()) {
      const updatedAt = 1_000 + index;
      await storage.put(
        KEYS.workflow(workflowId),
        encode(createWorkflowState(workflowId, updatedAt)),
      );
      await storage.put(KEYS.terminalWorkflow(updatedAt, workflowId), new Uint8Array());
    }

    const result = await purgeInternal(
      internals,
      { status: 'completed', limit: 2 },
      { expiredOnly: false, now: 10_000, limit: 1 },
      () => {},
    );

    expect(result).toEqual({ deleted: 1 });
  });

  it('deletes workflow-linked fleet events during purge', async () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage);
    const purgedWorkflowId = 'purge-fleet-event';
    await storage.put(
      KEYS.workflow(purgedWorkflowId),
      encode(createWorkflowState(purgedWorkflowId, 1_000)),
    );
    await storage.put(KEYS.terminalWorkflow(1_000, purgedWorkflowId), new Uint8Array());
    await storage.put(
      KEYS.fleetEvent(0),
      encode({
        kind: 'workflow:completed',
        workflowId: purgedWorkflowId,
        sequence: 0,
        cursor: '0',
        emittedAtMs: 1_000,
        payload: { workflowId: purgedWorkflowId, result: 'secret' },
      }),
    );
    await storage.put(KEYS.fleetEventByWorkflow(purgedWorkflowId, 0), new Uint8Array());
    await storage.put(
      KEYS.fleetEvent(1),
      encode({
        kind: 'workflow:completed',
        workflowId: 'other-workflow',
        sequence: 1,
        cursor: '1',
        emittedAtMs: 1_001,
        payload: { workflowId: purgedWorkflowId, result: 'kept' },
      }),
    );
    await storage.put(KEYS.fleetEventByWorkflow('other-workflow', 1), new Uint8Array());
    await storage.put(KEYS.fleetEvent(2), Uint8Array.of(0xc1));

    const result = await purgeInternal(
      internals,
      { status: 'completed' },
      { expiredOnly: false, now: 10_000 },
      () => {},
    );

    expect(result).toEqual({ deleted: 1 });
    expect(await storage.get(KEYS.fleetEvent(0))).toBeNull();
    expect(await storage.get(KEYS.fleetEventByWorkflow(purgedWorkflowId, 0))).toBeNull();
    expect(await storage.get(KEYS.fleetEvent(1))).not.toBeNull();
    expect(await storage.get(KEYS.fleetEventByWorkflow('other-workflow', 1))).not.toBeNull();
    expect(await storage.get(KEYS.fleetEvent(2))).not.toBeNull();
  });

  it('collects deadline, terminal-cleanup, and update-response delete keys', async () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage);
    const state = createWorkflowState('purge-delete-keys', 2_000, {
      executionDeadline: 2_500,
      status: 'cancelled',
      terminalCleanupToken: 'cleanup-token',
    });

    await storage.put(KEYS.update(state.id, 'update-a'), encode({ updateId: 'update-a' }));
    await storage.put(KEYS.update(state.id, ''), encode({ updateId: '' }));

    const operations = await collectWorkflowPurgeDeleteOperations(internals, state);
    const deleteKeys = new Set(
      operations
        .filter((operation) => operation.type === 'delete')
        .map((operation) => operation.key),
    );
    const terminalCleanupKey = KEYS.terminalCleanup(
      state.updatedAt + 60_000,
      createTerminalCleanupTimerId(true, state.terminalCleanupToken!),
    );

    expect(deleteKeys.has(KEYS.deadline(state.executionDeadline!, state.id))).toBe(true);
    expect(deleteKeys.has(`timer-idx:deadline:${state.id}`)).toBe(true);
    expect(deleteKeys.has(terminalCleanupKey)).toBe(true);
    expect(deleteKeys.has(KEYS.update(state.id, 'update-a'))).toBe(true);
    expect(deleteKeys.has(KEYS.updateResponse('update-a'))).toBe(true);
    expect(deleteKeys.has(KEYS.updateResponse(''))).toBe(false);
    expect(deleteKeys.has(KEYS.teardownSucceeded(state.id))).toBe(true);
    expect(deleteKeys.has(KEYS.teardownDeadLetter(state.id))).toBe(false);
    // The per-generation history sibling (WFT-21, Codex review round 3, P2)
    // carries the same purge-survival contract as `teardownDeadLetter`.
    expect(deleteKeys.has(KEYS.teardownDeadLetterHistory(state.id, 'purge-test-token'))).toBe(
      false,
    );
    expect(
      [...deleteKeys].some((key) => key.startsWith(KEYS.teardownDeadLetterHistoryPrefix())),
    ).toBe(false);
  });

  it('surfaces lost lease preconditions while purging a workflow', async () => {
    const storage = new MemoryStorage();
    const epochBytes = encodeEpoch(1);
    const state = createWorkflowState('purge-precondition-loss', 2_000);
    await storage.put(KEYS.leaseEpoch(), epochBytes);
    await storage.put(KEYS.workflow(state.id), encode(state));
    storage.conditionalBatch = async () => false;
    const internals = createInternals(storage) as {
      deposed: boolean;
      leaseManager?: { currentEpochBytes: () => Uint8Array } | null;
      options: { getNow: () => number; ownershipMode: 'none' | 'lease'; retention?: undefined };
      storage: MemoryStorage;
      tearDownAfterDeposition?: null;
    };
    internals.leaseManager = { currentEpochBytes: () => epochBytes };
    internals.options = {
      getNow: () => 10_000,
      ownershipMode: 'lease',
      retention: undefined,
    };
    internals.tearDownAfterDeposition = null;

    expect(await throwingRejectionOf(purgeWorkflow(internals as never, state, () => {}))).toThrow(
      `Purge commit for workflow "${state.id}" lost its precondition.`,
    );
  });

  it('purgeWorkflow under "workflow-lease" rotates wf-owner-epoch and deletes wf-owner-holder (ADR 0002, "intentionally external")', async () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage, 10_000, 'workflow-lease');
    const state = createWorkflowState('purge-rotation', 3_000);
    await storage.put(KEYS.workflow(state.id), encode(state));
    await storage.put(KEYS.workflowOwnerEpoch(state.id), encodeEpoch(4));
    await storage.put(
      KEYS.workflowOwnerHolder(state.id),
      encodeWorkflowClaimHolder({
        engineId: 'stale-owner',
        epoch: 4,
        expiresAt: 999_999,
        claimedAt: 1_000,
      }),
    );

    await purgeWorkflow(internals, state, () => {});

    const rotatedEpoch = decodeEpoch((await storage.get(KEYS.workflowOwnerEpoch(state.id)))!);
    expect(rotatedEpoch).toBe(5);
    expect(await storage.get(KEYS.workflowOwnerHolder(state.id))).toBeNull();
  });

  it('purgeWorkflow under "none" leaves wf-owner-epoch untouched (byte-for-byte unchanged)', async () => {
    const storage = new MemoryStorage();
    const internals = createInternals(storage);
    const state = createWorkflowState('purge-no-rotation', 3_000);
    await storage.put(KEYS.workflow(state.id), encode(state));

    await purgeWorkflow(internals, state, () => {});

    expect(await storage.get(KEYS.workflowOwnerEpoch(state.id))).toBeNull();
  });

  it('purgeWorkflow under "none" rejects a stale generation bump when a concurrent purge of the same id already committed (WFT-153 review)', async () => {
    // Reproduces the overlapping-purge ABA the P2 review flagged directly through
    // `purgeWorkflow`'s own commit path, not just the fold helper in isolation:
    // this purge reads `wf-gen:<id>` as generation 1, but by the time its
    // `conditionalBatch` actually lands, a DIFFERENT concurrent purge of the same
    // id has already bumped it to generation 2. The CAS condition folded into
    // this commit must make it lose the race rather than overwrite generation 2
    // with a stale generation 2 minted from the pre-race read of 1.
    const storage = new MemoryStorage();
    const internals = createInternals(storage);
    const state = createWorkflowState('purge-overlap', 3_000);
    const generationKey = KEYS.workflowGeneration(state.id);
    await storage.put(KEYS.workflow(state.id), encode(state));
    await storage.put(generationKey, encodeGeneration(1));

    const realConditionalBatch = storage.conditionalBatch.bind(storage);
    let intercepted = false;
    storage.conditionalBatch = async (conditions, operations) => {
      if (!intercepted) {
        // Simulate a concurrent purge of the SAME id committing in the window
        // between this call's read (above) and its commit (here): it bumps
        // `wf-gen:<id>` from 1 to 2 before this commit's own CAS runs.
        intercepted = true;
        await storage.put(generationKey, encodeGeneration(2));
      }
      return realConditionalBatch(conditions, operations);
    };

    expect(await throwingRejectionOf(purgeWorkflow(internals, state, () => {}))).toThrow(
      `Purge commit for workflow "${state.id}" lost its precondition.`,
    );
    // The concurrent purge's generation 2 must survive untouched.
    expect(decodeGeneration((await storage.get(generationKey))!)).toBe(2);
  });
});

/**
 * COR-3668. Each workflow asks one remote Activity and then ends, leaving its task in the state the
 * name says, with a claimed attempt and a recorded delivery. Every input and answer is its own text.
 */
describe("a purged workflow's tasks", () => {
  const engines: Engine[] = [];
  afterEach(() => {
    for (const engine of engines.splice(0)) engine[Symbol.dispose]();
  });

  type Ending = 'queued' | 'leased' | 'dead-lettered' | 'completed';
  const taskOf = (workflowId: string): string => `async-act:v1:${workflowId}:0:1`;
  const inputOf = (workflowId: string): string => `planted-input<${workflowId}>`;
  const outputOf = (workflowId: string): string => `planted-output<${workflowId}>`;
  const serve = (engine: Engine): ServeOptions => ({ engine }) as unknown as ServeOptions;

  function open(storage: MemoryStorage, broker?: RemoteActivityBroker): Engine {
    const engine = new Engine({
      storage,
      activityExecution: { mode: 'remote', ...(broker === undefined ? {} : { broker }) },
    });
    engines.push(engine);
    const ask = activity({ name: 'ask', execute: async (input: string) => input });
    for (const options of [{ name: 'asking' }, { name: 'asking-alone', concurrency: { max: 1 } }]) {
      engine.register(
        workflow(options)
          .activities({ ask })
          .execute(async function* (context, input: string) {
            yield* context.run(ask, input);
            return 'done';
          }),
      );
    }
    return engine;
  }

  async function claim(storage: MemoryStorage, operationId: string): Promise<string> {
    const attemptToken = crypto.randomUUID();
    const claimed = await commitTaskLedgerTransition(
      storage,
      operationId,
      (current, now) =>
        claimQueued(
          current,
          {
            expectedGeneration: current?.generation ?? 0,
            attemptToken,
            workerSessionId: 'worker-1',
            leaseDurationMilliseconds: 30_000,
          },
          now,
        ),
      1,
      [],
      async (_current, next, now) => [
        buildClaimAttemptRecordWrite({
          operationId,
          attempt: next.attempt,
          attemptTokenDigest: digestAttemptToken(attemptToken),
          workerSessionId: next.workerSessionId,
          claimedAt: now,
        }),
      ],
    );
    if (!claimed.ok) throw new Error(claimed.reason);
    return attemptToken;
  }

  /** Runs one workflow to its end and returns the token of its one attempt, if it had one. */
  async function run(engine: Engine, workflowId: string, ending: Ending): Promise<string> {
    const storage = engine.storage as MemoryStorage;
    const operationId = taskOf(workflowId);
    const handle = await engine.start('asking', inputOf(workflowId), { id: workflowId });
    await waitUntil(async () => (await storage.get(taskLedgerKey(operationId))) !== null, {
      message: `the task of ${workflowId}`,
    });
    let attemptToken = '';
    if (ending !== 'queued') attemptToken = await claim(storage, operationId);
    if (ending === 'completed') {
      const applied = await applyWorkerTaskResult(
        serve(engine),
        undefined,
        { operationId, attemptToken, status: 'completed', value: outputOf(workflowId) },
        'worker-1',
      );
      if (!applied.ok) throw new Error(applied.reason);
      await handle.result();
    }
    if (ending === 'dead-lettered') {
      const digest = { attemptToken, resultDigest: 'digest' };
      const steps = [
        (current: RemoteTaskRecord | null) =>
          beginCompletion(current, {
            attemptToken,
            pendingStatus: 'completed',
            pendingResultDigest: 'digest',
          }),
        (current: RemoteTaskRecord | null, now: number) =>
          commitDeadLetter(
            current,
            { ...digest, value: outputOf(workflowId), persistenceFailureReason: 'disk full' },
            now,
          ),
      ];
      for (const step of steps) {
        const moved = await commitTaskLedgerTransition<RemoteTaskRecord>(
          storage,
          operationId,
          step,
        );
        if (!moved.ok) throw new Error(moved.reason);
      }
    }
    if (ending !== 'queued') {
      await recordTaskResultDelivery(
        serve(engine),
        {
          operationId,
          attemptToken,
          transport: 'webSocket',
          workerId: 'worker-1',
          submittedStatus: 'completed',
        },
        { outcome: 'acknowledged', disposition: 'applied' },
      );
    }
    if (ending !== 'completed') {
      const ended = rejectionOf(handle.result());
      await engine.cancel(workflowId);
      await ended;
    }
    return attemptToken;
  }

  async function contents(storage: MemoryStorage): Promise<[string, string][]> {
    const entries: [string, string][] = [];
    for await (const [key, value] of storage.scan('')) {
      entries.push([key, Buffer.from(value).toString('latin1')]);
    }
    return entries;
  }

  /** Every key in the whole store that names the workflow's task or holds text it was given. */
  async function traces(storage: MemoryStorage, workflowId: string): Promise<string[]> {
    const operationId = taskOf(workflowId);
    const planted = [inputOf(workflowId), outputOf(workflowId)];
    const entries = await contents(storage);
    return entries
      .filter(
        ([key, value]) =>
          key.includes(operationId) ||
          key.includes(encodeURIComponent(operationId)) ||
          planted.some((text) => value.includes(text)),
      )
      .map(([key]) => key);
  }

  async function taskRows(storage: MemoryStorage, workflowId: string): Promise<string[]> {
    const id = encodeURIComponent(taskOf(workflowId));
    const entries = await contents(storage);
    return entries
      .map(([key]) => key)
      .filter(
        (key) =>
          key === `task-ledger:${id}` ||
          key === `task-result-delivery:${id}` ||
          key.startsWith(`task-attempt:${id}:`),
      )
      .map((key) => key.slice(0, key.indexOf(':')))
      .toSorted();
  }
  const ALL_THREE = ['task-attempt', 'task-ledger', 'task-result-delivery'];

  for (const ending of ['queued', 'leased', 'dead-lettered', 'completed'] as const) {
    it(`leave nothing in the store after purgeById, when the task was ${ending}`, async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await run(engine, 'asked', ending);
      expect(await taskRows(storage, 'asked')).toEqual(
        ending === 'queued' ? ['task-ledger'] : ALL_THREE,
      );

      expect(await engine.purgeById('asked')).toBe(true);
      expect(await traces(storage, 'asked')).toEqual([]);
    });
  }

  it('leave nothing in the store after a bulk purge', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'one', 'completed');
    await run(engine, 'two', 'leased');

    expect(await engine.purge()).toMatchObject({ deleted: 2 });
    expect(await traces(storage, 'one')).toEqual([]);
    expect(await traces(storage, 'two')).toEqual([]);
  });

  it('are told apart from those of a workflow whose ID starts the same', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    for (const id of ['a:1', 'a:1:2', 'a:10']) await run(engine, id, 'completed');
    const others = async () => {
      const entries = await contents(storage);
      return entries.filter(
        ([key]) =>
          key.includes(encodeURIComponent(taskOf('a:1:2'))) ||
          key.includes(encodeURIComponent(taskOf('a:10'))),
      );
    };
    const before = await others();

    await engine.purgeById('a:1');
    expect(await traces(storage, 'a:1')).toEqual([]);
    expect(await taskRows(storage, 'a:1:2')).toEqual(ALL_THREE);
    expect(await taskRows(storage, 'a:10')).toEqual(ALL_THREE);
    expect(await others()).toEqual(before);
  });

  it('are neither counted nor deleted by a dry run', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'one', 'completed');
    await run(engine, 'two', 'leased');
    const before = await contents(storage);

    expect(await engine.purge(undefined, { dryRun: true })).toMatchObject({ matched: 2 });
    expect(await contents(storage)).toEqual(before);
  });

  it('stay with a workflow that cannot be purged', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await engine.start('asking', inputOf('running'), { id: 'running' });
    await waitUntil(
      async () => {
        const rows = await taskRows(storage, 'running');
        return rows.length === 1;
      },
      { message: 'the task' },
    );
    expect(await engine.purgeById('running')).toBe(false);
    expect(await taskRows(storage, 'running')).toEqual(['task-ledger']);
  });

  it('answer a late result, heartbeat and cancel as a task that never existed does', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    const attemptToken = await run(engine, 'asked', 'leased');
    await engine.purgeById('asked');
    const before = await contents(storage);

    const answers = async (operationId: string) => {
      const context = minimalServerContext();
      const options = serve(engine);
      const url = new URL('http://localhost/v1/tasks/default/heartbeat');
      const heartbeat = await handleTaskHeartbeatRequest(
        context,
        options,
        new Request(url, {
          method: 'POST',
          body: JSON.stringify({ operationId, workerId: 'worker-1', attemptToken }),
        }),
        url,
      );
      const body = JSON.stringify(await heartbeat?.json());
      const result = await applyWorkerTaskResult(
        options,
        undefined,
        { operationId, attemptToken, status: 'completed', value: 'late' },
        'worker-1',
      );
      const text = JSON.stringify({
        result,
        heartbeat: [heartbeat?.status, body],
        cancelled: await cancelTask(context, options, operationId),
      });
      return text.replaceAll(operationId, '<task>');
    };
    const purged = await answers(taskOf('asked'));
    expect(purged).toBe(await answers(taskOf('never')));
    expect(JSON.parse(purged)).toMatchObject({
      result: { ok: false },
      heartbeat: [403, expect.any(String)],
      cancelled: false,
    });
    expect(await contents(storage)).toEqual(before);
  });

  it('are held to the purge only while a Worker could still claim them', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    for (const [id, ending, held] of [
      ['done', 'completed', false],
      ['held', 'leased', true],
    ] as const) {
      await run(engine, id, ending);
      const key = taskLedgerKey(taskOf(id));
      const expected = held ? [{ key, expectedValue: (await storage.get(key))! }] : [];
      expect(await addTaskRecordDeleteKeys(storage, new Set(), id)).toEqual(expected);
    }
  });

  it('take with them an attempt claimed while the purge was collecting', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'asked', 'queued');
    // A Worker claims the task after the purge listed its rows and before it commits.
    const commit = storage.conditionalBatch.bind(storage);
    let claimedBetween = false;
    storage.conditionalBatch = async (conditions, operations) => {
      const purging = operations.some(
        ({ type, key }) => type === 'delete' && key === KEYS.workflow('asked'),
      );
      if (purging && !claimedBetween) {
        claimedBetween = true;
        await claim(storage, taskOf('asked'));
      }
      return commit(conditions, operations);
    };

    expect(await engine.purgeById('asked')).toBe(true);
    expect(claimedBetween).toBe(true);
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  /** Runs `during` once, when the first listing of the keys under `prefix` has ended. */
  function afterListing(storage: MemoryStorage, prefix: string, during: () => Promise<unknown>) {
    const scan = storage.scan.bind(storage);
    const keys = storage.keys.bind(storage);
    let ran = false;
    async function* then<T>(listed: string, entries: AsyncIterable<T>): AsyncIterable<T> {
      yield* entries;
      if (ran || listed !== prefix) return;
      ran = true;
      await during();
    }
    storage.scan = (listed, options) => then(listed, scan(listed, options));
    storage.keys = (listed, options) => then(listed, keys(listed, options));
    return { ran: () => ran };
  }

  // The answer of a task still held is stored beside the run's pending records, under a prefix the
  // purge lists on its own. A Worker can send it after either listing.
  const listings = [
    ['tasks', taskLedgerKey('async-act:v1:asked:')],
    ['pending records', asyncActivityWorkflowPrefix('asked')],
  ] as const;
  for (const [listed, prefix] of listings) {
    for (const way of ['purgeById', 'start-new'] as const) {
      it(`take with them an answer that comes once ${way} has listed the ${listed}`, async () => {
        const storage = new MemoryStorage();
        const engine = open(storage);
        const attemptToken = await run(engine, 'asked', 'leased');
        const answering = afterListing(storage, prefix, () =>
          applyWorkerTaskResult(
            serve(engine),
            undefined,
            {
              operationId: taskOf('asked'),
              attemptToken,
              status: 'completed',
              value: outputOf('asked'),
            },
            'worker-1',
          ),
        );
        if (way === 'purgeById') {
          expect(await engine.purgeById('asked')).toBe(true);
          expect(await traces(storage, 'asked')).toEqual([]);
        } else {
          await engine.start('asking', 'fresh', { id: 'asked', onTerminalConflict: 'start-new' });
          const entries = await contents(storage);
          const kept = entries.filter(([, value]) => value.includes('planted-'));
          expect(kept.map(([key]) => key)).toEqual([]);
        }
        expect(answering.ran()).toBe(true);
      });
    }
  }

  it('take with them an attempt claimed while a start under the same ID was collecting', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'asked', 'queued');
    const claiming = afterListing(storage, asyncActivityWorkflowPrefix('asked'), () =>
      claim(storage, taskOf('asked')),
    );
    await engine.start('asking', 'fresh', { id: 'asked', onTerminalConflict: 'start-new' });
    expect(claiming.ran()).toBe(true);
    const entries = await contents(storage);
    expect(entries.filter(([key]) => key.startsWith('task-attempt:'))).toEqual([]);
  });

  it('are not written back by a delayed redispatch that a server still holds', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'asked', 'queued');
    const record = decodeRemoteTaskRecord(await storage.get(taskLedgerKey(taskOf('asked'))));
    await engine.purgeById('asked');

    const dispatched = await dispatchTaskImpl(
      minimalServerContext(),
      serve(engine),
      taskDispatchFromLedgerRecord(record!),
      { redispatch: true },
    );
    expect(dispatched).toBe(false);
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  it('are not written by an enqueue that was under way when the workflow was purged', async () => {
    const storage = new MemoryStorage();
    const real = new EngineOwnedRemoteActivityBroker(storage, {}, () => {});
    const { promise: purged, resolve: afterPurge } = Promise.withResolvers<void>();
    let enqueue: Promise<void> | undefined;
    const engine = open(storage, {
      enqueue: (request) => {
        enqueue = purged.then(() => real.enqueue(request));
        return enqueue;
      },
    });
    const handle = await engine.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(() => enqueue !== undefined, { message: 'the enqueue' });
    const ended = rejectionOf(handle.result());
    await engine.cancel('asked');
    await ended;
    expect(await engine.purgeById('asked')).toBe(true);

    afterPurge();
    await enqueue;
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  /** Runs `during` once, just before the first batch that `matches`, and says when both are done. */
  function interrupt(
    storage: MemoryStorage,
    matches: (operations: readonly BatchOperation[]) => boolean,
    during: () => Promise<unknown>,
  ): { readonly ran: () => boolean; readonly settled: () => boolean } {
    const write = storage.batch.bind(storage);
    const commit = storage.conditionalBatch.bind(storage);
    let ran = false;
    let settled = false;
    async function around<T>(operations: readonly BatchOperation[], next: () => Promise<T>) {
      if (ran || !matches(operations)) return next();
      ran = true;
      await during();
      const result = await next();
      settled = true;
      return result;
    }
    storage.batch = (operations) => around(operations, () => write(operations));
    storage.conditionalBatch = (conditions, operations) =>
      around(operations, () => commit(conditions, operations));
    return { ran: () => ran, settled: () => settled };
  }
  /** An engine whose latest enqueue, through the engine's own broker, a test can wait for. */
  function openHeld(storage: MemoryStorage) {
    const broker = new EngineOwnedRemoteActivityBroker(storage, {}, () => {});
    let enqueue: Promise<void> | undefined;
    const engine = open(storage, {
      enqueue: (request) => {
        enqueue = broker.enqueue(request);
        return enqueue;
      },
    });
    return { engine, enqueued: () => enqueue };
  }
  const puts = (written: string) => (operations: readonly BatchOperation[]) =>
    operations.some(({ type, key }) => type === 'put' && key === written);
  const creates = (workflowId: string) => puts(taskLedgerKey(taskOf(workflowId)));
  const purges = (workflowId: string) => (operations: readonly BatchOperation[]) =>
    operations.some(({ type, key }) => type === 'delete' && key === KEYS.workflow(workflowId));

  it('are not written by an enqueue that commits between the scan and the delete of a purge', async () => {
    const storage = new MemoryStorage();
    const { promise: scanned, resolve: afterScan } = Promise.withResolvers<void>();
    const creating = interrupt(storage, creates('asked'), () => scanned);
    const asking = openHeld(storage);
    const purging = open(storage);
    await asking.engine.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(() => creating.ran(), { message: 'the enqueue to reach its commit' });

    // A cancel stores the run's end first and removes its pending token later. Purge in between.
    const { promise: purged, resolve: afterPurge } = Promise.withResolvers<void>();
    const token = KEYS.asyncActivity('asked', taskOf('asked'));
    const sweeping = interrupt(
      storage,
      (operations) =>
        !purges('asked')(operations) &&
        operations.some(({ type, key }) => type === 'delete' && key === token),
      () => purged,
    );
    const cancelled = asking.engine.cancel('asked');
    await waitUntil(() => sweeping.ran(), { message: 'the run to end' });
    expect(await storage.get(token)).not.toBeNull();
    const deleting = interrupt(storage, purges('asked'), async () => {
      afterScan();
      await asking.enqueued();
    });
    expect(await purging.purgeById('asked')).toBe(true);
    afterPurge();
    await cancelled;
    expect(deleting.ran()).toBe(true);
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  it('are not named by a pending token that is stored after the purge', async () => {
    const storage = new MemoryStorage();
    const purging = open(storage);
    const registering = interrupt(
      storage,
      puts(KEYS.asyncActivity('asked', taskOf('asked'))),
      async () => {
        await purging.cancel('asked');
        await purging.purgeById('asked');
      },
    );
    const asked: string[] = [];
    const engine = open(storage, {
      enqueue: async ({ workflowId }) => {
        asked.push(workflowId);
      },
    });
    await engine.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(() => registering.settled(), { message: 'the token write to settle' });
    expect(await traces(storage, 'asked')).toEqual([]);
    // Nothing is enqueued for the ended run either: a run started after it reaches the broker first.
    await engine.start('asking', inputOf('later'), { id: 'later' });
    await waitUntil(() => asked.includes('later'), { message: 'the later run to enqueue' });
    expect(asked).toEqual(['later']);
  });

  it("are not followed by an answer that the run's engine stores after the purge", async () => {
    const storage = new MemoryStorage();
    const asking = open(storage);
    const purging = open(storage);
    await asking.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(async () => (await storage.get(taskLedgerKey(taskOf('asked')))) !== null, {
      message: 'the task',
    });
    const answering = interrupt(
      storage,
      puts(KEYS.asyncActivityResolution('asked', taskOf('asked'))),
      async () => {
        await purging.cancel('asked');
        await purging.purgeById('asked');
      },
    );
    const refused = await throwingRejectionOf(
      asking.completeAsyncActivity(taskOf('asked'), outputOf('asked')),
    );
    expect(refused).toThrow('No pending async activity found');
    expect(answering.settled()).toBe(true);
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  it('are still written when the running workflow is changed during the enqueue', async () => {
    const storage = new MemoryStorage();
    const tagging = open(storage);
    const creating = interrupt(storage, creates('asked'), () => tagging.addTags('asked', 'urgent'));
    await openHeld(storage).engine.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(async () => (await storage.get(taskLedgerKey(taskOf('asked')))) !== null, {
      message: 'the task',
    });
    expect(creating.ran()).toBe(true);
  });

  it('are not written when their pending token goes while the enqueue is under way', async () => {
    const storage = new MemoryStorage();
    // The token goes when an answer is taken, and that leaves the workflow's record as it was.
    const token = KEYS.asyncActivity('asked', taskOf('asked'));
    const creating = interrupt(storage, creates('asked'), () => storage.delete(token));
    const asking = openHeld(storage);
    await asking.engine.start('asking', inputOf('asked'), { id: 'asked' });
    await waitUntil(() => creating.settled(), { message: 'the enqueue to reach its commit' });
    await asking.enqueued();
    expect(await storage.get(taskLedgerKey(taskOf('asked')))).toBeNull();
  });

  it('go once when two engines on one store purge the same workflow', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'asked', 'leased');
    const second = open(storage);

    const purged = await Promise.all([engine.purgeById('asked'), second.purgeById('asked')]);
    expect(purged.filter(Boolean)).toHaveLength(1);
    expect(await traces(storage, 'asked')).toEqual([]);
  });

  const restart = { id: 'asked', onTerminalConflict: 'start-new' } as const;
  const refusals: [string, (engine: Engine, storage: MemoryStorage) => Promise<unknown>][] = [
    [
      'the concurrency limit',
      async (engine) => {
        await engine.start('asking-alone', 'other', { id: 'other' });
        return engine.start('asking-alone', 'fresh', restart);
      },
    ],
    [
      'the concurrency limit, with a signal',
      async (engine) => {
        await engine.start('asking-alone', 'other', { id: 'other' });
        const signal = { name: 'go', signalId: 'go-1' };
        return engine.startOrSignal('asking-alone', 'fresh', signal, restart);
      },
    ],
    [
      'an input that cannot be encoded',
      (engine) => engine.start('asking', { [Symbol.toPrimitive]: 1, call: () => {} }, restart),
    ],
    [
      'a search attribute that is too long',
      (engine) => {
        const searchAttributes = { note: 'x'.repeat(100_000) };
        return engine.start('asking', 'fresh', { ...restart, searchAttributes });
      },
    ],
    [
      'a lost race',
      (engine, storage) => {
        interrupt(storage, puts(KEYS.workflow('asked')), () =>
          storage.put(KEYS.workflowGeneration('asked'), encodeGeneration(9)),
        );
        return engine.start('asking', 'fresh', restart);
      },
    ],
  ];
  for (const [reason, refuse] of refusals) {
    it(`stay as they were when a start under the same ID is refused for ${reason}`, async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await run(engine, 'asked', 'leased');
      const stored = async () => {
        const entries = await contents(storage);
        const kept = new Set([KEYS.workflow('asked'), ...(await traces(storage, 'asked'))]);
        return entries.filter(([key]) => kept.has(key));
      };
      const before = await stored();
      expect(before.map(([key]) => key)).toContain(taskLedgerKey(taskOf('asked')));

      expect(await rejectionOf(refuse(engine, storage))).toBeInstanceOf(Error);
      expect(await stored()).toEqual(before);
    });
  }

  for (const way of ['purge', 'purgeById', 'start-new'] as const) {
    it(`that cannot be read stay, and stop neither ${way} nor a run whose ID starts the same`, async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      for (const id of ['a:1', 'a:1:2']) await run(engine, id, 'completed');
      // Belongs to neither run as far as anyone can tell, and both runs' scans meet it.
      const unreadable = taskLedgerKey('async-act:v1:a:1:2:7:1');
      const task = await storage.get(taskLedgerKey(taskOf('a:1:2')));
      await storage.put(unreadable, task!.slice(0, 20));
      const reported = spyOn(console, 'error').mockImplementation(() => {});
      try {
        for (const id of ['a:1', 'a:1:2']) {
          if (way === 'purgeById') expect(await engine.purgeById(id)).toBe(true);
          if (way === 'start-new') {
            await engine.start('asking', 'fresh', { id, onTerminalConflict: 'start-new' });
          }
        }
        if (way === 'purge') expect(await engine.purge()).toMatchObject({ deleted: 2 });
        const reports = reported.mock.calls.filter(([text]) => String(text).includes(unreadable));
        expect(reports).toHaveLength(1);
      } finally {
        reported.mockRestore();
      }
      expect(await storage.get(unreadable)).toEqual(task!.slice(0, 20));
      const entries = await contents(storage);
      const planted = entries.filter(([, value]) => value.includes('planted-output'));
      expect(planted).toEqual([]);
    });
  }

  it('do not answer for a new run started under the same ID', async () => {
    const storage = new MemoryStorage();
    const engine = open(storage);
    await run(engine, 'asked', 'completed');
    await engine.start('asking', 'second input', {
      id: 'asked',
      onTerminalConflict: 'start-new',
    });
    await waitUntil(
      async () =>
        decodeRemoteTaskRecord(await storage.get(taskLedgerKey(taskOf('asked'))))?.input ===
        'second input',
      { message: "the new run's own task" },
    );
    expect(await traces(storage, 'asked')).toEqual(
      [
        `task-ledger:${encodeURIComponent(taskOf('asked'))}`,
        KEYS.asyncActivity('asked', taskOf('asked')),
      ].toSorted(),
    );
  });
});

class NonConditionalMemoryStorage extends MemoryStorage {
  override capabilities(): StorageCapabilities {
    return { ...super.capabilities(), conditionalBatch: false };
  }
}

describe('bulk purge on storage without conditional batches', () => {
  it('purges a workflow without fencing on the observed record', async () => {
    const storage = new NonConditionalMemoryStorage();
    const internals = createInternals(storage);
    const state = createWorkflowState('purge-unconditional', 3_000);
    await storage.put(KEYS.signalSequence(state.id), new Uint8Array([1]));
    await storage.put(KEYS.workflow(state.id), encode(state));

    expect(await purgeWorkflow(internals, state, () => {})).toBe(true);

    expect(await storage.get(KEYS.workflow(state.id))).toBeNull();
    expect(await storage.get(KEYS.signalSequence(state.id))).toBeNull();
  });
});
