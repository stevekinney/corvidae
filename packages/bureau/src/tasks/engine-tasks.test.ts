/**
 * `bureau.tasks` over an execution engine's runs, on a Bureau built with the Temporal driver over
 * the fake client (COR-3188): a cancel the engine recorded writes Weft's `run.aborted` entry once,
 * as a Weft cancel writes it; a page skips a Run deleted since its listing started; a goal's
 * attempt previews the cancel it gets; and an entry about a deleted Run stays its owner's.
 */
import { describe, expect, it } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { dryRunResultOf } from '../http/management/dry-run.test-support';
import { openBureau, OWNER, rpc } from '../http/management/management-fixtures.test-support';
import {
  goalAttemptWorkflowName,
  type SessionIdentity,
  type SessionState,
  sessionMemoKey,
  sessionStateQuery,
} from '../temporal/contract';
import { createTemporalBureauExecution } from '../temporal/driver';
import { createFakeTemporal } from '../temporal/fake-temporal.test-support';

const idle = (): SessionState => ({ review: undefined, result: undefined, verdict: undefined });

async function withEngine(
  body: (
    opened: Awaited<ReturnType<typeof openBureau>>,
    temporal: ReturnType<typeof createFakeTemporal>,
    start: (commandId: string) => Promise<string>,
  ) => Promise<void>,
): Promise<void> {
  const temporal = createFakeTemporal();
  const opened = await openBureau({
    bureauOptions: {
      execution: createTemporalBureauExecution({
        client: temporal.client,
        taskQueue: 'queue',
        resolveAgent: (name) =>
          name === 'default' ? { revision: 'default-r1', maximumSteps: 1 } : undefined,
      }),
    },
  });
  const start = async (commandId: string) => {
    const started = await opened.bureau.execution.start({
      principal: OWNER.alice,
      agentName: 'default',
      commandId,
      input: commandId,
    });
    if (started.status !== 'admitted') throw new Error(`The engine answered ${started.status}.`);
    const id = started.reference.run.id;
    temporal.executions.get(id.split('@')[0] ?? '')?.queries.set(sessionStateQuery, idle);
    return id;
  };
  try {
    await body(opened, temporal, start);
  } finally {
    await opened.dispose();
  }
}

describe("an execution engine's run cancelled through bureau.tasks", () => {
  it("writes Weft's run.aborted entry, once, with no principal", async () => {
    await withEngine(async (opened, _temporal, start) => {
      const trail = opened.bureau.internals.auditTrail;
      if (trail === undefined) throw new Error('The Bureau keeps no audit trail.');
      // Weft's own entry for its API cancel, which the engine's must match.
      const weft = await opened.bureau.tasks.start('default', 'Wait.', { principal: OWNER.alice });
      await waitUntil(
        async () => {
          const view = await opened.bureau.tasks.get(weft.id);
          return view?.status === 'working';
        },
        { message: 'the Weft task to run' },
      );
      await opened.bureau.tasks.cancel(weft.id);
      let weftEntry: Awaited<ReturnType<typeof trail.query>>[number] | undefined;
      await waitUntil(
        async () => {
          [weftEntry] = await trail.query({ runId: weft.id, type: 'run.aborted' });
          return weftEntry !== undefined;
        },
        { message: "Weft's run.aborted entry" },
      );
      const id = await start('cancelled');
      expect(await opened.bureau.tasks.cancel(id)).toEqual({ receipt: 'cancel-requested' });
      expect(await opened.bureau.tasks.cancel(id)).toEqual({ receipt: 'canceled' });
      const entries = await trail.query({ runId: id, type: 'run.aborted' });
      expect(entries).toHaveLength(1);
      const [entry] = entries;
      // An out-of-band entry carries no store action's sequence; every other field is Weft's.
      const { actionSequence: _sequence, ...weftFields } = weftEntry ?? {};
      expect(Object.keys(entry ?? {}).toSorted()).toEqual(Object.keys(weftFields).toSorted());
      expect(entry?.principal).toBeUndefined();
      // The engine reports neither the step a Run stopped at nor its usage.
      const {
        step: _step,
        usage: _usage,
        ...weftDetail
      } = (weftEntry?.detail ?? {}) as Record<string, unknown>;
      expect(entry?.detail).toEqual(weftDetail);
    });
  });

  it('waits up to waitMilliseconds for the Run to report itself canceled', async () => {
    await withEngine(async (opened, _temporal, start) => {
      const id = await start('waited');
      expect(await opened.bureau.tasks.cancel(id, { waitMilliseconds: 60_000 })).toEqual({
        receipt: 'canceled',
      });
      const entries = await opened.bureau.internals.auditTrail?.query({
        runId: id,
        type: 'run.aborted',
      });
      expect(entries).toHaveLength(1);
    });
  });

  it("writes it for a cancel through the start's handle", async () => {
    await withEngine(async (opened, temporal, start) => {
      const trail = opened.bureau.internals.auditTrail;
      if (trail === undefined) throw new Error('The Bureau keeps no audit trail.');
      const first = await start('first');
      const firstView = await opened.bureau.tasks.get(first);
      const contextId = firstView?.contextId;
      if (contextId === undefined || contextId === null) throw new Error('No context.');
      const startOn = (commandId: string) =>
        opened.bureau.tasks.start('default', 'Again.', {
          principal: OWNER.alice,
          contextId,
          commandId,
        });
      const handle = await startOn('aborted');
      // A start on the context reads its live Runs, so this one answers as an idle Run does.
      temporal.executions.get(handle.id.split('@')[0] ?? '')?.queries.set(sessionStateQuery, idle);
      handle.abort();
      await waitUntil(() => temporal.canceled.includes(handle.id.split('@')[0] ?? ''), {
        message: 'the Run to be cancelled',
      });
      // A start's own audit entry, written with or without the cancel's, settles the abort first.
      const after = await startOn('after');
      await waitUntil(
        async () => {
          const audited = await trail.query({ runId: after.id });
          return audited.length === 1;
        },
        { message: 'the later start to be audited' },
      );
      expect(await trail.query({ runId: handle.id, type: 'run.aborted' })).toHaveLength(1);
    });
  });
});

