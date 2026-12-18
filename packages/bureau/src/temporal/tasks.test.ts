/**
 * A Temporal-backed Bureau's Runs as tasks (COR-3188), over the fake client: a failed Run's failure
 * as Weft's view carries one, a visibility listing that fails as unavailable when it cannot finish,
 * a Run that does not answer still listed and marked unread, reads held to their deadlines and to
 * a few at once, a goal attempt's origin, a removed Run no longer held, and a cancel that waits for
 * the Run to report canceled.
 */
import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { ActivityFailure, ApplicationFailure, WorkflowFailedError } from '@temporalio/client';

import { BureauError } from '../bureau-errors';
import type { AgentExecutionReference } from '../weft-execution-driver';
import {
  goalAttemptWorkflowName,
  type SessionIdentity,
  type SessionState,
  sessionMemoKey,
  sessionStateQuery,
} from './contract';
import { createTemporalBureauExecution } from './driver';
import { createFakeTemporal, type FakeExecution } from './fake-temporal.test-support';
/** The bound the brief sets on a listing's reads of its Runs. */
const TASK_READ_CONCURRENCY = 8;

const principal = 'owner';
const scope = 'scope';

/** A Temporal-backed Bureau's tasks over the fake client, and a start of its `echo` agent. */
function harness(options: Parameters<typeof createFakeTemporal>[0] = {}) {
  const temporal = createFakeTemporal(options);
  const driver = createTemporalBureauExecution({
    client: temporal.client,
    taskQueue: 'queue',
    resolveAgent: (name) =>
      name === 'echo' ? { revision: 'echo-r1', maximumSteps: 2 } : undefined,
  })(scope);
  const tasks = driver.tasks;
  if (tasks === undefined) throw new Error('The Temporal driver serves no tasks.');
  const start = async (commandId: string): Promise<AgentExecutionReference> => {
    const started = await driver.start({
      principal,
      agentName: 'echo',
      commandId,
      input: commandId,
    });
    if (started.status !== 'admitted') throw new Error(`The start answered ${started.status}.`);
    return started.reference;
  };
  const execution = (reference: AgentExecutionReference): FakeExecution => {
    const found = temporal.executions.get(reference.run.id.split('@')[0] ?? '');
    if (found === undefined) throw new Error(`No execution of ${reference.run.id}.`);
    return found;
  };
  return { temporal, tasks, start, execution };
}

/** A state Query that answers the Run holds nothing, or one that never answers. */
const idle = (): SessionState => ({ review: undefined, result: undefined, verdict: undefined });
const silent = () => new Promise<never>(() => undefined);

