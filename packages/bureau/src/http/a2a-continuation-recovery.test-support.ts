/**
 * COR-3731 — an A2A task whose approved call has settled goes on after its host stops, and reads as
 * working until it does. The stopped host had named the task's next run and saved its record, and had
 * not prepared its workflow. The host that takes over takes that run off the task, which is owed a
 * run again. The tests hold that write, so everything the host does before it has been done.
 *
 * The store is the caller's, so {@link describeContinuationRecovery} holds the same cases for SQLite
 * and for PostgreSQL.
 */
import type { BatchOperation, Storage } from '@lostgradient/storage';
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
  nextHost,
  openServed,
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
    return { id, contextId, shared: store.shared };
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
      for (const host of hosts) {
        expect(textOf(await taskIn(host, id, COMPLETED))).toBe('It ended as success.');
        expect(host.world.charges).toEqual([]);
        expect(await runsOf(host, contextId)).toHaveLength(2);
      }
      expect(seen).toHaveLength(1);
    });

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
