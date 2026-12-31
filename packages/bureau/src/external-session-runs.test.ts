/**
 * COR-3134 — a Bureau session's own run can be an agent Bureau does not drive: a code-registered
 * external agent whose turns come from a runner port. Messages, mid-turn input, cancel, reviews,
 * tasks and the event stream behave as for any session; what a runner cannot do is refused with a
 * typed reason. Each row of the issue's outcome matrix is one test titled `row <N>`, and the
 * acceptance criteria that name a Bureau behavior have their own.
 *
 * The runner is `external-runner.test-support.ts`'s controlled one, which imports Operative only;
 * Bureau imports no runner package.
 */
import { EventType } from '@ag-ui/core';
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import {
  createAgent,
  createExternalAgent,
  type ExternalRunner,
  type ExternalTurnInput,
} from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import { MemoryStorage, type Storage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { AgentDefinitions } from './agent-catalog';
import { createMemoryAssetStorage } from './assets/storage';
import { BureauError, ContextBusyError } from './bureau-errors';
import { TASK_RECORD_KEY_PREFIX } from './task-registry';
import type { Bureau } from './bureau-types/facade';
import type { BureauOptions } from './bureau-types/options';
import { createBureau } from './create-bureau';
import { admitSessionInput, createSessionInputMailbox } from './session-input-durability';
import { CURRENT_SCHEMA_VERSION } from 'conversationalist';
import { createControlledRunner } from './external-runner.test-support';
import { runAgentInput, startRequest } from './http/ag-ui-fixtures.test-support';
import { FrameReader } from './http/ag-ui-stream.test-support';
import { createBureauHandler } from './http/create-bureau-handler';
import { createSqliteStorageFixture } from './test/storage-fixtures';

/** The persisted session metadata key of the runner's state: a one-way door, pinned literally. */
const RUNNER_STATE_METADATA_KEY = 'bureau:runnerState';
const PRINCIPAL = 'api-key:alice';
const ORIGIN_MS = Date.parse('2026-10-30T00:00:00.000Z');
const SECOND = 1_000;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A durable Bureau whose only agent, `codex`, is an external agent over `runner`. */
async function openBureau(
  runner: ExternalRunner,
  storage: Storage = new MemoryStorage(),
  options: Pick<BureauOptions<AgentDefinitions>, 'approvalAuthority'> = {},
) {
  const bureau = await createBureau<AgentDefinitions>({
    id: 'external-session-runs',
    agents: { codex: createExternalAgent({ name: 'codex', runner }) },
    storage,
    durable: true,
    assets: { storage: createMemoryAssetStorage() },
    onDiagnostic: () => undefined,
    ...options,
  });
  cleanups.push(() => bureau.dispose());
  return bureau;
}

/** A Bureau over one shared SQLite file, whose manual clock starts at `atMilliseconds`. */
async function openOver(
  database: ReturnType<typeof createSqliteStorageFixture>,
  atMilliseconds: number,
  agents: AgentDefinitions,
) {
  const bureau = await createBureau<AgentDefinitions>({
    id: 'external-session-runs',
    agents,
    storage: database.open(),
    durable: true,
    runtime: createManualRuntimeServices({ origin: new Date(atMilliseconds).toISOString() }),
    maintenance: 'automatic',
    onDiagnostic: () => undefined,
  });
  cleanups.push(() => bureau.dispose());
  return bureau;
}

/** A storage whose next write that names `marker` waits until the test lets it through. */
function gatedStorage() {
  const target = new MemoryStorage();
  let gate:
    | { readonly marker: string; readonly reached: () => void; readonly open: Promise<void> }
    | undefined;
  const storage = new Proxy(target, {
    get(held, property) {
      const member = Reflect.get(held, property, held) as unknown;
      if (typeof member !== 'function') return member;
      // Only the writes can be held; every other member is the storage's own.
      if (property !== 'conditionalBatch' && property !== 'batch' && property !== 'put') {
        return (member as (...given: unknown[]) => unknown).bind(held);
      }
      return async (...args: unknown[]) => {
        const waiting = gate;
        if (
          waiting !== undefined &&
          JSON.stringify(args, (_key, value) =>
            typeof value === 'bigint' ? String(value) : (value as unknown),
          ).includes(waiting.marker)
        ) {
          gate = undefined;
          waiting.reached();
          await waiting.open;
        }
        return (member as (...given: unknown[]) => unknown).apply(held, args);
      };
    },
  });
  return {
    storage,
    /** Holds the next write that names `marker`; `arrived` resolves once it is held. */
    hold(marker: string) {
      let reached!: () => void;
      let release!: () => void;
      const arrived = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      gate = { marker, reached, open };
      return { arrived, release };
    },
  };
}

async function statusOf(bureau: Bureau, taskId: string) {
  const task = await bureau.tasks.get(taskId);
  return task?.status;
}

async function finishTurn(controlled: ReturnType<typeof createControlledRunner>, index: number) {
  const turn = await controlled.turn(index);
  turn.finish();
}

async function revisionOf(bureau: Bureau, contextId: string) {
  const context = await bureau.contexts.get(contextId);
  return context?.revision;
}

async function settled(bureau: Bureau, taskId: string): Promise<void> {
  await waitUntil(
    async () => {
      const status = await statusOf(bureau, taskId);
      return status === 'completed' || status === 'failed' || status === 'canceled';
    },
    { message: `task ${taskId} settled` },
  );
  await bureau.internals.whenTaskRecorded(taskId);
}

/** The state a retry of an input reads, straight from the mailbox and the promotion records. */
async function receiptState(
  storage: Storage,
  sessionId: string,
  incarnation: string,
  input: { readonly id: string; readonly principal: string; readonly payload: string },
): Promise<string> {
  const replay = await admitSessionInput({
    storage,
    kv: textValueStore(storage, { disposeUnderlyingStorage: false }),
    sessionMailbox: createSessionInputMailbox(storage, sessionId, incarnation, 100),
    sessionId,
    id: input.id,
    principal: input.principal,
    deliveryMode: 'queue',
    incarnation,
    payload: { schemaVersion: CURRENT_SCHEMA_VERSION, incarnation, payload: input.payload },
    principalBacklogLimit: 100,
    sessionBacklogLimitForCrossSessionRead: 100,
    nowMs: Date.now(),
  });
  if (replay.outcome !== 'replayed') throw new Error(`expected a replay, got ${replay.outcome}`);
  return replay.receipt.state;
}

/** The rows of a context's transcript, as `[id, role, text]`. */
async function transcript(bureau: Bureau, contextId: string) {
  const context = await bureau.contexts.get(contextId);
  const history = context?.conversationHistory;
  return (history?.ids ?? []).map((id) => {
    const message = history?.messages[id];
    return [
      id,
      message?.role,
      typeof message?.content === 'string' ? message.content : '',
    ] as const;
  });
}

/** A test's start of a turn: the task, and the turn the runner was handed for it. */
async function startTurn(
  bureau: Bureau,
  controlled: ReturnType<typeof createControlledRunner>,
  message = 'hello',
  contextId?: string,
) {
  const index = controlled.turns.length;
  const task = await bureau.tasks.start('codex', message, {
    principal: PRINCIPAL,
    ...(contextId === undefined ? {} : { contextId }),
  });
  const turn = await controlled.turn(index);
  return { task, turn };
}

describe('an answer remembered for the rest of a chat', () => {
  it('counts for a person’s turn, and not once an API key’s words are behind it', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner, new MemoryStorage(), {
      approvalAuthority: async () => undefined,
    });
    const principal = 'person:alice';
    const task = await bureau.tasks.start('codex', 'hello', { principal });
    const turn = await controlled.turn(0);
    expect(await turn.input.approvals.mayRemember?.()).toBe(true);
    const fromKey = {
      id: 'from-a-key',
      principal,
      deliveryMode: 'queue' as const,
      payload: 'and this too',
      startedBy: 'api-key' as const,
    };
    const admitted = await bureau.contexts.input(task.contextId, fromKey);
    expect(admitted.outcome).toBe('admitted');
    expect(await turn.input.claimInput()).toEqual(['and this too']);
    expect(await turn.input.approvals.mayRemember?.()).toBe(false);
    turn.finish();
    await settled(bureau, task.id);

    await bureau.tasks.start('codex', 'hello', { principal, startedBy: 'api-key' });
    const begunByKey = await controlled.turn(1);
    expect(await begunByKey.input.approvals.mayRemember?.()).toBe(false);
    begunByKey.finish();
  });
});