describe("a failed Temporal Run's task", () => {
  it('carries the failure and message of the Activity failure that ended it', async () => {
    const { temporal, tasks, start } = harness();
    const failed = await start('failed');
    temporal.fail(
      failed.run.id.split('@')[0] ?? '',
      new WorkflowFailedError(
        'Workflow execution failed',
        new ActivityFailure(
          'Activity task failed',
          'bureauAgentStep',
          '1',
          undefined,
          'worker',
          ApplicationFailure.create({
            message: 'The agent revision could not be resolved',
            type: 'BUREAU_AGENT_UNAVAILABLE',
            nonRetryable: true,
          }),
        ),
        undefined,
      ),
    );
    const view = await tasks.get(failed.run.id);
    expect(view?.status).toBe('failed');
    expect(view?.finishReason).toBe('error');
    expect(view?.failure).toEqual({
      step: null,
      errorCode: 'BUREAU_AGENT_UNAVAILABLE',
      errorKind: null,
      toolCall: null,
    });
    expect(view?.statusMessage).toBe('The agent revision could not be resolved');
  });

  it("names no failure for a timed-out Run, only the Workflow's message", async () => {
    const { temporal, tasks, start } = harness();
    const timedOut = await start('timed-out');
    temporal.fail(
      timedOut.run.id.split('@')[0] ?? '',
      new WorkflowFailedError('Workflow execution timed out', undefined, undefined),
      'TIMED_OUT',
    );
    const view = await tasks.get(timedOut.run.id);
    expect(view?.status).toBe('failed');
    expect(view?.failure).toBeNull();
    expect(view?.statusMessage).toBe('Workflow execution timed out');
  });

  it('names the code UNKNOWN for a failure with no code, as Weft names a plain error', async () => {
    const { temporal, tasks, start } = harness();
    for (const type of [undefined, 'Error']) {
      const failed = await start(`untyped-${type ?? 'none'}`);
      temporal.fail(
        failed.run.id.split('@')[0] ?? '',
        new WorkflowFailedError(
          'Workflow execution failed',
          ApplicationFailure.create({
            message: 'Something broke',
            ...(type === undefined ? {} : { type }),
          }),
          undefined,
        ),
      );
      const view = await tasks.get(failed.run.id);
      expect(view?.failure).toEqual({
        step: null,
        errorCode: 'UNKNOWN',
        errorKind: null,
        toolCall: null,
      });
    }
  });

  it("carries the failure a completed Run's error result names, as Weft's events name it", async () => {
    const { temporal, tasks, start } = harness();
    const ended = async (commandId: string, failure: unknown) => {
      const reference = await start(commandId);
      temporal.complete(reference.run.id.split('@')[0] ?? '', {
        finishReason: 'error',
        error: 'The provider is down.',
        ...(failure === undefined ? {} : { failure }),
      });
      const view = await tasks.get(reference.run.id);
      expect(view?.status).toBe('failed');
      expect(view?.statusMessage).toBe('The provider is down.');
      return view?.failure;
    };
    expect(await ended('provider', { code: 'PROVIDER_DOWN', kind: 'generate', step: 2 })).toEqual({
      step: { index: 2, label: 'model' },
      errorCode: 'PROVIDER_DOWN',
      errorKind: 'generate',
      toolCall: null,
    });
    expect(
      await ended('tool', {
        code: 'UNKNOWN',
        kind: 'tool',
        step: 0,
        toolCall: { name: 'transfer', callId: 'call-1' },
      }),
    ).toEqual({
      step: { index: 0, label: 'transfer' },
      errorCode: 'UNKNOWN',
      errorKind: 'tool',
      toolCall: { name: 'transfer', callId: 'call-1' },
    });
    // What Weft would not publish is left out as Weft leaves it out.
    expect(await ended('free-text', { code: 'not a code', kind: 'not a kind', step: 1 })).toEqual({
      step: null,
      errorCode: 'UNKNOWN',
      errorKind: null,
      toolCall: null,
    });
    // A result an older Worker wrote carries the message alone.
    expect(await ended('older', undefined)).toEqual({
      step: null,
      errorCode: 'UNKNOWN',
      errorKind: null,
      toolCall: null,
    });
  });

  it('names no failure and no message for a canceled Run, as Weft drops them', async () => {
    const { tasks, start } = harness();
    const canceled = await start('canceled');
    expect(await tasks.cancel(canceled.run.id)).toEqual({ receipt: 'cancel-requested' });
    const view = await tasks.get(canceled.run.id);
    expect(view?.status).toBe('canceled');
    expect(view?.failure).toBeNull();
    expect(view?.statusMessage).toBeNull();
  });
});

