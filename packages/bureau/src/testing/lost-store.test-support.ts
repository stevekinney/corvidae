/**
 * A store whose connection drops at the write a test names, and the cases of an A2A task's next run
 * over it.
 *
 * `refused` loses the connection before the write commits, `landed` after it did and before its
 * answer came back. SQLite has no connection, so there the error is made up. PostgreSQL is reached
 * through a socket that is closed for real, with the adapter's own pool and `pg` on this side of it.
 */
import { connect, createServer, type Socket } from 'node:net';

import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { type BatchOperation, type Storage, storageValuesEqual } from '@lostgradient/storage';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { TASK_RECORD_KEY_PREFIX } from '../task-registry.ts';
import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import {
  CANCELED,
  chargesThenReports,
  cleanups,
  COMPLETED,
  FAILED,
  heldTask,
  openServed,
  readTask,
  runsOf,
  type Seen,
  type Served,
  settle,
  statesOf,
  TASK_CONTINUATIONS_METADATA_KEY,
  textOf,
  WORKING,
} from './expired-reviews.test-support.ts';

export type Loss = 'refused' | 'landed';
export const LOSSES: readonly Loss[] = ['refused', 'landed'];

/** Whether a write, as `key value` lines, is the one to lose. Asked of each write in turn. */
type Picks = (written: string) => boolean;

export interface LosingStore {
  readonly storage: Storage;
  /**
   * Loses the next write `picks` names, once. Asked again before then, it loses another after that
   * one. The writer hears of the loss once `heard` has resolved.
   */
  lose(how: Loss, picks: Picks, heard?: () => Promise<void>): void;
  /**
   * From the next write `picks` names on, that one included, nothing is answered. The write itself
   * lands all the same when `how` says so.
   */
  leave(picks: Picks, how?: Loss): void;
  /** The same store over a connection that is never lost, for another host or the test itself. */
  readonly shared: Storage;
  /** Answers again, once no connection is left that was lost and not yet noticed. */
  comeBack(): Promise<void>;
  /** What each write that was lost turned out to be, read back from the store. */
  readonly lost: readonly Loss[];
  /** Whether the store has gone since {@link leave}. */
  readonly away: () => boolean;
}

/** What loses a write for one kind of store. */
interface Connection {
  /** Runs `write`, which changes `key` first, and loses it. */
  lose<T>(how: Loss, key: string, write: () => Promise<T>): Promise<T>;
  /** The server cannot be reached from here on. */
  leave(): void;
  comeBack(): Promise<void>;
}

const decoder = new TextDecoder();
const writtenBy = (operations: readonly BatchOperation[]): string =>
  operations
    .map((operation) =>
      operation.type === 'put'
        ? `${operation.key} ${decoder.decode(operation.value)}`
        : `-${operation.key}`,
    )
    .join('\n');

