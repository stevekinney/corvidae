/**
 * A host that stops at each write between the decision on an A2A task's approval and the launch of
 * the run that goes on. One host makes the decision, and what its store holds after every write is
 * kept. Another host then opens each of those stores: the approved call runs once, and the task ends
 * with the agent's answer. PostgreSQL runs wherever a server can be reached.
 */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { type BatchOperation, type Storage } from '@lostgradient/storage';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, afterEach, describe, expect, it } from 'bun:test';

import { mapBounded } from '../map-bounded.ts';
import { REVIEW_DECISION_KEY_PREFIX } from '../review-decision-record.ts';
import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import {
  chargesThenReports,
  cleanUp,
  cleanups,
  COMPLETED,
  expectNoCall,
  expire,
  gate,
  heldAfterApproval,
  heldTask,
  INTERRUPTED,
  type Json,
  nextHost,
  openServed,
  readTask,
  runsOf,
  type Seen,
  type Served,
  settle,
  textOf,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});
afterEach(cleanUp);

/** How many hosts open their stores at once. */
const HOSTS_AT_ONCE = 6;

/** A store, closed when its host is done with it or, failing that, after the test. */
interface OpenStore {
  readonly storage: Storage;
  close(): Promise<void>;
}

function closedOnce(storage: Storage, dispose: () => PromiseLike<void>): OpenStore {
  let closed: Promise<void> | undefined;
  const close = () => (closed ??= Promise.resolve(dispose()));
  cleanups.push(close);
  return { storage, close };
}

function openSqlite(): OpenStore {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  return closedOnce(fixture.storage, () => fixture.dispose());
}

let tables = 0;
function openPostgres(): OpenStore {
  tables += 1;
  const { url } = requireOpenedPostgresTestDatabase(database);
  const storage = new PostgresStorage({ url, table: `stopped_${tables}` });
  return closedOnce(storage, () => storage[Symbol.asyncDispose]());
}

/** How far the decision had come: unmade, taken, about to run the call, or saved with its outcome. */
type Stage = 'asked' | 'claimed' | 'started' | 'settled';

/** What a store held once a write had landed, and how often the approved call had run by then. */
interface Stop {
  readonly entries: readonly BatchOperation[];
  readonly charges: number;
}

const WRITES: ReadonlySet<string | symbol> = new Set([
  'put',
  'delete',
  'batch',
  'conditionalBatch',
  'deletePrefix',
  'deleteRange',
]);

/** A store whose every write, while `recording`, is followed by a copy of all it holds. */
function recorded(target: Storage, charges: () => number) {
  const stops: Stop[] = [];
  let recording = false;
  let last: Promise<unknown> = Promise.resolve();
  const keep = async (): Promise<void> => {
    const entries: BatchOperation[] = [];
    for await (const [key, value] of target.scan('')) entries.push({ type: 'put', key, value });
    stops.push({ entries, charges: charges() });
  };
  const storage = new Proxy(target, {
    get(base, property) {
      // A scoped view would write past this one.
      if (property === 'scoped') return undefined;
      const member = Reflect.get(base, property) as unknown;
      if (typeof member !== 'function') return member;
      if (!WRITES.has(property)) return member.bind(base) as unknown;
      return (...values: unknown[]) => {
        const written = last.then(async () => {
          const answer = (await Reflect.apply(member, base, values)) as unknown;
          if (recording) await keep();
          return answer;
        });
        last = written.catch(() => undefined);
        return written;
      };
    },
  });
  return {
    storage,
    /** What the store holds when `work` begins, and after each write until `reached` settles. */
    async during(work: () => Promise<unknown>, reached: Promise<void>): Promise<readonly Stop[]> {
      await last;
      await keep();
      recording = true;
      await work();
      await reached;
      recording = false;
      await last;
      return stops;
    },
  };
}

async function restore(storage: Storage, { entries }: Stop): Promise<Storage> {
  for (let from = 0; from < entries.length; from += 100) {
    await storage.batch(entries.slice(from, from + 100));
  }
  return storage;
}