describe('the outcome matrix of an external agent’s session run', () => {
  it('row 1', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled, 'hello');
    turn.emit({ type: 'message', text: 'hi there' });
    turn.finish();
    await settled(bureau, task.id);

    expect(controlled.turns).toHaveLength(1);
    expect(await statusOf(bureau, task.id)).toBe('completed');
    expect(await transcript(bureau, task.contextId)).toEqual([
      [expect.any(String), 'user', 'hello'],
      [`${task.id}:step:1`, 'assistant', 'hi there'],
    ]);

    // Listed as any run is: a task, in its context.
    const tasks = await bureau.tasks.list({ principal: PRINCIPAL, limit: 10 });
    expect(tasks.tasks.map((listed) => listed.id)).toContain(task.id);
    const contexts = await bureau.contexts.list();
    expect(contexts.map((listed) => listed.id)).toContain(task.contextId);

    // The same turn over AG-UI: one text message, then the run's end.
    const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });
    const reader = new FrameReader(
      await handler(startRequest(runAgentInput({ threadId: 'thread-1' }), {}, 'codex')),
    );
    const streamed = await controlled.turn(1);
    streamed.emit({ type: 'message', text: 'over the wire' });
    streamed.finish();
    const frames = await reader.rest();
    const types = frames.map((frame) => frame.event.type);
    expect(types.filter((type) => type === EventType.TEXT_MESSAGE_START)).toHaveLength(1);
    expect(types.at(-1)).toBe(EventType.RUN_FINISHED);
  });

  it('row 2', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    turn.emit({ type: 'message', text: 'done' });
    turn.finish();
    await settled(bureau, task.id);

    const admitted = await bureau.contexts.input(task.contextId, {
      id: 'late',
      principal: PRINCIPAL,
      deliveryMode: 'queue',
      payload: 'too late',
    });
    // An idle context has no run to take input: admission answers `session-terminal`, as for any
    // agent, and never admits a receipt, so the input is never delivered and no turn starts.
    expect(admitted).toEqual({ outcome: 'session-terminal', sessionId: task.contextId });
    expect(controlled.turns).toHaveLength(1);
  });

  it('row 3', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    const input = {
      id: 'more',
      principal: PRINCIPAL,
      deliveryMode: 'queue' as const,
      payload: 'and this too',
    };
    const first = await bureau.contexts.input(task.contextId, input);
    expect(first.outcome).toBe('admitted');

    expect(await turn.input.claimInput()).toEqual(['and this too']);
    expect(await turn.input.claimInput()).toEqual([]);
    const replay = await bureau.contexts.input(task.contextId, input);
    if (replay.outcome !== 'replayed') throw new Error(`expected replayed, got ${replay.outcome}`);
    expect(replay.receipt.state).toBe('promoted');

    turn.emit({ type: 'message', text: 'ok' });
    turn.finish();
    await settled(bureau, task.id);
    expect(await transcript(bureau, task.contextId)).toEqual([
      [expect.any(String), 'user', 'hello'],
      ['more', 'user', 'and this too'],
      [`${task.id}:step:1`, 'assistant', 'ok'],
    ]);
  });

  it('row 4', async () => {
    const controlled = createControlledRunner();
    const storage = new MemoryStorage();
    const bureau = await openBureau(controlled.runner, storage);
    const { task, turn } = await startTurn(bureau, controlled);
    const context = await bureau.contexts.get(task.contextId);
    const incarnation = context?.incarnation ?? '';
    const input = {
      id: 'unclaimed',
      principal: PRINCIPAL,
      deliveryMode: 'queue' as const,
      payload: 'never read',
    };
    const admitted = await bureau.contexts.input(task.contextId, input);
    if (admitted.outcome !== 'admitted') throw new Error(`expected admitted: ${admitted.outcome}`);
    expect(admitted.receipt.state).toBe('queued');

    turn.emit({ type: 'message', text: 'done' });
    turn.finish();
    await settled(bureau, task.id);
    // A retry of the input reads its receipt straight from the mailbox: the run's end cancels it.
    await waitUntil(
      async () => (await receiptState(storage, task.contextId, incarnation, input)) === 'canceled',
      { message: 'the unclaimed input read canceled' },
    );
  });

  it('row 5', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    const logged = await bureau.internals.kv?.list('steering-log:v1:');

    const answer = await bureau.contexts.steer(task.contextId, {
      id: 'pause-1',
      principal: PRINCIPAL,
      requestedValue: { target: 'pause' },
    });
    expect(answer).toEqual({ outcome: 'unsupported-capability', reason: 'external-runner' });
    expect(await bureau.internals.kv?.list('steering-log:v1:')).toEqual(logged);

    // The turn goes on.
    turn.emit({ type: 'message', text: 'still going' });
    turn.finish();
    await settled(bureau, task.id);
    expect(await statusOf(bureau, task.id)).toBe('completed');
  });

  it('row 6', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    const asked = turn.input.approvals.request({
      requestId: 'q-1',
      protocol: 'test',
      action: 'command',
      prompt: 'Run it?',
      signal: turn.input.signal,
    });
    const reviewId = `child-approval:${task.id}:${task.id}:q-1`;
    await waitUntil(() => bureau.reviews.list().some((review) => review.id === reviewId), {
      message: 'the review listed',
    });

    await bureau.tasks.cancel(task.id);
    expect(turn.input.signal.aborted).toBe(true);
    await settled(bureau, task.id);

    expect(await statusOf(bureau, task.id)).toBe('canceled');
    expect(await asked).toBe('closed');
    expect(await bureau.reviews.get(reviewId)).toMatchObject({ status: 'canceled' });
  });

  it('row 7', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    const outcomes: Record<string, string> = {};
    const ask = (requestId: string) =>
      turn.input.approvals
        .request({
          requestId,
          protocol: 'test',
          action: 'command',
          command: 'ls',
          prompt: `Run ${requestId}?`,
          signal: turn.input.signal,
        })
        .then((outcome) => (outcomes[requestId] = outcome));
    const reviewIdOf = (requestId: string) => `child-approval:${task.id}:${task.id}:${requestId}`;
    const asking = [ask('a'), ask('d'), ask('r')];
    await waitUntil(
      () => bureau.reviews.list().filter((r) => r.id.startsWith('child-')).length === 3,
      {
        message: 'three reviews listed',
      },
    );

    await bureau.reviews.resolve({
      id: reviewIdOf('a'),
      decision: 'approve',
      principal: PRINCIPAL,
    });
    await bureau.reviews.resolve({ id: reviewIdOf('d'), decision: 'deny', principal: PRINCIPAL });
    await bureau.reviews.resolve({
      id: reviewIdOf('r'),
      decision: 'reject',
      principal: PRINCIPAL,
      reason: 'not here',
    });
    await Promise.all(asking);

    expect(outcomes).toEqual({ a: 'approve', d: 'deny', r: 'deny' });
    expect(await bureau.reviews.get(reviewIdOf('a'))).toMatchObject({ status: 'approved' });
    expect(await bureau.reviews.get(reviewIdOf('d'))).toMatchObject({ status: 'denied' });
    expect(await bureau.reviews.get(reviewIdOf('r'))).toMatchObject({ status: 'rejected' });
    turn.finish();
    await settled(bureau, task.id);
  });

  it('row 8', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    const reviewId = `child-approval:${task.id}:${task.id}:q-1`;
    let outcome: string | undefined;
    void turn.input.approvals
      .request({
        requestId: 'q-1',
        protocol: 'test',
        action: 'file-change',
        prompt: 'Change it?',
        signal: turn.input.signal,
      })
      .then((value) => (outcome = value));
    // The management plane's task read, which refreshes the reviews of the run.
    const read = () => bureau.internals.taskRegistry.get(task.id, { refreshReviews: true });
    await waitUntil(
      async () => {
        const view = await read();
        return (view?.openWaits ?? []).length > 0;
      },
      { message: 'the review is an open wait of the task' },
    );

    const waiting = await read();
    expect(waiting?.openWaits).toEqual([
      { kind: 'human-wait', reviewId, signalName: 'child-approval' },
    ]);
    expect(await bureau.reviews.get(reviewId)).toMatchObject({ status: 'pending' });
    // The turn is unsettled: the review holds the task open, waiting on a person.
    expect(waiting?.status).toBe('input-required');
    expect(outcome).toBeUndefined();

    // Closing the turn closes the question nobody answered.
    turn.finish();
    await waitUntil(() => outcome !== undefined, { message: 'the question closed' });
    await settled(bureau, task.id);
    expect(outcome).toBe('closed');
    expect(await bureau.reviews.get(reviewId)).toMatchObject({ status: 'canceled' });
  });

  it('row 9', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    turn.emit({ type: 'state', state: { thread: 'thread-1' } });
    turn.emit({ type: 'message', text: 'partial' });
    turn.fail(new Error('the process died'));
    await settled(bureau, task.id);

    const view = await bureau.tasks.get(task.id);
    expect(view?.status).toBe('failed');
    expect(view?.statusMessage).toContain('the process died');

    const next = await startTurn(bureau, controlled, 'again', task.contextId);
    expect(next.turn.input.state).toEqual({ thread: 'thread-1' });
    next.turn.finish();
    await settled(bureau, next.task.id);
  });

  it('row 10', async () => {
    const database = createSqliteStorageFixture();
    cleanups.push(() => database.dispose());
    const open = (atMilliseconds: number, runner: ExternalRunner) =>
      openOver(database, atMilliseconds, { codex: createExternalAgent({ name: 'codex', runner }) });
    const first = createControlledRunner();
    const crashed = await open(ORIGIN_MS, first.runner);
    // A turn that ends leaves its state; the next one starts and never ends.
    const ended = await startTurn(crashed, first);
    ended.turn.emit({ type: 'state', state: 'saved-by-the-ended-turn' });
    ended.turn.finish();
    await settled(crashed, ended.task.id);
    const lost = await startTurn(crashed, first, 'second', ended.task.contextId);
    lost.turn.emit({ type: 'state', state: 'never-saved' });
    const reviewId = `child-approval:${lost.task.id}:${lost.task.id}:q-1`;
    void lost.turn.input.approvals.request({
      requestId: 'q-1',
      protocol: 'test',
      action: 'command',
      prompt: 'Run it?',
      signal: lost.turn.input.signal,
    });
    await waitUntil(() => crashed.reviews.list().some((review) => review.id === reviewId), {
      message: 'the review listed in the process that will be lost',
    });

    // The process restarts: its lease has lapsed by the next one's clock.
    const second = createControlledRunner();
    const booted = await open(ORIGIN_MS + 31 * SECOND, second.runner);
    await booted.recovery();
    await waitUntil(async () => (await statusOf(booted, lost.task.id)) === 'failed', {
      message: 'the task of the lost process settled',
    });

    const view = await booted.tasks.get(lost.task.id);
    expect(view?.finishReason).toBe('owner-lost');
    expect(
      await rejectionOf(
        booted.reviews.resolve({ id: reviewId, decision: 'approve', principal: PRINCIPAL }),
      ),
    ).toMatchObject({ code: 'NOT_FOUND' });
    // Not live: an archive is refused only for a context with a live task.
    expect(await booted.contexts.archive(lost.task.contextId)).toMatchObject({ changed: true });
    await booted.contexts.unarchive(lost.task.contextId);

    const next = await startTurn(booted, second, 'third', lost.task.contextId);
    expect(next.turn.input.state).toBe('saved-by-the-ended-turn');
    next.turn.finish();
    await settled(booted, next.task.id);
  });

  it('row 11', async () => {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const seed = await bureau.tasks.start('codex', 'seed', { principal: PRINCIPAL });
    await finishTurn(controlled, 0);
    await settled(bureau, seed.id);

    // Two starts at once on a context with no turn: one starts, the other is refused.
    const results = await Promise.allSettled([
      bureau.tasks.start('codex', 'a', { principal: PRINCIPAL, contextId: seed.contextId }),
      bureau.tasks.start('codex', 'b', { principal: PRINCIPAL, contextId: seed.contextId }),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const winner = results.find((result) => result.status === 'fulfilled');
    const loser = results.find((result) => result.status === 'rejected');
    if (winner?.status !== 'fulfilled' || loser?.status !== 'rejected') {
      throw new Error('one start should have won and the other lost');
    }
    expect(loser.reason).toBeInstanceOf(BureauError);
    expect((loser.reason as BureauError).code).toBe('CONFLICT');
    // The seed turn and the winner's: the loser started no runner turn.
    expect(controlled.turns).toHaveLength(2);

    // The winner's turn holds the context; once its end is recorded, the context is free again.
    await finishTurn(controlled, 1);
    await settled(bureau, winner.value.id);
    const after = await bureau.tasks.start('codex', 'c', {
      principal: PRINCIPAL,
      contextId: seed.contextId,
    });
    await finishTurn(controlled, 2);
    await settled(bureau, after.id);
  });
});

