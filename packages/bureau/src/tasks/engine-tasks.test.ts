/**
 * `bureau.tasks` over an execution engine's runs, on a Bureau built with the Temporal driver over
 * the fake client (COR-3188): a cancel the engine recorded writes Weft's `run.aborted` entry once,
 * as a Weft cancel writes it; a page skips a Run deleted since its listing started, asking about
 * its Runs at once and never on a window it just read; a goal's attempt previews the cancel it
 * gets; a review entry about a deleted Run stays its owner's; a Run that does not answer is listed
 * as working; and a listing whose visibility fails fails, storing nothing.
 */
import { describe, expect, it } from 'bun:test';

import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';

import { BureauError } from '../bureau-errors';
import { dryRunResultOf } from '../http/management/dry-run.test-support';
import { openBureau, OWNER, rpc } from '../http/management/management-fixtures.test-support';
import { TASK_LISTING_KEY_PREFIX } from '../task-list-snapshots';
import {
  goalAttemptWorkflowName,
  type ReviewCommand,
  type SessionIdentity,
  type SessionState,
  sessionMemoKey,
  sessionReviewReceiptQuery,
  sessionReviewsQuery,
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
  options: {
    readonly temporal?: Parameters<typeof createFakeTemporal>[0];
    readonly storage?: Storage;
  } = {},
): Promise<void> {
  const temporal = createFakeTemporal(options.temporal);
  const opened = await openBureau({
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    bureauOptions: {
      execution: createTemporalBureauExecution({
        client: temporal.client,
        taskQueue: 'queue',
        resolveAgent: (name) =>
          name === 'default'
            ? { revision: 'default-r1', maximumSteps: 1 }
            : name === 'reviewed'
              ? { revision: 'reviewed-r1', maximumSteps: 1, reviewBeforeStart: true }
              : undefined,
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
  it('stays readable by its owner once the Run is deleted, when it is a review entry', async () => {
    const decided: ReviewCommand[] = [];
    let described = 0;
    await withEngine(
      async (opened, temporal) => {
        const started = await opened.bureau.execution.start({
          principal: OWNER.alice,
          agentName: 'reviewed',
          commandId: 'decided',
          input: 'decided',
        });
        if (started.status !== 'admitted')
          throw new Error(`The engine answered ${started.status}.`);
        const id = started.reference.run.id;
        const reviewId = `${id}/review`;
        const execution = temporal.executions.get(id.split('@')[0] ?? '');
        // The Run holds the review before its first step until it is decided.
        execution?.queries.set(sessionReviewsQuery, () => ({
          agentName: 'reviewed',
          reviews: [
            {
              kind: 'human-wait',
              wait: { reviewId, revision: 1 },
              requestedAt: 0,
              status: decided.length === 0 ? 'pending' : 'approved',
              ...(decided.length === 0 ? {} : { decidedBy: OWNER.alice, decidedAt: 1 }),
            },
          ],
        }));
        execution?.queries.set(sessionReviewReceiptQuery, () => undefined);
        execution?.queries.set(sessionStateQuery, idle);
        // The product writes each entry: the decision through `bureau.reviews`, and the cancel
        // through `bureau.tasks`.
        await opened.bureau.reviews.resolve({
          id: reviewId,
          decision: 'approve',
          principal: OWNER.alice,
        });
        expect(decided).toHaveLength(1);
        expect(await opened.bureau.tasks.cancel(id)).toEqual({ receipt: 'cancel-requested' });
        const trail = opened.bureau.internals.auditTrail;
        const written = await trail?.query({ runId: id });
        expect(written?.map((entry) => entry.type).toSorted()).toEqual([
          'review.human-wait.approved',
          'run.aborted',
        ]);
        temporal.executions.delete(id.split('@')[0] ?? '');
        // Only a review entry names its owner, as Weft's does; `run.aborted` names none. The
        // engine is asked about the Run once for both entries.
        described = 0;
        const forAlice = await opened.bureau.audit.query({ runId: id }, { owner: OWNER.alice });
        expect(forAlice.records.map((record) => record.type)).toEqual([
          'review.human-wait.approved',
        ]);
        expect(described).toBe(1);
        const forBob = await opened.bureau.audit.query({ runId: id }, { owner: OWNER.bob });
        expect(forBob.records).toEqual([]);
      },
      {
        temporal: {
          onUpdate: (_execution, _name, args) => {
            decided.push(args[0] as ReviewCommand);
            return { status: 'admitted', decision: 'approve' };
          },
          beforeDescribe: () => {
            described += 1;
          },
        },
      },
    );
  });
});

describe('an unread running Run in a listing', () => {
  it('lists as working: a working filter keeps it, an input-required one leaves it out', async () => {
    await withEngine(async (opened, temporal, start) => {
      const answered = await start('answered');
      const unread = await start('unread');
      let asked = 0;
      temporal.executions.get(unread.split('@')[0] ?? '')?.queries.set(sessionStateQuery, () => {
        asked += 1;
        return new Promise<never>(() => undefined);
      });
      const listed = async (status?: 'working' | 'input-required') => {
        const before = asked;
        const listing = opened.bureau.tasks.list({
          principal: OWNER.alice,
          owner: OWNER.alice,
          limit: 100,
          ...(status === undefined ? {} : { status }),
        });
        await waitUntil(() => asked === before + 1 && temporal.pendingDeadlines() === 1, {
          message: 'the unread Run to be asked',
        });
        temporal.expireDeadlines();
        const page = await listing;
        return { ids: page.tasks.map((task) => task.id).toSorted(), totalSize: page.totalSize };
      };
      const both = [answered, unread].toSorted();
      expect(await listed()).toEqual({ ids: both, totalSize: 2 });
      expect(await listed('working')).toEqual({ ids: both, totalSize: 2 });
      expect(await listed('input-required')).toEqual({ ids: [], totalSize: 0 });
    });
  });
});

describe('a listing whose visibility fails', () => {
  it('fails as unavailable and stores no snapshot', async () => {
    const storage = new MemoryStorage();
    let down = true;
    const listingKeys = async () => {
      const keys: string[] = [];
      for await (const [key] of storage.scan('')) {
        if (key.includes(TASK_LISTING_KEY_PREFIX)) keys.push(key);
      }
      return keys;
    };
    await withEngine(
      async (opened, _temporal, start) => {
        await start('first');
        await start('second');
        const list = () =>
          opened.bureau.tasks.list({ principal: OWNER.alice, owner: OWNER.alice, limit: 1 });
        const error = await rejectionOf(list());
        expect(error).toBeInstanceOf(BureauError);
        expect((error as BureauError).code).toBe('STORAGE_UNAVAILABLE');
        expect(await listingKeys()).toEqual([]);
        // Once visibility answers, the same listing pages, and its snapshot is stored.
        down = false;
        const page = await list();
        expect(page.totalSize).toBe(2);
        expect(page.nextPageToken).not.toBeNull();
        const stored = await listingKeys();
        expect(stored.length).toBeGreaterThan(0);
      },
      {
        storage,
        temporal: {
          beforeList: () => {
            if (down) throw new Error('Visibility is down.');
          },
        },
      },
    );
  });
});

describe("a page's checks that the engine still holds its runs", () => {
  it('make none on a fresh window, and run at once on a stored one, under one deadline', async () => {
    let slow = false;
    let described = 0;
    /** The held descriptions whose deadline has not passed yet. */
    let held = 0;
    await withEngine(
      async (opened, temporal, start) => {
        for (const commandId of ['one', 'two', 'three', 'four']) await start(commandId);
        /** Answers `promise`, passing the deadline each time a description is held. */
        const settled = async <T>(promise: Promise<T>) => {
          let done = false;
          let rounds = 0;
          const watched = promise.finally(() => {
            done = true;
          });
          for (;;) {
            await waitUntil(() => done || held > 0, {
              message: 'the page to answer or to wait on a description',
            });
            if (done) break;
            held = 0;
            temporal.expireDeadlines();
            rounds += 1;
          }
          return { value: await watched, rounds };
        };
        const query = { principal: OWNER.alice, owner: OWNER.alice, limit: 2 } as const;
        // Every description is held now, as when the server is slow to describe a Run.
        slow = true;
        const first = await settled(opened.bureau.tasks.list(query));
        expect(first.value.tasks).toHaveLength(2);
        expect(described).toBe(0);
        const second = await settled(
          opened.bureau.tasks.list({ ...query, pageToken: first.value.nextPageToken ?? '' }),
        );
        expect(second.value.tasks).toHaveLength(2);
        expect(described).toBe(2);
        // One deadline passes for the page, not one for each of its Runs.
        expect(second.rounds).toBe(1);
      },
      {
        temporal: {
          beforeDescribe: () => {
            if (!slow) return undefined;
            described += 1;
            held += 1;
            return new Promise<never>(() => undefined);
          },
        },
      },
    );
  });
});