function losing(target: Storage, shared: Storage, connection: Connection): LosingStore {
  const lost: Loss[] = [];
  const losses: Array<{
    readonly how: Loss;
    /** Whether the store is gone from here on. */
    readonly forGood: boolean;
    readonly picks: Picks;
    readonly heard?: (() => Promise<void>) | undefined;
  }> = [];
  let away = false;
  async function watched<T>(
    operations: readonly BatchOperation[],
    write: () => Promise<T>,
  ): Promise<T> {
    const first = operations[0]?.key;
    const loss = losses[0];
    if (loss === undefined || first === undefined || !loss.picks(writtenBy(operations))) {
      return write();
    }
    losses.shift();
    if (loss.forGood) {
      const leave = (): void => {
        away = true;
        connection.leave();
        lost.push(loss.how);
      };
      if (loss.how === 'landed') return connection.lose('landed', first, write).finally(leave);
      leave();
      return write();
    }
    try {
      return await connection.lose(loss.how, first, write);
    } catch (error) {
      const put = operations.find((operation) => operation.type === 'put');
      const kept = put === undefined ? null : await target.get(put.key);
      lost.push(storageValuesEqual(kept, put?.value ?? null) ? 'landed' : 'refused');
      await loss.heard?.();
      throw error;
    }
  }
  const storage = new Proxy(target, {
    get(base, property) {
      // A scoped view would write past this one.
      if (property === 'scoped') return undefined;
      if (property === 'put') {
        return (key: string, value: Uint8Array) =>
          watched([{ type: 'put', key, value }], () => base.put(key, value));
      }
      if (property === 'delete') {
        return (key: string) => watched([{ type: 'delete', key }], () => base.delete(key));
      }
      if (property === 'batch') {
        return (operations: BatchOperation[]) => watched(operations, () => base.batch(operations));
      }
      if (property === 'conditionalBatch') {
        return (...values: Parameters<NonNullable<Storage['conditionalBatch']>>) =>
          watched(values[1], () => base.conditionalBatch!(...values));
      }
      const member = Reflect.get(base, property) as unknown;
      return typeof member === 'function' ? (member.bind(base) as unknown) : member;
    },
  });
  return {
    storage,
    shared,
    lost,
    away: () => away,
    lose(how, picks, heard) {
      losses.push({ how, forGood: false, picks, heard });
    },
    leave(picks, how = 'refused') {
      losses.push({ how, forGood: true, picks });
    },
    async comeBack() {
      await connection.comeBack();
      away = false;
    },
  };
}

const unreachable = () =>
  Object.assign(new Error('The store could not be reached'), { code: 'STORAGE_UNAVAILABLE' });

/** SQLite, with the error an adapter reports for a lost connection. */
export function openLosingSqlite(): LosingStore {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  cleanups.push(() => fixture.dispose());
  let reachable = true;
  const target = new Proxy(fixture.storage, {
    get(base, property) {
      const member = Reflect.get(base, property) as unknown;
      if (typeof member !== 'function') return member;
      const bound = member.bind(base) as (...values: unknown[]) => unknown;
      if (property === 'capabilities' || typeof property === 'symbol') return bound;
      return (...values: unknown[]) => {
        if (reachable) return bound(...values);
        if (property !== 'scan' && property !== 'keys' && property !== 'scanWithMetadata') {
          return Promise.reject(unreachable());
        }
        return {
          [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(unreachable()) }),
        };
      };
    },
  });
  return losing(target, fixture.storage, {
    async lose(how, _key, write) {
      if (how === 'landed') await write();
      throw unreachable();
    },
    leave() {
      reachable = false;
    },
    async comeBack() {
      reachable = true;
    },
  });
}

/** What one connection to the server is in the middle of. */
interface Wire {
  /** What the client has sent since the server last answered: one statement and its values. */
  sent: string;
  inTransaction: boolean;
  /** Holds the write whose answer is to be lost. */
  holds: boolean;
}

