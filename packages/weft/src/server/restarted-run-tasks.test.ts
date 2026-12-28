/**
 * A run started again under the same ID mints the same operation IDs as the run it replaces, so its
 * tasks have the old run's keys (COR-3676). These cases hold the two apart, on real servers.
 *
 * Every server here has its periodic sweeps turned off (`useManualTaskReconciliationForTesting`), so
 * whatever a case sees offered, no sweep offered it. A wait has only the hang guard for a deadline.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { MemoryStorage, type BatchOperation } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { bunServerHost } from '../bun-host.ts';
import { taskAttemptPrefix } from '../core/task-ledger/task-attempt-keys.ts';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../core/task-ledger/task-ledger.ts';
import { activity, Engine, workflow } from '../index.ts';
import { connectFaultInjectingWorker } from '../testing/worker-fault-injection.test-support.ts';
import { REMOTE_WORKER_PROTOCOL_VERSION } from '../worker/protocol.ts';
import { manifestForActivities } from '../worker/registry-fixtures.test-support.ts';
import { serve, type ServeOptions } from './index.ts';
import { useManualTaskReconciliationForTesting } from './runtime/task-reconciliation.ts';

const RUN = 'asked';
const TASK = `async-act:v1:${RUN}:0:1`;
const LEDGER_KEY = taskLedgerKey(TASK);

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

type Task = { operationId: string; attemptToken: string; input: unknown };
type Transport = 'polling' | 'socket';
type Restart = 'start-new' | 'purgeById';
type Server = Awaited<ReturnType<typeof open>>;

/** One engine and the server attached to it. Two of them can share a store. */
async function open(storage: MemoryStorage) {
  const engine = new Engine({
    storage,
    activityExecution: {
      mode: 'remote',
      retryPolicy: { maxAttempts: 5, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
    },
  });
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  engine.register(
    workflow({ name: 'greeting' })
      .activities({ greet })
      .execute(async function* (context, input: string) {
        return yield* context.run(greet, input);
      }),
  );
  const options = {
    host: bunServerHost,
    engine,
    port: 0,
    unauthenticatedAccess: 'allow',
  } satisfies ServeOptions;
  const sweeps = useManualTaskReconciliationForTesting(options);
  const server = serve(options);
  cleanups.push(async () => {
    await server.stop();
    engine[Symbol.dispose]();
  });
  await server.ready;
  return { engine, server, sweeps, storage };
}

async function record(storage: MemoryStorage): Promise<RemoteTaskRecord | null> {
  return decodeRemoteTaskRecord(await storage.get(LEDGER_KEY));
}

/** The task's record and its attempts, which hold its input, result and deadline. */
async function taskRows(storage: MemoryStorage) {
  const rows = [await storage.get(LEDGER_KEY)];
  for await (const [, value] of storage.scan(taskAttemptPrefix(TASK))) rows.push(value);
  return rows;
}

/** Start a run and wait until its task is in the ledger. */
async function start({ engine, storage }: Server, input: string, how?: Restart) {
  const handle = await engine.start('greeting', input, {
    id: RUN,
    ...(how === 'start-new' ? { onTerminalConflict: how } : {}),
  });
  const outcome = handle.result().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await waitUntil(
    async () => {
      const task = await record(storage);
      return task?.input === input;
    },
    { message: `the task of the run given "${input}"` },
  );
  return { outcome };
}

/** End the run and start it again under the same ID, one of the two ways a host can. */
async function restart(server: Server, how: Restart) {
  await server.engine.cancel(RUN);
  if (how === 'purgeById') expect(await server.engine.purgeById(RUN)).toBe(true);
  return start(server, 'new', how);
}

/** A Worker that speaks the raw protocol and has room for one task. */
async function connect({ server }: Server, transport: Transport, workerId: string) {
  const manifest = manifestForActivities(['greeting.greet']);
  if (transport === 'socket') {
    const socket = await connectFaultInjectingWorker({
      url: `${server.url.replace(/^http/, 'ws').replace(/\/?$/, '/')}v1/tasks/default/stream`,
      workerId,
    });
    cleanups.push(() => socket.hardClose());
    socket.send({
      type: 'register',
      protocolVersion: REMOTE_WORKER_PROTOCOL_VERSION,
      workerId,
      manifest,
      concurrency: 1,
    });
    await socket.nextServerMessage((message) => message.type === 'registerAck');
    return {
      id: workerId,
      async take(): Promise<Task> {
        const message = await socket.nextServerMessage(({ type }) => type === 'task');
        return message as unknown as Task;
      },
      async answer(task: Task, value: string): Promise<boolean> {
        const { operationId, attemptToken } = task;
        socket.send({ type: 'taskResult', operationId, attemptToken, status: 'completed', value });
        const reply = await socket.nextServerMessage(
          (message) =>
            (message.type === 'taskResultAck' || message.type === 'protocolError') &&
            message.attemptToken === attemptToken,
        );
        return reply.type === 'taskResultAck';
      },
    };
  }

  const base = new URL('/api/v1/worker-sessions', server.url).href;
  const registration = await fetch(base, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ manifest, concurrency: 1, queue: 'default' }),
  });
  const { sessionId, sessionToken } = (await registration.json()) as Record<string, string>;
  const headers = {
    'Weft-Worker-Session-Token': sessionToken!,
    'Content-Type': 'application/json',
  };
  return {
    id: sessionId!,
    async take(): Promise<Task> {
      let task: Task | undefined;
      await waitUntil(
        async () => {
          const response = await fetch(`${base}/${sessionId}/tasks?timeout=0`, { headers });
          if (response.status === 200) task = (await response.json()) as Task;
          return task !== undefined;
        },
        { message: 'a task to be offered' },
      );
      return task!;
    },
    async answer(task: Task, value: string): Promise<boolean> {
      const { operationId, attemptToken } = task;
      const response = await fetch(`${base}/${sessionId}/results`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          operationId,
          attemptToken,
          workerId: sessionId,
          status: 'completed',
          value,
        }),
      });
      return response.ok;
    },
  };
}