describe('a start that read the context while an earlier turn held it', () => {
  it('hands its runner the history with that turn’s answer, and the state it left', async () => {
    const controlled = createControlledRunner();
    const gated = gatedStorage();
    const bureau = await openBureau(controlled.runner, gated.storage);
    const seed = await startTurn(bureau, controlled, 'seed');
    seed.turn.emit({ type: 'message', text: 'first answer' });
    seed.turn.finish();
    await settled(bureau, seed.task.id);

    // Turn A runs. Start B reads the context, and waits where it has yet to claim it.
    const running = await startTurn(bureau, controlled, 'a', seed.task.contextId);
    const held = gated.hold('command-ledger:v1:entry:');
    const second = bureau.tasks.start('codex', 'b', {
      principal: PRINCIPAL,
      contextId: seed.task.contextId,
      commandId: 'start-b',
    });
    await held.arrived;

    // Turn A ends, with its answer and its state recorded, while B is still waiting.
    running.turn.emit({ type: 'state', state: 'left-by-a' });
    running.turn.emit({ type: 'message', text: 'second answer' });
    running.turn.finish();
    await settled(bureau, running.task.id);
    held.release();
    const started = await second;
    const turn = await controlled.turn(2);

    expect(turn.input.history.ids).toContain(`${running.task.id}:step:1`);
    expect(turn.input.state).toBe('left-by-a');
    turn.finish();
    await settled(bureau, started.id);
  });
});