/** A socket between the adapter and the server at `url`, which closes at the write it is told of. */
async function cuttingProxy(url: string) {
  const server = new URL(url);
  const clients = new Set<Socket>();
  const upstreams = new Set<Socket>();
  let reachable = true;
  // More than one at a time: two writes that overlap may both be lost.
  const cuts: Array<{ readonly how: Loss; readonly key: string }> = [];

  const listener = createServer((client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    if (!reachable) {
      client.on('error', () => undefined);
      client.resume();
      client.end();
      return;
    }
    const upstream = connect(Number(server.port || 5432), server.hostname);
    const wire: Wire = { sent: '', inTransaction: false, holds: false };
    const close = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.on('data', (chunk) => {
      if (!reachable) return;
      wire.sent += chunk.toString('latin1');
      if (wire.sent.includes('BEGIN') && !wire.sent.includes('READ ONLY')) {
        wire.inTransaction = true;
      }
      const writes = wire.inTransaction || /INSERT INTO|DELETE FROM/.test(wire.sent);
      const cut = writes ? cuts.findIndex(({ key }) => wire.sent.includes(key)) : -1;
      if (cut !== -1) {
        const [taken] = cuts.splice(cut, 1);
        if (taken?.how === 'refused') {
          close();
          return;
        }
        wire.holds = true;
      }
      upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      // The whole statement, up to the byte that ends it: `BEGIN` says `READ COMMITTED`.
      const ends = wire.sent.includes('COMMIT\0') || wire.sent.includes('ROLLBACK\0');
      if (wire.holds && (ends || !wire.inTransaction)) {
        close();
        return;
      }
      if (ends) wire.inTransaction = false;
      wire.sent = '';
      client.write(chunk);
    });
    // An error closes its own socket. The client's side is ended and not destroyed, so that it
    // closes only when the adapter has closed its own.
    client.on('error', () => undefined);
    client.on('close', () => upstream.destroy());
    upstream.on('error', () => undefined);
    upstream.on('close', () => client.end());
    upstreams.add(upstream);
    upstream.on('close', () => upstreams.delete(upstream));
  });
  await new Promise<void>((resolve) => {
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('The proxy has no port.');
  const through = new URL(url);
  through.hostname = '127.0.0.1';
  through.port = String(address.port);
  return {
    url: through.href,
    cutAt(how: Loss, key: string) {
      cuts.push({ how, key });
    },
    leave() {
      reachable = false;
      for (const upstream of upstreams) upstream.destroy();
    },
    // A pool may hand out a connection it has not yet seen close, so each must have closed first.
    async comeBack() {
      await waitUntil(() => clients.size === 0, { message: 'the lost connections to close' });
      reachable = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        listener.close(() => resolve());
        for (const client of clients) client.destroy();
      }),
  };
}

/** PostgreSQL behind a socket that closes. */
export async function openLosingPostgres(url: string, table: string): Promise<LosingStore> {
  const proxy = await cuttingProxy(url);
  const storage = new PostgresStorage({ url: proxy.url, table });
  const shared = new PostgresStorage({ url, table });
  cleanups.push(async () => {
    await storage[Symbol.asyncDispose]();
    await shared[Symbol.asyncDispose]();
    await proxy.close();
  });
  return losing(storage, shared, {
    lose(how, key, write) {
      proxy.cutAt(how, key);
      return write();
    },
    leave: proxy.leave,
    comeBack: proxy.comeBack,
  });
}

/** The writes of the start of a run that a start cannot do without, in their order. */
export const START_WRITES = ['claim', 'session', 'steering', 'admission', 'workflow'] as const;
export type StartWrite = (typeof START_WRITES)[number];

/**
 * Picks `write` of the next run's start. `session` is the save that names the run, and whatever
 * comes after it is judged by key; `not` is the run that is over.
 */
export function startWrite(
  write: StartWrite,
  names: (written: string) => boolean,
  not = '',
): Picks {
  let named = false;
  const isKeyOf = (written: string, prefix: string): boolean =>
    written.startsWith(prefix) && (not === '' || !written.startsWith(`${prefix}${not}`));
  return (written) => {
    const naming = written.startsWith('agent-session-v2:body:') && names(written);
    const later = named;
    named ||= naming;
    switch (write) {
      case 'claim':
        return written.startsWith('command-ledger:v1:entry:');
      case 'session':
        return naming;
      case 'steering':
        return later && written.startsWith('steering-log:v1:');
      case 'admission':
        return later && isKeyOf(written, TASK_RECORD_KEY_PREFIX);
      case 'workflow':
        return later && isKeyOf(written, 'wf:');
    }
  };
}

/** The write that records which run a command started, once that run is durable. */
export const recordsTheReceipt = (written: string): boolean =>
  written.startsWith('command-ledger:v1:entry:') && written.includes('"state":"completed"');

/** The write that launches a prepared workflow. */
export const launchesTheRun = (written: string): boolean =>
  /^wf-idx-status:running:/m.test(written);

/** The retry of a start giving back the claim of the one before, which named no run. */
const givesUpTheClaim = (written: string): boolean =>
  written.startsWith('-command-ledger:v1:entry:');

const namesTheNextRun = (written: string): boolean => written.includes('"state":"starting"');

async function entriesUnder(storage: Storage, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const [key] of storage.scan(prefix)) keys.push(key);
  return keys;
}