/** Run `during` once, inside the `nth` read of the task's record from now, before it answers. */
function beforeRead(storage: MemoryStorage, nth: number, during: () => Promise<unknown>) {
  const read = storage.get.bind(storage);
  let reads = 0;
  storage.get = async (key) => {
    if (key === LEDGER_KEY && ++reads === nth) await during();
    return read(key);
  };
  return { ran: () => reads >= nth };
}

/** Hold the first write that puts the task in `state` until `release` is called. */
function holdWrite(storage: MemoryStorage, state: RemoteTaskRecord['state']) {
  const commit = storage.conditionalBatch.bind(storage);
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  let reached = false;
  const matches = (operation: BatchOperation) =>
    operation.type === 'put' &&
    operation.key === LEDGER_KEY &&
    decodeRemoteTaskRecord(operation.value)?.state === state;
  storage.conditionalBatch = async (conditions, operations) => {
    if (!reached && operations.some(matches)) {
      reached = true;
      await released;
    }
    return commit(conditions, operations);
  };
  return { reached: () => reached, release };
}

for (const how of ['start-new', 'purgeById'] as const) {
  describe(`a run started again under the same ID, with ${how}`, () => {
    type Started = Awaited<ReturnType<typeof start>>;

    // Two listeners cancel the claimed task of a canceled run. Both look it up, and one writes.
    for (const read of [1, 2, 3]) {
      it(`keeps the new task when it is there before read ${read} of the old run's cancel`, async () => {
        const only = await open(new MemoryStorage());
        await start(only, 'old');
        const worker = await connect(only, 'socket', 'one');
        const old = await worker.take();
        expect(old.input).toBe('old');
        const canceled = Promise.withResolvers<void>();
        const again = Promise.withResolvers<Started>();
        beforeRead(only.storage, read, async () => {
          await canceled.promise;
          if (how === 'purgeById') expect(await only.engine.purgeById(RUN)).toBe(true);
          again.resolve(await start(only, 'new', how));
        });

        await only.engine.cancel(RUN);
        canceled.resolve();

        const { outcome } = await again.promise;
        const task = await worker.take();
        expect(task.input).toBe('new');
        // Still the Worker's to run, where a cancel would have asked it to stop.
        expect(await record(only.storage)).toMatchObject({
          state: 'leased',
          attemptToken: task.attemptToken,
        });
        expect(await worker.answer(task, 'done')).toBe(true);
        expect(await outcome).toEqual({ value: 'done' });
      });
    }

    it("keeps the new task when it takes the old one's place during an operator's cancel", async () => {
      const only = await open(new MemoryStorage());
      await start(only, 'old');
      const again = Promise.withResolvers<Started>();
      // The first read finds the task to cancel, and the second is the one the cancel writes on.
      beforeRead(only.storage, 2, async () => again.resolve(await restart(only, how)));

      expect(await only.server.cancelTask(TASK, 'operator')).toBe(false);

      const { outcome } = await again.promise;
      const worker = await connect(only, 'polling', 'one');
      const task = await worker.take();
      expect(task.input).toBe('new');
      expect(await worker.answer(task, 'done')).toBe(true);
      expect(await outcome).toEqual({ value: 'done' });
    });
    for (const transport of ['polling', 'socket'] as const) {
      describe(`and a ${transport} Worker`, () => {
        it("never gives a Worker of another server the old run's input", async () => {
          const storage = new MemoryStorage();
          const first = await open(storage);
          await start(first, 'old');
          // Opened after the old task was stored, so its recovery offers that task.
          const second = await open(storage);
          await waitUntil(() => second.server.taskQueue.isTracked(TASK), {
            message: 'the other server to offer the old task',
          });
          let again: ReturnType<typeof restart> | undefined;
          if (transport === 'polling') {
            again = restart(first, how);
            await again;
          } else {
            // The drain reads the record once, and the claim reads it again.
            beforeRead(storage, 2, () => (again = restart(first, how)));
          }
          const worker = await connect(second, transport, 'other');

          const task = await worker.take();
          expect(task.input).toBe('new');
          expect(await worker.answer(task, 'done')).toBe(true);
          await again;
          expect(await record(storage)).toMatchObject({
            state: 'terminal',
            disposition: 'resolved',
            input: 'new',
          });
        });

        for (const became of ['waiting', 'claimed', 'being answered', 'canceled'] as const) {
          it(`offers the new task at once when the old one was ${became}`, async () => {
            const storage = new MemoryStorage();
            const only = await open(storage);
            let worker: Awaited<ReturnType<typeof connect>> | undefined;
            let release = () => {};
            let late: Promise<boolean> | undefined;
            let old: Task | undefined;
            await start(only, 'old');
            if (became !== 'waiting') {
              worker = await connect(only, transport, 'one');
              old = await worker.take();
              expect(old.input).toBe('old');
              if (became === 'being answered') {
                const held = holdWrite(storage, 'completing');
                release = held.release;
                late = worker.answer(old, 'late');
                await waitUntil(held.reached, { message: 'the answer to reach its commit' });
              }
              if (became === 'canceled') {
                expect(await only.server.cancelTask(TASK, 'operator')).toBe(true);
              }
            }

            const { outcome } = await restart(only, how);
            worker ??= await connect(only, transport, 'one');
            // The Worker has room for one task: taking this one shows the old one's slot is free.
            const task = await worker.take();
            expect(task.input).toBe('new');
            const claimed = await taskRows(storage);

            // An answer to the old task is refused, and changes no row of the new one.
            release();
            if (old !== undefined) expect(await (late ?? worker.answer(old, 'late'))).toBe(false);
            expect(await taskRows(storage)).toEqual(claimed);
            expect(
              only.server.registry.isAssignedToAttempt(TASK, worker.id, task.attemptToken),
            ).toBe(true);
            expect(await worker.answer(task, 'done')).toBe(true);
            expect(await outcome).toEqual({ value: 'done' });
          });
        }
      });
    }
  });
}