describe('a context whose external run the owner-lost sweep settled', () => {
  it('is not live to a Bureau that has no such agent registered, so it archives', async () => {
    const database = createSqliteStorageFixture();
    cleanups.push(() => database.dispose());
    const lostRunner = createControlledRunner();
    const crashed = await openOver(database, ORIGIN_MS, {
      codex: createExternalAgent({ name: 'codex', runner: lostRunner.runner }),
    });
    const lost = await startTurn(crashed, lostRunner);

    const booted = await openOver(database, ORIGIN_MS + 31 * SECOND, {
      codex: createExternalAgent({ name: 'codex', runner: createControlledRunner().runner }),
    });
    await booted.recovery();
    await waitUntil(async () => (await statusOf(booted, lost.task.id)) === 'failed', {
      message: 'the task of the lost process settled',
    });
    await booted.dispose();

    // A Bureau that boots later without the external agent: the run's own record says it is
    // external, so the engine, which never held it, is not asked and the context is not live.
    const bare = await openOver(database, ORIGIN_MS + 62 * SECOND, {
      other: createAgent({
        generate: async () => ({ content: 'ok', toolCalls: [] }),
        toolbox: createToolbox([]),
      }),
    });
    expect(await bare.contexts.archive(lost.task.contextId)).toMatchObject({ changed: true });
  });
});

