/**
 * COR-3731 — an A2A task whose approved call has settled goes on after its host stops, and reads as
 * working until it does. The stopped host had named the task's next run and saved its record, and had
 * not prepared its workflow. The host that takes over takes that run off the task, which is owed a
 * run again. The tests hold that write, so everything the host does before it has been done.
 *
 * The store is the caller's, so {@link describeContinuationRecovery} holds the same cases for SQLite
 * and for PostgreSQL.
 */
import { createSessionStore, type GenerateFunction } from '@lostgradient/operative';
import { type BatchOperation, type Storage, textValueStore } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { seamStorage, textOf as writtenText } from '../test/session-input-fixtures.ts';
import {
  CANCELED,
  chargesThenReports,
  cleanUp,
  cleanups,
  COMPLETED,
  heldTask,
  type Json,
  keptOf,
  nextHost,
  openServed,
  readTask,
  runsOf,
  type Seen,
  type Served,
  settle,
  stateOf,
  statesOf,
  stoppingStore,
  TASK_CONTINUATIONS_METADATA_KEY,
  taskIn,
  textOf,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';

/** A store one test opens, and closes when it is done. */
interface RecoveryStore {
  readonly storage: Storage;
  close(): Promise<void>;
}

/** How far ahead of a stopped host's clock its lease has run out. */
const LEASE_OVER = 60_000;

/** Who takes over, and what that host does first: the sweep of stopped hosts or the continuation. */
const HOSTS = [
  ['a host that starts, whose sweep comes first', { opened: 'after', maintenance: 'automatic' }],
  ['a host that is open, whose sweep comes first', { opened: 'before', maintenance: 'manual' }],
  [
    'a host that is open, whose continuation comes first',
    { opened: 'before', maintenance: 'automatic' },
  ],
] as const;
type Host = (typeof HOSTS)[number][1];

/** Whether a write saves the record of a run that goes on with the task `id`. */
const savesNextRecord = (id: string) => (written: string) =>
  written.includes('bureau-task:v1:') &&
  written.includes(`"a2aTask":"${id}"`) &&
  !written.includes(`"taskId":"${id}"`);

/** Whether a write says that a task is owed its run. */
const owesTheRun = (operations: readonly BatchOperation[]): boolean =>
  operations.some((operation) => {
    const text = writtenText(operation);
    return text.includes(TASK_CONTINUATIONS_METADATA_KEY) && text.includes('"state":"owed"');
  });

/** What an agent reads when nothing says that the conversation still ends in its call's result. */
const REMINDER = 'A tool call you made earlier has its result.';

/** Whether a write leaves a continuation in `state`, and in nothing the process `not` holds. */
const continues =
  (state: 'starting' | 'owed', not: string, also = '') =>
  (operations: readonly BatchOperation[]): boolean =>
    operations.some((operation) => {
      const text = writtenText(operation);
      return (
        text.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
        text.includes(`"state":"${state}"`) &&
        !text.includes(`"process":"${not}"`) &&
        text.includes(also)
      );
    });

/** Whether a write prepares the workflow of a run other than `id`. */
const preparesNext =
  (id: string) =>
  (operations: readonly BatchOperation[]): boolean =>
    operations.some(
      (operation) =>
        /^wf:[^:]+$/.test(operation.key) &&
        !operation.key.includes(id) &&
        writtenText(operation).includes('pending'),
    );

/** The task once it has ended on `host`, whose passes a test runs where a host's come with time. */
async function endedOn(host: Pick<Served, 'bureau' | 'rpc'>, id: string): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      await host.bureau.maintain();
      task = await readTask(host, id);
      return task.status.state !== WORKING;
    },
    { message: 'the task to end' },
  );
  expect(task.status.state).toBe(COMPLETED);
  return task;
}