describe('a Temporal task listing', () => {
  it('fails as unavailable when visibility does not answer in time', async () => {
    const held = Promise.withResolvers<void>();
    const { temporal, tasks, start } = harness({ beforeList: () => held.promise });
    await start('listed');
    const listing = rejectionOf(tasks.list({}));
    await waitUntil(() => temporal.listings.length === 1, { message: 'the listing to start' });
    expect(temporal.listings).toEqual([{ underDeadline: true }]);
    temporal.expireDeadlines();
    const error = await listing;
    expect(error).toBeInstanceOf(BureauError);
    expect((error as BureauError).code).toBe('STORAGE_UNAVAILABLE');
  });

  it('fails as unavailable when visibility fails', async () => {
    const { tasks, start } = harness({
      beforeList: () => {
        throw new Error('Visibility is down.');
      },
    });
    await start('listed');
    const error = await rejectionOf(tasks.list({}));
    expect(error).toBeInstanceOf(BureauError);
    expect((error as BureauError).code).toBe('STORAGE_UNAVAILABLE');
  });

  it('lists a running Run no Worker answers as working, its waits marked unread', async () => {
    const { temporal, tasks, start, execution } = harness();
    const read = await start('read');
    execution(read).queries.set(sessionStateQuery, idle);
    const unread = await start('unread');
    let asked = 0;
    execution(unread).queries.set(sessionStateQuery, () => {
      asked += 1;
      return silent();
    });
    const listing = tasks.list({});
    // Only the unread Run's read is still open once it has been asked.
    await waitUntil(() => asked === 1 && temporal.pendingDeadlines() === 1, {
      message: 'the Run to be read',
    });
    temporal.expireDeadlines();
    const listed = await listing;
    expect(listed.map((view) => view.id).toSorted()).toEqual(
      [read.run.id, unread.run.id].toSorted(),
    );
    const view = listed.find((candidate) => candidate.id === unread.run.id);
    expect(view?.status).toBe('working');
    expect(view?.openWaits).toEqual([]);
    expect(view?.statusMessage).toMatch(/waits are unread/);
    // A Run that was read carries no message.
    expect(listed.find((candidate) => candidate.id === read.run.id)?.statusMessage).toBeNull();
    // `get` marks it the same way.
    const got = tasks.get(unread.run.id);
    await waitUntil(() => asked === 2 && temporal.pendingDeadlines() === 1, {
      message: 'the Run to be read by its ID',
    });
    temporal.expireDeadlines();
    const gotView = await got;
    expect(gotView?.statusMessage).toBe(view?.statusMessage ?? '');
  });

  it("lists a closed Run whose result was not read by its Workflow's status, marked unread", async () => {
    const { temporal, tasks, start, execution } = harness();
    const failed = await start('failed');
    temporal.fail(
      failed.run.id.split('@')[0] ?? '',
      new WorkflowFailedError('Workflow execution failed', undefined, undefined),
    );
    // Its result is never read in time, as when no Worker can answer it.
    execution(failed).failure = undefined;
    execution(failed).result = silent();
    const completed = await start('completed');
    temporal.complete(completed.run.id.split('@')[0] ?? '', silent());
    const listing = tasks.list({});
    await waitUntil(() => temporal.pendingDeadlines() === 2, {
      message: 'both results to be read',
    });
    temporal.expireDeadlines();
    const listed = await listing;
    const unreadFailure = {
      step: null,
      errorCode: 'RESULT_UNREAD',
      errorKind: null,
      toolCall: null,
    };
    const failedView = listed.find((view) => view.id === failed.run.id);
    expect(failedView?.status).toBe('failed');
    expect(failedView?.failure).toEqual(unreadFailure);
    expect(failedView?.statusMessage).toMatch(/result is unread/);
    const completedView = listed.find((view) => view.id === completed.run.id);
    expect(completedView?.status).toBe('completed');
    expect(completedView?.failure).toEqual(unreadFailure);
    expect(completedView?.statusMessage).toMatch(/result is unread/);
  });

  it(`reads at most ${TASK_READ_CONCURRENCY} Runs at once`, async () => {
    const { tasks, start, execution } = harness();
    let reading = 0;
    let most = 0;
    const count = TASK_READ_CONCURRENCY * 3;
    for (let index = 0; index < count; index += 1) {
      const reference = await start(`run-${index}`);
      execution(reference).queries.set(sessionStateQuery, async () => {
        reading += 1;
        most = Math.max(most, reading);
        // Answers a few turns later, so every read started at once overlaps.
        for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
        reading -= 1;
        return idle();
      });
    }
    const listed = await tasks.list({});
    expect(listed).toHaveLength(count);
    expect(most).toBeLessThanOrEqual(TASK_READ_CONCURRENCY);
  });
});

describe("a goal attempt's task", () => {
  it('has the origin of its goal, as a Weft goal attempt does', async () => {
    const { temporal, tasks } = harness();
    const workflowId = `bureau-${'a'.repeat(64)}`;
    const identity: SessionIdentity = {
      version: 1,
      scope,
      principal,
      sessionId: workflowId,
      commandId: 'goal/goal-1/2',
      digest: '0'.repeat(64),
      agentName: 'echo',
      goalId: 'goal-1',
    };
    const started = await temporal.workflow.start(goalAttemptWorkflowName, {
      workflowId,
      memo: { [sessionMemoKey]: identity },
    });
    const id = `${workflowId}@${started.firstExecutionRunId}`;
    temporal.executions.get(workflowId)?.queries.set(sessionStateQuery, idle);
    const view = await tasks.get(id);
    expect(view?.origin).toEqual({ kind: 'goal', goalRunId: 'goal-1', attemptId: 'goal-1:a2' });
    expect(await tasks.cancel(id)).toEqual({ receipt: 'rejected', reason: 'owned-by-goal' });
  });
});

describe('whether the engine holds a Run', () => {
  it('holds a Run until the server says it is gone', async () => {
    const { temporal, tasks, start } = harness();
    const reference = await start('removed');
    expect(await tasks.holds(reference.run.id)).toBe(true);
    temporal.executions.delete(reference.run.id.split('@')[0] ?? '');
    expect(await tasks.holds(reference.run.id)).toBe(false);
  });
});

describe('a Temporal task cancel that waits', () => {
  it('answers canceled once the Run reports itself canceled within the wait', async () => {
    const { tasks, start } = harness();
    const reference = await start('waited');
    expect(await tasks.cancel(reference.run.id, 60_000)).toEqual({ receipt: 'canceled' });
  });

  it('answers cancel-requested without a wait', async () => {
    const { tasks, start } = harness();
    const reference = await start('unwaited');
    expect(await tasks.cancel(reference.run.id, 0)).toEqual({ receipt: 'cancel-requested' });
  });
});