describe('task retention removes the record of an external run', () => {
  /**
   * A context whose external turn was lost with its process and settled `owner-lost` by the next
   * one, whose session still reads running, and whose task record retention then removed. The
   * Bureau is a later process: it holds no run for the context.
   */
  async function contextWithExpiredRecord() {
    const database = createSqliteStorageFixture();
    cleanups.push(() => database.dispose());
    const lostRunner = createControlledRunner();
    const agents = (runner: ExternalRunner) => ({
      codex: createExternalAgent({ name: 'codex', runner }),
    });
    const crashed = await openOver(database, ORIGIN_MS, agents(lostRunner.runner));
    const lost = await startTurn(crashed, lostRunner);
    const later = await openOver(
      database,
      ORIGIN_MS + 31 * SECOND,
      agents(createControlledRunner().runner),
    );
    await later.recovery();
    await waitUntil(async () => (await statusOf(later, lost.task.id)) === 'failed', {
      message: 'the task of the lost process settled',
    });
    const removed = await later.internals.taskRegistry.expire(Number.MAX_SAFE_INTEGER, new Set());
    expect(removed).toBeGreaterThan(0);
    expect(await later.internals.taskRegistry.record(lost.task.id)).toBeUndefined();
    return { bureau: later, contextId: lost.task.contextId };
  }

  it('leaves the context not live, so it archives', async () => {
    const { bureau, contextId } = await contextWithExpiredRecord();
    expect(await bureau.contexts.archive(contextId)).toMatchObject({ changed: true });
  });

  it('still refuses what a runner cannot do', async () => {
    const { bureau, contextId } = await contextWithExpiredRecord();
    const answer = await bureau.contexts.steer(contextId, {
      id: 'steer-after-expiry',
      principal: PRINCIPAL,
      requestedValue: { target: 'pause' },
    });
    expect(answer).toEqual({ outcome: 'unsupported-capability', reason: 'external-runner' });
    const refused = await rejectionOf(
      bureau.contexts.fork(contextId, {
        owner: PRINCIPAL,
        commandId: 'fork-after-expiry',
        throughMessageId: null,
      }),
    );
    expect(refused).toBeInstanceOf(BureauError);
    expect((refused as BureauError).code).toBe('UNSUPPORTED_CAPABILITY');
  });

  it('keeps a start still writing its record live: the session is saved before the record is', async () => {
    const controlled = createControlledRunner();
    const gated = gatedStorage();
    const bureau = await openBureau(controlled.runner, gated.storage);
    const held = gated.hold(TASK_RECORD_KEY_PREFIX);
    const starting = bureau.tasks.start('codex', 'hello', {
      principal: PRINCIPAL,
      contextId: 'context-in-flight',
    });
    await held.arrived;

    expect(await rejectionOf(bureau.contexts.archive('context-in-flight'))).toBeInstanceOf(
      ContextBusyError,
    );
    held.release();
    const task = await starting;
    await finishTurn(controlled, 0);
    await settled(bureau, task.id);
  });
});

