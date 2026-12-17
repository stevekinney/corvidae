/**
 * A Temporal-backed Bureau's Runs as tasks (COR-3188), over the fake client: a failed Run's failure
 * as Weft's view carries one, a status that is never a guess under a status filter, a visibility
 * listing and its reads held to their deadlines and to a few reads at once, a goal attempt's
 * origin, a removed Run no longer held, and a cancel that waits for the Run to report canceled.
 */
import { describe, expect, it } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { ActivityFailure, ApplicationFailure, WorkflowFailedError } from '@temporalio/client';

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
  it('reads visibility under a deadline, and answers once it passes', async () => {
    const held = Promise.withResolvers<void>();
    const { temporal, tasks, start } = harness({ beforeList: () => held.promise });
    await start('listed');
    const listing = tasks.list({});
    await waitUntil(() => temporal.listings.length === 1, { message: 'the listing to start' });
    expect(temporal.listings).toEqual([{ underDeadline: true }]);
    temporal.expireDeadlines();
    expect(await listing).toEqual([]);
  });

  it('lists no Run whose status was not read, and reads it by its ID, marked so', async () => {
    const { temporal, tasks, start, execution } = harness();
    const read = await start('read');
    execution(read).queries.set(sessionStateQuery, idle);
    const unread = await start('unread');
    let asked = 0;
    execution(unread).queries.set(sessionStateQuery, () => {
      asked += 1;
      return silent();
    });
    // Each read's deadline passes once the Run has been asked, and not the listing's before.
    for (const filter of [{ status: 'working' as const }, {}]) {
      const listing = tasks.list(filter);
      const before = asked;
      // Only the unread Run's read is still open once it has been asked.
      await waitUntil(() => asked === before + 1 && temporal.pendingDeadlines() === 1, {
        message: 'the Run to be read',
      });
      temporal.expireDeadlines();
      const listed = await listing;
      expect(listed.map((view) => view.id)).toEqual([read.run.id]);
    }
    const got = tasks.get(unread.run.id);
    await waitUntil(() => asked === 3 && temporal.pendingDeadlines() === 1, {
      message: 'the Run to be read by its ID',
    });
    temporal.expireDeadlines();
    const view = await got;
    expect(view?.status).toBe('working');
    // Marked so: a working Run that was read carries no message.
    expect(view?.statusMessage).toEqual(expect.any(String));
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