describe('a page of a listing of engine runs', () => {
  it('skips a Run deleted since the listing started', async () => {
    await withEngine(async (opened, temporal, start) => {
      const ids = [await start('kept'), await start('deleted')];
      const first = await opened.bureau.tasks.list({
        principal: OWNER.alice,
        owner: OWNER.alice,
        limit: 1,
      });
      expect(first.totalSize).toBe(2);
      expect(first.nextPageToken).not.toBeNull();
      const [shown] = first.tasks.map((task) => task.id);
      const removed = ids.find((id) => id !== shown) ?? '';
      temporal.executions.delete(removed.split('@')[0] ?? '');
      const second = await opened.bureau.tasks.list({
        principal: OWNER.alice,
        owner: OWNER.alice,
        limit: 1,
        pageToken: first.nextPageToken ?? '',
      });
      expect(second.tasks).toEqual([]);
      expect(second.totalSize).toBe(2);
    });
  });
});

describe("a goal attempt's cancel", () => {
  it('previews the rejection the cancel gives, and runs nothing', async () => {
    await withEngine(async (opened, temporal) => {
      const workflowId = `bureau-${'b'.repeat(64)}`;
      const identity: SessionIdentity = {
        version: 1,
        scope: 'management-bureau',
        principal: OWNER.alice,
        sessionId: workflowId,
        commandId: 'goal/goal-1/0',
        digest: '0'.repeat(64),
        agentName: 'default',
        goalId: 'goal-1',
      };
      const started = await temporal.workflow.start(goalAttemptWorkflowName, {
        workflowId,
        memo: { [sessionMemoKey]: identity },
      });
      temporal.executions.get(workflowId)?.queries.set(sessionStateQuery, idle);
      const taskId = `${workflowId}@${started.firstExecutionRunId}`;
      const attempt = await opened.bureau.tasks.get(taskId);
      expect(attempt?.status).toBe('working');
      const preview = await rpc(
        opened.handler,
        'bureau.tasks.cancel',
        { taskId, dryRun: true },
        'alice-key',
      );
      expect(dryRunResultOf(preview).effects).toEqual([{ kind: 'runs-in-progress', count: 0 }]);
      const cancel = await rpc(opened.handler, 'bureau.tasks.cancel', { taskId }, 'alice-key');
      expect(cancel.result).toMatchObject({ receipt: 'rejected', reason: 'owned-by-goal' });
      expect(temporal.canceled).toEqual([]);
    });
  });
});

describe("an audit entry about an engine's run", () => {
  it('stays readable by the owner it names once the Run is deleted', async () => {
    await withEngine(async (opened, temporal, start) => {
      const id = await start('decided');
      await opened.bureau.internals.auditTrail?.record({
        runId: id,
        type: 'review.tool-approval.approved',
        principal: OWNER.alice,
        detail: { owner: OWNER.alice },
      });
      temporal.executions.delete(id.split('@')[0] ?? '');
      const forAlice = await opened.bureau.audit.query({ runId: id }, { owner: OWNER.alice });
      expect(forAlice.records.map((record) => record.type)).toEqual([
        'review.tool-approval.approved',
      ]);
      const forBob = await opened.bureau.audit.query({ runId: id }, { owner: OWNER.bob });
      expect(forBob.records).toEqual([]);
    });
  });
});