describe('a stalled turn that ends after a newer one started', () => {
  it('does not put its older state over the newer turn’s', async () => {
    const database = createSqliteStorageFixture();
    cleanups.push(() => database.dispose());
    const stalledRunner = createControlledRunner();
    const stalled = await openOver(database, ORIGIN_MS, {
      codex: createExternalAgent({ name: 'codex', runner: stalledRunner.runner }),
    });
    const older = await startTurn(stalled, stalledRunner);
    older.turn.emit({ type: 'state', state: 'older' });

    // The stalled owner's lease lapses: the next process settles its task and runs a newer turn.
    const nextRunner = createControlledRunner();
    const next = await openOver(database, ORIGIN_MS + 31 * SECOND, {
      codex: createExternalAgent({ name: 'codex', runner: nextRunner.runner }),
    });
    await next.recovery();
    await waitUntil(async () => (await statusOf(next, older.task.id)) === 'failed', {
      message: 'the task of the stalled process settled',
    });
    const newer = await startTurn(next, nextRunner, 'newer', older.task.contextId);
    newer.turn.emit({ type: 'state', state: 'newer' });
    newer.turn.finish();
    await settled(next, newer.task.id);

    // The stalled turn finally ends.
    older.turn.finish();
    await stalled.internals.whenTaskRecorded(older.task.id);

    const context = await next.contexts.get(older.task.contextId);
    expect(context?.metadata[RUNNER_STATE_METADATA_KEY]).toEqual({
      runner: nextRunner.runner.name,
      state: 'newer',
    });
    expect(context?.metadata['lastRunId']).toBe(newer.task.id);
  });
});

describe('the runner’s state', () => {
  it('is written when a turn ends however it ends, and unchanged when no state came', async () => {
    const controlled = createControlledRunner('thread-runner');
    const bureau = await openBureau(controlled.runner);
    const metadataOf = async (contextId: string) => {
      const context = await bureau.contexts.get(contextId);
      return context?.metadata[RUNNER_STATE_METADATA_KEY];
    };

    // Completed.
    const one = await startTurn(bureau, controlled, 'one');
    one.turn.emit({ type: 'state', state: { n: 1 } });
    one.turn.emit({ type: 'state', state: { n: 2 } });
    one.turn.finish();
    await settled(bureau, one.task.id);
    expect(await metadataOf(one.task.contextId)).toEqual({
      runner: 'thread-runner',
      state: { n: 2 },
    });

    // No state event: unchanged.
    const two = await startTurn(bureau, controlled, 'two', one.task.contextId);
    expect(two.turn.input.state).toEqual({ n: 2 });
    two.turn.finish();
    await settled(bureau, two.task.id);
    expect(await metadataOf(one.task.contextId)).toEqual({
      runner: 'thread-runner',
      state: { n: 2 },
    });

    // Aborted.
    const three = await startTurn(bureau, controlled, 'three', one.task.contextId);
    three.turn.emit({ type: 'state', state: { n: 3 } });
    await bureau.tasks.cancel(three.task.id);
    await settled(bureau, three.task.id);
    expect(await metadataOf(one.task.contextId)).toEqual({
      runner: 'thread-runner',
      state: { n: 3 },
    });

    // Failed.
    const four = await startTurn(bureau, controlled, 'four', one.task.contextId);
    expect(four.turn.input.state).toEqual({ n: 3 });
    four.turn.emit({ type: 'state', state: { n: 4 } });
    four.turn.fail(new Error('died'));
    await settled(bureau, four.task.id);
    expect(await metadataOf(one.task.contextId)).toEqual({
      runner: 'thread-runner',
      state: { n: 4 },
    });
  });

  it('is handed to the next turn only when the runner it names is the runner that runs it', async () => {
    const controlled = createControlledRunner('current-runner');
    const bureau = await openBureau(controlled.runner);
    const one = await startTurn(bureau, controlled, 'one');
    one.turn.finish();
    await settled(bureau, one.task.id);

    await bureau.internals.sessionStore?.update(one.task.contextId, (session) =>
      session === undefined
        ? undefined
        : {
            ...session,
            metadata: {
              ...session.metadata,
              [RUNNER_STATE_METADATA_KEY]: { runner: 'another-runner', state: 'theirs' },
            },
          },
    );
    const two = await startTurn(bureau, controlled, 'two', one.task.contextId);
    expect(two.turn.input.state).toBeUndefined();
    two.turn.finish();
    await settled(bureau, two.task.id);

    await bureau.internals.sessionStore?.update(one.task.contextId, (session) =>
      session === undefined
        ? undefined
        : {
            ...session,
            metadata: {
              ...session.metadata,
              [RUNNER_STATE_METADATA_KEY]: { runner: 'current-runner', state: 'ours' },
            },
          },
    );
    const three = await startTurn(bureau, controlled, 'three', one.task.contextId);
    expect(three.turn.input.state).toBe('ours');
    three.turn.finish();
    await settled(bureau, three.task.id);
  });
});