/** How far the decision on `review` had come when the host stopped. */
function stageOf({ entries }: Stop, review: string): Stage {
  const decoder = new TextDecoder();
  const left = entries
    .map((entry) => (entry.type === 'put' ? `${entry.key} ${decoder.decode(entry.value)}` : ''))
    .join('\n');
  if (left.includes(`"resolvedReviewIds":["${review}"]`)) return 'settled';
  if (left.includes('"approvalResolutionStartedIds":[{')) return 'started';
  return left.includes(REVIEW_DECISION_KEY_PREFIX) ? 'claimed' : 'asked';
}

/** Waits until the store holds the approval of `id` and the end of the run that asked for it. */
async function untilSaved({ bureau }: Served, id: string, contextId: string): Promise<void> {
  const { sessionStore, taskRegistry } = bureau.internals;
  await waitUntil(
    async () => {
      const session = await sessionStore!.load(contextId);
      const waiting = JSON.stringify(session!.metadata['pendingApprovalOverrides'] ?? {});
      const record = await taskRegistry.record(id);
      const run = await bureau.durableEngine()!.get(id);
      return (
        waiting.includes(id) &&
        session!.metadata['lastRunStatus'] === 'completed' &&
        record?.settled !== undefined &&
        run?.status === 'completed'
      );
    },
    { message: 'the approval and the end of its run to be saved' },
  );
}

/** The task once it has ended, however it did. */
async function endOf(served: Pick<Served, 'rpc'>, id: string): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      task = await readTask(served, id);
      return task.status.state !== WORKING;
    },
    { message: 'the task to end' },
  );
  return task;
}

/** Decides a held task's approval, and answers what the store holds after each write until the launch. */
async function stopsOf(storage: Storage) {
  let charges = 0;
  const store = recorded(storage, () => charges);
  // The next run's first turn never answers, so nothing after the launch is written.
  const turn = gate();
  const launched = gate();
  const generate = heldAfterApproval(turn.opened);
  let decided = false;
  const served = await openServed({
    storage: store.storage,
    generate: async (context) => {
      if (decided) launched.open();
      return generate(context);
    },
    beforeCharge: async () => {
      charges += 1;
    },
  });
  const held = await heldTask(served);
  await untilSaved(served, held.id, held.contextId);
  decided = true;
  const stops = await store.during(() => settle(served, held.review, 'approved'), launched.opened);
  return { ...held, stops: stops.map((stop) => ({ ...stop, stage: stageOf(stop, held.review) })) };
}

for (const [name, open] of [
  ['SQLite', openSqlite],
  ['PostgreSQL', openPostgres],
] as const) {
  describe.skipIf(name === 'PostgreSQL' && database === null)(`over ${name}`, () => {
    it('runs the approved call once and ends with the agent’s answer, wherever the host stops', async () => {
      const { id, contextId, review, stops } = await stopsOf(open().storage);
      expect(new Set(stops.map(({ stage }) => stage))).toEqual(
        new Set(['asked', 'claimed', 'started', 'settled']),
      );

      const ends = await mapBounded(stops, HOSTS_AT_ONCE, async (stop) => {
        const seen: Seen = [];
        const generate = chargesThenReports(seen);
        const { storage, close } = open();
        const next = await nextHost(await restore(storage, stop), { generate });
        if (stop.stage === 'asked') await settle(next, review, 'approved');
        if (stop.stage === 'claimed' || stop.stage === 'started') await expire(next);
        const task = await endOf(next, id);
        expectNoCall(task);
        const runs = await runsOf(next, contextId);
        const end = {
          stage: stop.stage,
          state: task.status.state,
          answer: textOf(task),
          turns: seen.length,
          interrupted: JSON.stringify(seen).includes(INTERRUPTED),
          // A decision that was about to run its call may have run it, and nothing runs it again.
          ran: next.world.charges.length + (stop.stage === 'started' ? 0 : stop.charges),
          runs: runs.length,
        };
        await next.world.dispose();
        await close();
        return end;
      });

      expect(ends).toEqual(
        stops.map(({ stage }) => {
          const decided = stage === 'asked' || stage === 'settled';
          return {
            stage,
            state: COMPLETED,
            answer: `It ended as ${decided ? 'success' : 'error'}.`,
            turns: 1,
            interrupted: stage === 'started',
            ran: decided ? 1 : 0,
            runs: 2,
          };
        }),
      );
    });
  });
}