/** The task once it has ended, with the pass that looks at owed tasks run until then. */
async function ended(served: Served, id: string) {
  let task: Awaited<ReturnType<typeof readTask>>;
  await waitUntil(
    async () => {
      await served.bureau.maintain();
      task = await readTask(served, id);
      return task.status.state !== WORKING;
    },
    { message: 'the task to end' },
  );
  return task;
}

/** What becomes of an A2A task when the connection drops while the run that goes on starts. */
export function describeLostStoreAtTaskStart(
  name: string,
  open: () => LosingStore | Promise<LosingStore>,
): void {
  async function approved(prepare: (store: LosingStore, id: string) => void) {
    const store = await open();
    const seen: Seen = [];
    const served = await openServed({
      storage: store.storage,
      generate: chargesThenReports(seen),
      bureauOptions: { onDiagnostic: () => undefined },
    });
    const held = await heldTask(served);
    const read = await served.follow('SubscribeToTask', { id: held.id });
    const claimsBefore = await entriesUnder(store.storage, 'command-ledger:v1:entry:');
    prepare(store, held.id);
    await settle(served, held.review, 'approved');
    await waitUntil(() => store.lost.length > 0, { message: 'the connection to drop' });
    return { store, seen, served, claimsBefore, read, ...held };
  }

  /** Waits for the run that continues `task` to have ended, whatever its start has been told. */
  async function nextRunEnded(task: Awaited<ReturnType<typeof approved>>): Promise<void> {
    const { bureau } = task.served;
    await waitUntil(
      async () => {
        const runs = await runsOf(task.served, task.contextId);
        const last = await bureau.internals.taskRegistry.record(runs.at(-1)!);
        return runs.length === 2 && last?.settled !== undefined;
      },
      { message: 'the next run to end' },
    );
  }

  async function expectOneAnswer(
    task: Awaited<ReturnType<typeof approved>>,
    stream = task.read,
  ): Promise<void> {
    const { served, store, contextId } = task;
    const read = await ended(served, task.id);
    expect(read.status.state).toBe(COMPLETED);
    expect(textOf(read)).toBe('It ended as success.');
    expect(task.seen).toHaveLength(1);
    expect(served.world.charges).toHaveLength(1);
    // The run that asked and the one that went on: whatever else was named is off the task.
    expect(await runsOf(served, contextId)).toHaveLength(2);
    const claims = await entriesUnder(store.storage, 'command-ledger:v1:entry:');
    expect(claims).toHaveLength(task.claimsBefore.length + 1);
    const session = await served.bureau.internals.sessionStore!.load(contextId);
    const { messages, ids } = session!.conversationHistory;
    expect(ids.map((id) => messages[id]!.role)).toEqual([
      'user',
      'assistant',
      'tool-call',
      'tool-result',
      'assistant',
    ]);
    // Whoever follows the task is told of no end before its own.
    await waitUntil(() => statesOf(stream).includes(COMPLETED), {
      message: 'the end to be read',
    });
    expect(statesOf(stream).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
  }

  describe(`an A2A task whose next run loses its store once, on ${name}`, () => {
    for (const how of LOSSES) {
      it.each([...START_WRITES])(
        `ends with its answer when the ${how === 'landed' ? 'answer to the ' : ''}%s write is ${how === 'landed' ? 'lost' : 'refused'}`,
        async (write) => {
          const task = await approved((store, id) =>
            store.lose(how, startWrite(write, namesTheNextRun, id)),
          );
          expect(task.store.lost).toEqual([how]);
          await expectOneAnswer(task);
        },
      );

      const receipt =
        how === 'refused' ? 'its receipt is refused' : 'the answer to its receipt is lost';
      it(`ends with its answer when ${receipt}`, async () => {
        const task = await approved((store) => store.lose(how, recordsTheReceipt));
        expect(task.store.lost).toEqual([how]);
        await expectOneAnswer(task);
      });

      it(`ends with its one answer when ${receipt} and that is heard after the run has ended`, async () => {
        const over = Promise.withResolvers<void>();
        const task = await approved((store) =>
          store.lose(how, recordsTheReceipt, () => over.promise),
        );
        await nextRunEnded(task);
        over.resolve();
        await expectOneAnswer(task);
      });
    }

    it('ends with its one answer when its receipt is lost twice, both heard after the run has ended', async () => {
      const over = Promise.withResolvers<void>();
      const task = await approved((store) => {
        store.lose('refused', recordsTheReceipt, () => over.promise);
        store.lose('refused', recordsTheReceipt);
      });
      await nextRunEnded(task);
      over.resolve();
      await expectOneAnswer(task);
      expect(task.store.lost).toEqual(['refused', 'refused']);
    });

    it('fails, with no second run, when its receipt is lost twice', async () => {
      const task = await approved((store) => {
        store.lose('refused', recordsTheReceipt);
        store.lose('refused', recordsTheReceipt);
      });
      const { served } = task;
      const read = await ended(served, task.id);
      expect(read.status.state).toBe(FAILED);
      for (let pass = 0; pass < 3; pass += 1) await served.bureau.maintain();
      expect(await readTask(served, task.id)).toMatchObject({ status: { state: FAILED } });
      expect(task.store.lost).toEqual(['refused', 'refused']);
      expect(task.seen.length).toBeLessThan(2);
      expect(served.world.charges).toHaveLength(1);
    });

    it('ends with its answer when the claim it gives up is lost too, before a run is named', async () => {
      const task = await approved((store, id) => {
        store.lose('landed', startWrite('claim', namesTheNextRun, id));
        store.lose('refused', givesUpTheClaim);
      });
      await expectOneAnswer(task);
      expect(task.store.lost).toHaveLength(2);
    });

    it.each([...START_WRITES])(
      'makes no call while its store stays away from the %s write on, and goes on once it is back',
      async (write) => {
        const task = await approved((store, id) =>
          store.leave(startWrite(write, namesTheNextRun, id)),
        );
        const { served, store } = task;
        for (let pass = 0; pass < 3; pass += 1) {
          await served.bureau.maintain().catch(() => undefined);
        }
        expect(store.away()).toBe(true);
        expect(task.seen).toEqual([]);
        expect(served.world.charges).toHaveLength(1);

        await store.comeBack();
        const session = await served.bureau.internals.sessionStore!.load(task.contextId);
        const continuations = session!.metadata[TASK_CONTINUATIONS_METADATA_KEY];
        const named = write === 'claim' || write === 'session' ? 'owed' : 'starting';
        expect(continuations).toMatchObject({ [task.id]: { state: named } });
        // Before anything looks at it again, the task has not ended for its caller either.
        expect(await readTask(served, task.id)).toMatchObject({ status: { state: WORKING } });
        // A stream that met the outage was closed with its error, so the caller follows again.
        await expectOneAnswer(task, await served.follow('SubscribeToTask', { id: task.id }));
      },
    );

    it('is canceled by its caller while nothing has decided what became of the start', async () => {
      const task = await approved((store, id) =>
        store.leave(startWrite('workflow', namesTheNextRun, id)),
      );
      const { served, store } = task;
      await served.bureau.maintain().catch(() => undefined);
      await store.comeBack();
      const canceled = await served.rpc('CancelTask', { id: task.id });
      expect(canceled.result.status.state).toBe(CANCELED);
      for (let pass = 0; pass < 3; pass += 1) await served.bureau.maintain();
      expect(await readTask(served, task.id)).toMatchObject({ status: { state: CANCELED } });
      expect(task.seen).toEqual([]);
      expect(served.world.charges).toHaveLength(1);
    });
  });
}