describe('what a runner cannot do is refused with a typed reason', () => {
  /** A context of an external agent whose turn has ended, with its last assistant row. */
  async function endedContext() {
    const controlled = createControlledRunner();
    const bureau = await openBureau(controlled.runner);
    const { task, turn } = await startTurn(bureau, controlled);
    turn.emit({ type: 'message', text: 'answer' });
    turn.finish();
    await settled(bureau, task.id);
    const before = await bureau.contexts.get(task.contextId);
    return { bureau, task, before };
  }

  async function refusal(promise: Promise<unknown>) {
    const error = await rejectionOf(promise);
    expect(error).toBeInstanceOf(BureauError);
    expect((error as BureauError).code).toBe('UNSUPPORTED_CAPABILITY');
  }

  it('contexts.fork', async () => {
    const { bureau, task, before } = await endedContext();
    await refusal(
      bureau.contexts.fork(task.contextId, {
        owner: PRINCIPAL,
        commandId: 'fork-1',
        throughMessageId: `${task.id}:step:1`,
      }),
    );
    expect(await bureau.contexts.list()).toHaveLength(1);
    expect(await revisionOf(bureau, task.contextId)).toBe(before?.revision);
  });

  it('contexts.regenerate', async () => {
    const { bureau, task, before } = await endedContext();
    await refusal(
      bureau.contexts.regenerate(task.contextId, {
        owner: PRINCIPAL,
        commandId: 'regenerate-1',
        messageId: `${task.id}:step:1`,
      }),
    );
    expect(await revisionOf(bureau, task.contextId)).toBe(before?.revision);
  });

  it('contexts.discardTurn', async () => {
    const { bureau, task, before } = await endedContext();
    await refusal(
      bureau.contexts.discardTurn(task.contextId, {
        owner: PRINCIPAL,
        commandId: 'discard-1',
        runId: task.id,
      }),
    );
    expect(await revisionOf(bureau, task.contextId)).toBe(before?.revision);
  });

  it('contexts.resumeTurn', async () => {
    const { bureau, task, before } = await endedContext();
    await refusal(
      bureau.contexts.resumeTurn(task.contextId, {
        owner: PRINCIPAL,
        commandId: 'resume-1',
        runId: task.id,
      }),
    );
    expect(await revisionOf(bureau, task.contextId)).toBe(before?.revision);
  });

  it('contexts.steer', async () => {
    const { bureau, task } = await endedContext();
    const logged = await bureau.internals.kv?.list('steering-log:v1:');
    const answer = await bureau.contexts.steer(task.contextId, {
      id: 'steer-1',
      principal: PRINCIPAL,
      requestedValue: { target: 'pause' },
    });
    expect(answer).toEqual({ outcome: 'unsupported-capability', reason: 'external-runner' });
    expect(await bureau.internals.kv?.list('steering-log:v1:')).toEqual(logged);
  });
});

describe('a catalog dispatch of an external agent', () => {
  it('keeps refusing it, as an agent with no run-options resolver, and runs no turn', async () => {
    const controlled = createControlledRunner();
    const bureau = await createBureau<AgentDefinitions>({
      agents: {
        codex: createExternalAgent({ name: 'codex', runner: controlled.runner }),
        default: createAgent({
          generate: ({ signal }) =>
            new Promise((_resolve, reject) =>
              signal?.addEventListener('abort', () => reject(signal.reason)),
            ),
          toolbox: createToolbox([]),
        }),
      },
      storage: new MemoryStorage(),
      durable: true,
      onDiagnostic: () => undefined,
    });
    cleanups.push(() => bureau.dispose());
    const parent = await bureau.tasks.start('default', 'plan');
    const outcome = await bureau.children.dispatch({
      parentRunId: parent.id,
      agentName: 'codex',
      input: 'work',
      childRunId: 'refused-child',
    });
    expect(outcome).toMatchObject({ outcome: 'rejected', code: 'start-failed' });
    expect(controlled.turns).toHaveLength(0);
  });
});

it('projects an external tool result and a reply through AG-UI', async () => {
  const controlled = createControlledRunner();
  const bureau = await openBureau(controlled.runner);
  const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });
  const reader = new FrameReader(
    await handler(startRequest(runAgentInput({ threadId: 'tool-thread' }), {}, 'codex')),
  );
  const turn = await controlled.turn(0);
  turn.emit({
    type: 'tool',
    call: { id: 'command-1', name: 'codex:command', arguments: { command: 'pwd' } },
    outcome: 'success',
    output: { output: '/work' },
  });
  turn.emit({ type: 'message', text: 'The working folder is ready.' });
  turn.finish();

  const frames = await reader.rest();
  expect(frames.find((frame) => frame.event.type === EventType.RUN_ERROR)).toBeUndefined();
  expect(frames.map((frame) => frame.event.type)).toEqual(
    expect.arrayContaining([
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_RESULT,
      EventType.TEXT_MESSAGE_START,
      EventType.RUN_FINISHED,
    ]),
  );
  expect(JSON.stringify(frames)).toContain('pwd');
  expect(JSON.stringify(frames)).toContain('/work');
});