/** The task reads the same end on every host, and nothing of it happened twice. */
async function answeredOnce(
  hosts: ReadonlyArray<Pick<Served, 'bureau' | 'rpc' | 'world'>>,
  { id, contextId, seen }: { id: string; contextId: string; seen: Seen },
): Promise<void> {
  for (const host of hosts) {
    expect(textOf(await endedOn(host, id))).toBe('It ended as success.');
    expect(host.world.charges).toEqual([]);
    expect(await runsOf(host, contextId)).toHaveLength(2);
    expect(await keptOf(host, contextId, id)).not.toHaveProperty('neverBegan');
  }
  expect(seen).toHaveLength(1);
}

/** What the store holds under `prefix`, as text. */
async function storedUnder(storage: Storage, prefix: string): Promise<string> {
  const decoder = new TextDecoder();
  const found: string[] = [];
  for await (const [key, value] of storage.scan(prefix)) {
    found.push(`${key} ${decoder.decode(value)}`);
  }
  return found.join('\n');
}

/** Registers every case under `label`, each over a store of its own from `openStore`. */
export function describeContinuationRecovery(label: string, openStore: () => RecoveryStore): void {
  afterEach(cleanUp);

  /** A task whose host made the approved call and stopped once it had saved the next run's record. */
  async function leftStarting(before: (storage: Storage) => Promise<void> = async () => undefined) {
    const opened = openStore();
    cleanups.push(() => opened.close());
    const store = stoppingStore(opened.storage);
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(first);
    await before(store.shared);
    const stopped = store.leaveAfter(savesNextRecord(id));
    await settle(first, review, 'approved');
    await stopped;
    expect(first.world.charges).toEqual([4242]);
    const { process: stoppedProcess } = await keptOf(first, contextId, id);
    return { id, contextId, shared: store.shared, stoppedProcess };
  }

  /**
   * {@link leftStarting}, then a second host that stops once it has taken the start over
   * (`'starting'`) or has taken the run off the task (`'owed'`). `rewrite` changes what it left of the continuation. `host.start` opens the one that goes on.
   */
  async function stoppedAgain(
    state: 'starting' | 'owed' = 'owed',
    rewrite: (kept: Json) => Json = (kept) => kept,
  ) {
    const { id, contextId, shared, stoppedProcess } = await leftStarting();
    const store = stoppingStore(shared);
    const stopped = store.leaveAfter(
      (written) =>
        written.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
        written.includes(`"state":"${state}"`) &&
        !written.includes(`"process":"${stoppedProcess}"`),
    );
    const second = await nextHost(store.storage, { generate: chargesThenReports() });
    await stopped;
    const taken = await keptOf(second, contextId, id);
    const seen: Seen = [];
    const shown: unknown[] = [];
    let served: Omit<Served, 'reopen'> | undefined;
    return {
      id,
      contextId,
      seen,
      taken,
      host: {
        shown,
        served: () => served!,
        async start() {
          await createSessionStore(textValueStore(shared)).update(contextId, (session) => ({
            ...session!,
            metadata: {
              ...session!.metadata,
              [TASK_CONTINUATIONS_METADATA_KEY]: { [id]: rewrite(taken) },
            },
          }));
          const reports = chargesThenReports(seen);
          const generate: GenerateFunction = async (context) => {
            const last = context.conversation.getMessages().at(-1);
            shown.push(last);
            if (last?.toolResult !== undefined) return reports(context);
            return { content: 'Gone on.', toolCalls: [] };
          };
          // The second host's lease has run out as well.
          served = await nextHost(shared, { generate }, 2 * LEASE_OVER);
        },
      },
    };
  }

  /** {@link leftStarting}, with the next host about to take the run that never began off the task. */
  async function takenOver({ opened, maintenance }: Host) {
    const seen: Seen = [];
    let seam: ReturnType<typeof seamStorage> | undefined;
    const open = (storage: Storage, ahead: number) => {
      seam = seamStorage(storage);
      return nextHost(
        seam.storage,
        {
          generate: chargesThenReports(seen),
          ...(maintenance === 'manual' ? { bureauOptions: { maintenance } } : {}),
        },
        ahead,
      );
    };
    let host: Omit<Served, 'reopen'> | undefined;
    const left = await leftStarting(async (storage) => {
      if (opened === 'before') host = await open(storage, 0);
    });
    let maintained: Promise<unknown> = Promise.resolve();
    let withdrawal: ReturnType<ReturnType<typeof seamStorage>['holdWrite']>;
    if (host === undefined) {
      const starting = seamStorage(left.shared);
      withdrawal = starting.holdWrite(owesTheRun);
      host = await open(starting.storage, LEASE_OVER);
    } else {
      withdrawal = seam!.holdWrite(owesTheRun);
      host.world.runtime.moveTo(LEASE_OVER);
      maintained = host.bureau.maintain();
    }
    // A host waits for its writes as it closes, so a held one goes on first.
    cleanups.push(() => withdrawal.release());
    await withdrawal.reached;
    return {
      ...left,
      host,
      seen,
      async goOn() {
        withdrawal.release();
        await maintained;
      },
    };
  }

  describe(`a task whose approved call has settled, on ${label}`, () => {
    for (const [name, host] of HOSTS) {
      it(`goes on in ${name}, and reads as working until then`, async () => {
        const task = await takenOver(host);
        expect(await stateOf(task.host, task.id)).toBe(WORKING);
        const streamed = await task.host.follow('SubscribeToTask', { id: task.id });
        await waitUntil(() => statesOf(streamed).length > 0, { message: 'the stream to begin' });
        await task.goOn();

        expect(textOf(await taskIn(task.host, task.id, COMPLETED))).toBe('It ended as success.');
        await waitUntil(() => statesOf(streamed).some((state) => state !== WORKING), {
          message: 'the end to be streamed',
        });
        expect(statesOf(streamed).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
        expect(task.seen).toHaveLength(1);
        expect(task.host.world.charges).toEqual([]);
        expect(await runsOf(task.host, task.contextId)).toHaveLength(2);
        // Nobody is told of a failure, now or by a host that starts later.
        expect(await storedUnder(task.shared, '')).not.toContain('owner-lost');
      });
    }

    it('goes on once when two hosts start at the same time', async () => {
      const { id, contextId, shared } = await leftStarting();
      const seen: Seen = [];
      const options = { generate: chargesThenReports(seen) };
      const hosts = await Promise.all([nextHost(shared, options), nextHost(shared, options)]);
      await answeredOnce(hosts, { id, contextId, seen });
    });

    for (const [held, state] of [
      ['takes the start over', 'starting'],
      ['takes the run that never began off the task', 'owed'],
    ] as const) {
      it(`goes on once when a second host starts as the first ${held}`, async () => {
        const { id, contextId, shared, stoppedProcess } = await leftStarting();
        const seen: Seen = [];
        const options = { generate: chargesThenReports(seen) };
        const seam = seamStorage(shared);
        const write = seam.holdWrite(continues(state, stoppedProcess));
        const one = await nextHost(seam.storage, options);
        cleanups.push(() => write.release());
        await write.reached;
        const two = await nextHost(shared, options);
        if (state === 'starting') {
          // Nobody has the start yet, so the second host takes it, and the first finds it gone.
          await endedOn(two, id);
        } else {
          await two.bureau.maintain();
          expect(await stateOf(two, id)).toBe(WORKING);
          expect(seen).toEqual([]);
        }
        write.release();
        await answeredOnce([one, two], { id, contextId, seen });
      });
    }

    it('goes on from the call’s result in a host that did not take the run off', async () => {
      const { id, contextId, shared, stoppedProcess } = await leftStarting();
      const seen: Seen = [];
      const options = { generate: chargesThenReports(seen) };
      const seam = seamStorage(shared);
      const intent = seam.holdWrite(continues('owed', stoppedProcess, '"process":'));
      const one = await nextHost(seam.storage, options);
      cleanups.push(() => intent.release());
      await intent.reached;
      const two = await nextHost(shared, options);
      await endedOn(two, id);
      intent.release();
      await answeredOnce([one, two], { id, contextId, seen });
    });

    it('goes on from the call’s result when the host that took the run off stops', async () => {
      const { host, id, contextId, seen, taken } = await stoppedAgain();
      expect(taken).toEqual({ runs: [], state: 'owed', neverBegan: expect.any(String) });
      await host.start();
      await answeredOnce([host.served()], { id, contextId, seen });
      expect(JSON.stringify(host.shown)).not.toContain(REMINDER);
    });

    it('goes on from the call’s result when the host that took the start over stops', async () => {
      const { host, id, contextId, seen, taken } = await stoppedAgain('starting');
      expect(taken).toEqual({
        runs: [expect.any(String)],
        state: 'starting',
        process: expect.any(String),
      });
      await host.start();
      await answeredOnce([host.served()], { id, contextId, seen });
      expect(JSON.stringify(host.shown)).not.toContain(REMINDER);
    });

    it('is told that the call has its result when nothing is kept of the run that never began', async () => {
      // A host that does not know the field leaves it out.
      const { host, id, contextId } = await stoppedAgain(
        'owed',
        ({ neverBegan: _left, ...kept }) => kept,
      );
      await host.start();
      expect(textOf(await endedOn(host.served(), id))).toBe('Gone on.');
      const { runs } = await keptOf(host.served(), contextId, id);
      expect(runs).toHaveLength(1);
      expect(host.shown).toHaveLength(1);
      expect(JSON.stringify(host.shown)).toContain(REMINDER);
      expect(host.served().world.charges).toEqual([]);
    });

    for (const [held, state] of [
      ['before the next host takes the start over', 'starting'],
      ['before the next host takes the run off', 'owed'],
    ] as const) {
      it(`goes on once when a host that only stalled launches the run ${held}`, async () => {
        const opened = openStore();
        cleanups.push(() => opened.close());
        const seen: Seen = [];
        const slow = seamStorage(opened.storage);
        const first = await openServed({
          storage: slow.storage,
          generate: chargesThenReports(seen),
        });
        const { id, contextId, review } = await heldTask(first);
        const prepared = slow.holdWrite(preparesNext(id));
        cleanups.push(() => prepared.release());
        await settle(first, review, 'approved');
        await prepared.reached;
        const { process, runs } = await keptOf(first, contextId, id);

        const seam = seamStorage(opened.storage);
        const write = seam.holdWrite(continues(state, process));
        const next = await nextHost(seam.storage, { generate: chargesThenReports(seen) });
        cleanups.push(() => write.release());
        await write.reached;
        prepared.release();
        // The launch is the first host's while it holds the start, and nobody's once it is taken.
        let ended: string | undefined;
        await waitUntil(
          async () => {
            const workflow = await first.bureau.durableEngine()!.get(runs[0]);
            ended = workflow?.status;
            return ended === 'completed' || ended === 'cancelled';
          },
          { message: 'the stalled run to end' },
        );
        expect(ended).toBe(state === 'starting' ? 'completed' : 'cancelled');
        expect(seen).toHaveLength(state === 'starting' ? 1 : 0);
        write.release();

        await answeredOnce([next], { id, contextId, seen });
        expect(first.world.charges).toEqual([4242]);
        const kept = await runsOf(next, contextId);
        expect(kept.includes(runs[0])).toBe(state === 'starting');
      });
    }

    it('ends as canceled when it is canceled before it goes on', async () => {
      const task = await takenOver({ opened: 'before', maintenance: 'manual' });
      const answer = await task.host.rpc('CancelTask', { id: task.id });
      expect(answer.result?.status.state).toBe(CANCELED);
      await task.goOn();
      await task.host.bureau.maintain();

      expect(await stateOf(task.host, task.id)).toBe(CANCELED);
      const { taskRegistry } = task.host.bureau.internals;
      const runs = await runsOf(task.host, task.contextId);
      for (const run of runs) {
        const record = await taskRegistry.record(run);
        expect(record?.settled?.status).toBe(run === task.id ? 'completed' : 'canceled');
      }
      expect(task.seen).toEqual([]);
      expect(await storedUnder(task.shared, '')).not.toContain('owner-lost');
    });
  });
}