describe('forking an external session through a recorded checkpoint', () => {
  it('persists the forked runner state and reuses it for an exact retry', async () => {
    const controlled = createControlledRunner();
    const calls: unknown[] = [];
    const bureau = await openBureau({
      ...controlled.runner,
      async fork(point) {
        calls.push(point);
        return { threadId: 'branch' };
      },
    });
    const first = await startTurn(bureau, controlled);
    first.turn.emit({ type: 'message', text: 'first', forkPoint: { turnId: 'one' } });
    first.turn.finish();
    await settled(bureau, first.task.id);
    const second = await startTurn(bureau, controlled, 'next', first.task.contextId);
    second.turn.emit({ type: 'message', text: 'second', forkPoint: { turnId: 'two' } });
    second.turn.finish();
    await settled(bureau, second.task.id);
    const request = {
      owner: PRINCIPAL,
      commandId: 'fork-first',
      throughMessageId: `${first.task.id}:step:1`,
    };

    const branch = await bureau.contexts.fork(first.task.contextId, request);
    expect(await bureau.contexts.fork(first.task.contextId, request)).toEqual(branch);
    expect(calls).toEqual([{ turnId: 'one' }]);
    const continued = await startTurn(bureau, controlled, 'continue', branch.contextId);
    expect(continued.turn.input.state).toEqual({ threadId: 'branch' });
    continued.turn.finish();
    await settled(bureau, continued.task.id);
  });
});

describe('external approval recovery', () => {
  for (const restart of ['after graceful shutdown', 'after the original process lease expires']) {
    it(`restores the same review and original turn ${restart}`, async () => {
      const database = createSqliteStorageFixture();
      cleanups.push(() => database.dispose());
      const original = createControlledRunner();
      const approvalRequest = (input: ExternalTurnInput) => {
        return input.approvals.requestDecision!({
          requestId: 'original-native-request',
          protocol: 'test',
          action: 'command',
          prompt: 'Run the harmless test command?',
          signal: input.signal,
        });
      };
      const checkpoint = { threadId: 'thread-1', activeTurnId: 'turn-2' };
      const decision = Promise.withResolvers<unknown>();
      const open = (runner: ExternalRunner, clock: number) =>
        openOver(database, clock, { codex: createExternalAgent({ name: 'codex', runner }) });
      const first = await open(
        { ...original.runner, resumeTurn: original.runner.runTurn },
        ORIGIN_MS,
      );
      const { task, turn } = await startTurn(first, original);
      if (turn.input.checkpoint === undefined)
        throw new Error('The original turn cannot checkpoint.');
      const reviewId = `child-approval:${task.id}:${task.id}:original-native-request`;
      turn.emit({ type: 'message', text: 'I will check the existing notes.' });
      await waitUntil(
        async () => {
          const rows = await transcript(first, task.contextId);
          return rows.some(([, , text]) => text === 'I will check the existing notes.');
        },
        { message: 'the finished step is stored before approval' },
      );
      await turn.input.checkpoint(checkpoint);
      void approvalRequest(turn.input);
      await waitUntil(() => first.reviews.list().some((review) => review.id === reviewId), {
        message: 'the original review is visible',
      });
      if (restart === 'after graceful shutdown') {
        turn.input.detaching?.addEventListener('abort', () => turn.finish(), { once: true });
        await first.dispose();
      }

      const next = await open(
        {
          name: original.runner.name,
          async *runTurn() {
            await Promise.resolve();
            throw new Error('Recovery must not start another turn.');
          },
          async *resumeTurn(input, saved) {
            expect(saved).toEqual(checkpoint);
            expect(input.runId).toBe(task.id);
            const outcome = await approvalRequest(input);
            decision.resolve(outcome);
            yield { type: 'message', text: 'Continued from the original approval.' };
          },
        },
        ORIGIN_MS + 31 * SECOND,
      );
      await next.recovery();
      await waitUntil(() => next.reviews.list().some((review) => review.id === reviewId), {
        message: 'the restarted Bureau lists the same review',
      });
      await waitUntil(
        async () => {
          const taskView = await next.internals.taskRegistry.get(task.id, { refreshReviews: true });
          return taskView?.status === 'input-required';
        },
        {
          message: 'the restored task is waiting for input',
        },
      );
      await next.reviews.resolve({
        id: reviewId,
        decision: 'deny',
        reason: 'Use the existing result.',
        principal: PRINCIPAL,
      });
      expect(await decision.promise).toEqual({
        outcome: 'deny',
        reason: 'Use the existing result.',
      });
      await settled(next, task.id);
      expect(await next.tasks.get(task.id)).toMatchObject({ status: 'completed' });
      expect(await next.reviews.get(reviewId)).toMatchObject({ status: 'denied' });
      const rows = await transcript(next, task.contextId);
      expect(rows.filter(([, role]) => role === 'assistant').map(([, , text]) => text)).toEqual([
        'I will check the existing notes.',
        'Continued from the original approval.',
      ]);
      turn.finish();
    });
  }
});
