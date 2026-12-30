/**
 * COR-3679: `taskCommitGuard` over a real `serve()`. Access here is one row in the same storage as the
 * tasks. A case changes that row around one write of the task's record, which is the only order that
 * matters, and never waits for time to pass.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { MemoryStorage, type BatchOperation } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { bunServerHost } from '../bun-host.ts';
import { Engine } from '../core/engine.ts';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../core/task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../core/task-ledger/task-result-delivery.ts';
import { connectFaultInjectingWorker } from '../testing/worker-fault-injection.test-support.ts';
import { REMOTE_WORKER_PROTOCOL_VERSION, type ServerToWorkerMessage } from '../worker/protocol.ts';
import { manifestForActivities } from '../worker/registry-fixtures.test-support.ts';
import { serve, type ServeOptions } from './index.ts';
import { useManualTaskReconciliationForTesting } from './runtime/task-reconciliation.ts';
import type { TaskCommitGuard, TaskCommitRequest } from './task-commit-guard.ts';

const TASK = 'the-task';
const LEDGER_KEY = taskLedgerKey(TASK);
const ACCESS_KEY = 'access:owner';
const MAXIMUM_PAYLOAD_BYTES = 1_024;
const TOO_LARGE = 'x'.repeat(MAXIMUM_PAYLOAD_BYTES + 1);

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

type Task = { operationId: string; attemptToken: string };
type Status = 'completed' | 'failed' | 'cancelled';
type Server = Awaited<ReturnType<typeof open>>;

const bytes = (text: string) => new TextEncoder().encode(text);

/** Admits a caller while its access row stands, on the condition that the row stays as it was. */
function whileListed(storage: MemoryStorage) {
  const asked: TaskCommitRequest[] = [];
  let readable = true;
  const guard: TaskCommitGuard = async (request) => {
    asked.push(request);
    const expectedValue = await storage.get(ACCESS_KEY);
    if (!readable) throw new Error('the access row cannot be read');
    return expectedValue === null
      ? { status: 'refused' }
      : { status: 'accepted', conditions: [{ key: ACCESS_KEY, expectedValue }] };
  };
  return {
    guard,
    asked,
    operations: () => asked.map(({ operation }) => operation),
    setReadable: (value: boolean) => (readable = value),
  };
}

/** A server whose every API key names its own caller. Its periodic sweeps are off. */
async function open(storage: MemoryStorage, extra: Partial<ServeOptions> = {}) {
  const engine = new Engine({ storage, payloadSize: { maxBytes: MAXIMUM_PAYLOAD_BYTES } });
  const options = {
    host: bunServerHost,
    engine,
    port: 0,
    hostname: '127.0.0.1',
    auth: {
      auditSink: () => {},
      resolveApiKeyPrincipal: async (key: string) =>
        principalFromApiKey({ subject: key, scopes: ['workers:write'] }),
    },
    ...extra,
  } satisfies ServeOptions;
  const sweeps = useManualTaskReconciliationForTesting(options);
  const server = serve(options);
  cleanups.push(async () => {
    await server.stop();
    engine[Symbol.dispose]();
  });
  await server.ready;
  return { server, sweeps, storage, engine };
}

function dispatch({ server }: Server, workflowId?: string): Promise<unknown> {
  return server.dispatchTask({
    operationId: TASK,
    ...(workflowId === undefined ? {} : { workflowId }),
    activityName: 'checkout.charge',
    workflowType: 'checkout',
    input: { amount: 1 },
    retryPolicy: { maxAttempts: 5, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
  });
}

async function stored(storage: MemoryStorage): Promise<RemoteTaskRecord | null> {
  return decodeRemoteTaskRecord(await storage.get(LEDGER_KEY));
}

/** A Worker on a socket that speaks the raw protocol and keeps every frame it is sent. */
async function connect({ server }: Server, workerId = 'one') {
  const received: ServerToWorkerMessage[] = [];
  const socket = await connectFaultInjectingWorker({
    url: `${server.url.replace(/^http/, 'ws').replace(/\/?$/, '/')}v1/tasks/default/stream`,
    headers: { 'x-api-key': 'owner' },
    workerId,
    onAnyInbound: (message) => received.push(message),
  });
  cleanups.push(() => socket.hardClose());
  socket.send({
    type: 'register',
    protocolVersion: REMOTE_WORKER_PROTOCOL_VERSION,
    workerId,
    manifest: manifestForActivities(['checkout.charge'], {
      deployment: { name: 'checkout', buildId: `build-of-${workerId}`, artifactDigest: 'sha256:1' },
    }),
    concurrency: 1,
  });
  return {
    socket,
    received,
    tasks: () => received.filter(({ type }) => type === 'task'),
    registered: () => socket.nextServerMessage(({ type }) => type === 'registerAck'),
    async take(): Promise<Task> {
      return (await socket.nextServerMessage(
        ({ type }) => type === 'task',
      )) as ServerToWorkerMessage & Task;
    },
    submit({ operationId, attemptToken }: Task, status: Status, value = 'done') {
      const base = { type: 'taskResult', operationId, attemptToken } as const;
      if (status === 'completed') socket.send({ ...base, status, value });
      else socket.send({ ...base, status, error: 'stopped' });
    },
    reply: () =>
      socket.nextServerMessage(
        (message) =>
          message.type === 'taskResultAck' ||
          (message.type === 'protocolError' && message.operationId === TASK),
      ),
  };
}

/** A long-poll session, by the raw protocol. */
async function openSession({ server }: Server, caller = 'owner') {
  const base = new URL('/v1/worker-sessions', server.url).href;
  const headers = { 'x-api-key': caller, 'content-type': 'application/json' };
  const response = await fetch(base, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      queue: 'default',
      manifest: manifestForActivities(['checkout.charge']),
      concurrency: 1,
    }),
  });
  const { sessionId, sessionToken } = (await response.json()) as Record<string, string>;
  const session = { ...headers, 'Weft-Worker-Session-Token': sessionToken! };
  const poll = () => fetch(`${base}/${sessionId}/tasks?timeout=0`, { headers: session });
  return {
    status: response.status,
    sessionId,
    poll,
    async take(): Promise<Task> {
      const offered = await poll();
      return (await offered.json()) as Task;
    },
    submit: ({ operationId, attemptToken }: Task, status: Status, value: unknown = 'done') =>
      fetch(`${base}/${sessionId}/results`, {
        method: 'POST',
        headers: session,
        body: JSON.stringify({
          operationId,
          attemptToken,
          workerId: sessionId,
          status,
          ...(status === 'completed' ? { value } : { error: 'stopped' }),
        }),
      }),
  };
}

const putsState =
  (state: RemoteTaskRecord['state']) =>
  (operation: BatchOperation): boolean =>
    operation.type === 'put' &&
    operation.key === LEDGER_KEY &&
    decodeRemoteTaskRecord(operation.value)?.state === state;

/** Run `during` once, after the guard has read its row and before that write to `state` is made. */
function beforeWrite(
  storage: MemoryStorage,
  state: 'leased' | 'completing',
  during: () => unknown,
) {
  const commit = storage.conditionalBatch.bind(storage);
  let ran = false;
  storage.conditionalBatch = async (conditions, operations) => {
    if (!ran && operations.some(putsState(state))) {
      ran = true;
      await during();
    }
    return commit(conditions, operations);
  };
}

/** The conditions of each write of the task's record, by the state it wrote. */
function watchConditions(storage: MemoryStorage) {
  const commit = storage.conditionalBatch.bind(storage);
  const seen: Array<{ state: string | undefined; keys: string[] }> = [];
  storage.conditionalBatch = async (conditions, operations) => {
    const written = operations.find(
      (operation) => operation.type === 'put' && operation.key === LEDGER_KEY,
    );
    if (written?.type === 'put') {
      seen.push({
        state: decodeRemoteTaskRecord(written.value)?.state,
        keys: conditions.map(({ key }) => key),
      });
    }
    return commit(conditions, operations);
  };
  return seen;
}

async function guarded() {
  const storage = new MemoryStorage();
  await storage.put(ACCESS_KEY, bytes('active'));
  const access = whileListed(storage);
  const host = await open(storage, { taskCommitGuard: access.guard });
  return { storage, access, host, end: () => storage.delete(ACCESS_KEY) };
}

/** End the lease that the server watches, with the clock moved past it. */
async function lapse({ sweeps, storage }: Server): Promise<void> {
  const record = await stored(storage);
  if (record?.state !== 'leased') throw new Error(`the task is ${record?.state}`);
  const realNow = Date.now.bind(Date);
  const ahead = record.leaseDeadline + 1 - realNow();
  const now = spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  cleanups.push(() => now.mockRestore());
  // Another task's deadline starts the scan. This one is found only when the server watches it.
  await sweeps.scanAt('another-task', 0, Date.now());
}

describe('without `taskCommitGuard`', () => {
  it('writes a claim and an answer under the conditions and with the replies it had', async () => {
    const storage = new MemoryStorage();
    const host = await open(storage);
    const writes = watchConditions(storage);
    const worker = await connect(host);
    await worker.registered();
    await dispatch(host);
    worker.submit(await worker.take(), 'completed');

    expect(await worker.reply()).toEqual({
      type: 'taskResultAck',
      operationId: TASK,
      attemptToken: expect.any(String),
      disposition: 'applied',
    });
    expect(writes).toEqual([
      { state: 'leased', keys: [LEDGER_KEY] },
      { state: 'completing', keys: [LEDGER_KEY] },
      { state: 'terminal', keys: [LEDGER_KEY] },
    ]);
  });

  it('writes a long-poll claim and answer under the conditions it had', async () => {
    const storage = new MemoryStorage();
    const host = await open(storage);
    const writes = watchConditions(storage);
    const session = await openSession(host);
    await dispatch(host);
    const answered = await session.submit(await session.take(), 'completed');

    expect([answered.status, await answered.json()]).toEqual([
      200,
      { ok: true, disposition: 'applied' },
    ]);
    expect(writes).toEqual(
      ['queued', 'leased', 'completing', 'terminal'].map((state) => ({
        state,
        keys: [LEDGER_KEY],
      })),
    );
  });
});

describe('a claim over a socket', () => {
  it('holds only while the conditions do, and names the caller', async () => {
    const { storage, access, host } = await guarded();
    const writes = watchConditions(storage);
    const worker = await connect(host);
    await worker.registered();
    await dispatch(host);
    await worker.take();

    expect(writes).toEqual([{ state: 'leased', keys: [LEDGER_KEY, ACCESS_KEY] }]);
    expect(access.asked).toEqual([
      {
        operation: 'claim',
        principal: expect.objectContaining({ subject: 'owner' }),
        queue: 'default',
        workerId: 'one',
        transport: 'websocket',
      },
    ]);
  });

  it('names the workflow whose Activity the task is, for the claim and for the answer', async () => {
    const { access, host } = await guarded();
    const worker = await connect(host);
    await worker.registered();
    await dispatch(host, 'order-1');
    worker.submit(await worker.take(), 'completed');
    await worker.reply();

    const named = access.asked.map(({ operation, workflowId }) => ({ operation, workflowId }));
    expect(named[0]).toEqual({ operation: 'claim', workflowId: 'order-1' });
    expect(named.length).toBeGreaterThan(1);
    expect(new Set(named.map(({ workflowId }) => workflowId))).toEqual(new Set(['order-1']));
  });

  it('that is refused sends nothing, closes the socket, and leaves the task for another', async () => {
    const { storage, host, end } = await guarded();
    const worker = await connect(host);
    await worker.registered();
    await end();
    await dispatch(host);

    expect(await worker.socket.closed).toEqual({ code: 1008, reason: 'access_refused' });
    expect(worker.tasks()).toEqual([]);
    expect(await stored(storage)).toMatchObject({ state: 'queued', attempt: 1 });

    await storage.put(ACCESS_KEY, bytes('active again'));
    const next = await connect(host, 'two');
    expect(await next.take()).toMatchObject({ operationId: TASK });
  });

  it('is defeated by access that ends between the guard and the write', async () => {
    const { storage, host, end } = await guarded();
    beforeWrite(storage, 'leased', end);
    const worker = await connect(host);
    await worker.registered();
    await dispatch(host);

    expect(await stored(storage)).toMatchObject({ state: 'queued' });
    // Whatever claims for this Worker next is refused, and so is the last frame it is sent.
    await connect(host, 'two');
    await worker.socket.closed;
    expect(worker.tasks()).toEqual([]);
    expect(await stored(storage)).toMatchObject({ state: 'queued' });
  });

  for (const how of ['throws', 'rejects', 'returns nothing'] as const) {
    it(`keeps the socket and the task when the guard ${how}`, async () => {
      const complaint = spyOn(console, 'error').mockImplementation(() => {});
      cleanups.push(() => complaint.mockRestore());
      let checks = false;
      const storage = new MemoryStorage();
      const host = await open(storage, {
        taskCommitGuard: () => {
          if (checks) return { status: 'accepted' };
          if (how === 'throws') throw new Error('unreadable');
          return how === 'rejects' ? Promise.reject(new Error('unreadable')) : (undefined as never);
        },
      });
      const worker = await connect(host);
      await worker.registered();
      await dispatch(host);
      expect(await stored(storage)).toMatchObject({ state: 'queued' });
      expect(worker.socket.closedState).toBe('open');
      expect(worker.tasks()).toEqual([]);

      // Another Worker joining is what offers the waiting task again here. It goes out once.
      checks = true;
      const other = await connect(host, 'two');
      const [task, taker] = await Promise.race([
        worker.take().then((taken) => [taken, worker] as const),
        other.take().then((taken) => [taken, other] as const),
      ]);
      taker.submit(task, 'completed');
      expect(await taker.reply()).toMatchObject({ type: 'taskResultAck', disposition: 'applied' });
      expect([...worker.tasks(), ...other.tasks()]).toHaveLength(1);
    });
  }
});

describe('an answer over a socket', () => {
  async function holding() {
    const setup = await guarded();
    const worker = await connect(setup.host);
    await worker.registered();
    await dispatch(setup.host);
    return { ...setup, worker, task: await worker.take() };
  }
  type Holding = Awaited<ReturnType<typeof holding>>;

  /** The task is offered again once its lease ends, so nothing kept its ID or its room. */
  async function expectRedelivery({ storage, host }: Holding): Promise<void> {
    await storage.put(ACCESS_KEY, bytes('active again'));
    const next = await connect(host, 'two');
    await next.registered();
    await lapse(host);
    const again = await next.take();
    next.submit(again, 'completed', 'from two');
    expect(await next.reply()).toMatchObject({ type: 'taskResultAck', disposition: 'applied' });
  }

  it('that is refused is rejected, stores nothing, closes the socket, and frees the task later', async () => {
    const held = await holding();
    await held.end();
    held.worker.submit(held.task, 'completed');

    expect(await held.worker.reply()).toMatchObject({ type: 'protocolError', operationId: TASK });
    expect(await held.worker.socket.closed).toEqual({ code: 1008, reason: 'access_refused' });
    expect(await stored(held.storage)).toMatchObject({
      state: 'leased',
      attemptToken: held.task.attemptToken,
    });
    await expectRedelivery(held);
  });

  it('is defeated by access that ends between the guard and the write', async () => {
    const held = await holding();
    beforeWrite(held.storage, 'completing', held.end);
    held.worker.submit(held.task, 'completed');

    expect(await held.worker.reply()).toMatchObject({ type: 'protocolError', operationId: TASK });
    await held.worker.socket.closed;
    expect(await stored(held.storage)).toMatchObject({ state: 'leased' });
    expect(held.access.operations()).toEqual(['claim', 'answer', 'answer']);
  });

  it('is accepted when what it depends on changed and still admits the caller', async () => {
    const held = await holding();
    beforeWrite(held.storage, 'completing', () =>
      held.storage.put(ACCESS_KEY, bytes('active, renamed')),
    );
    held.worker.submit(held.task, 'completed');

    expect(await held.worker.reply()).toMatchObject({ type: 'taskResultAck' });
    expect(held.access.operations()).toEqual(['claim', 'answer', 'answer']);
  });

  it('that cannot be checked hears nothing, leaves no row, and frees the task later', async () => {
    const complaint = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => complaint.mockRestore());
    const held = await holding();
    const before = await held.storage.get(LEDGER_KEY);
    held.access.setReadable(false);
    held.worker.submit(held.task, 'completed');
    await waitUntil(() => complaint.mock.calls.length > 0, { message: 'the guard to fail' });
    expect(held.access.operations()).toEqual(['claim', 'answer']);

    // The frames of one socket are answered in order: a frame after the answer, answered first,
    // shows that the answer itself had no reply.
    held.worker.socket.send({
      type: 'activityHeartbeat',
      workerId: 'one',
      operationId: 'none',
      attemptToken: 'x',
    });
    await held.worker.socket.nextServerMessage(({ type }) => type === 'protocolError');
    expect(JSON.stringify(held.worker.received.slice(2))).not.toContain(TASK);
    expect(held.worker.socket.closedState).toBe('open');
    expect(await held.storage.get(LEDGER_KEY)).toEqual(before);
    expect(await held.storage.get(taskResultDeliveryKey(TASK))).toBeNull();

    held.access.setReadable(true);
    await held.worker.socket.cleanClose();
    await expectRedelivery(held);
  });

  it('is not asked about again when it repeats an accepted one', async () => {
    const held = await holding();
    held.worker.submit(held.task, 'completed');
    expect(await held.worker.reply()).toMatchObject({ disposition: 'applied' });
    await held.end();
    held.worker.submit(held.task, 'completed');

    expect(await held.worker.reply()).toMatchObject({ disposition: 'duplicate' });
    expect(held.access.operations()).toEqual(['claim', 'answer']);
  });

  it('may confirm a recorded cancellation without access', async () => {
    const held = await holding();
    expect(await held.host.server.cancelTask(TASK, 'operator')).toBe(true);
    await held.end();
    held.worker.submit(held.task, 'cancelled');

    expect(await held.worker.reply()).toMatchObject({ disposition: 'applied' });
    expect(await stored(held.storage)).toMatchObject({ disposition: 'cancelled' });
    expect(held.access.operations()).toEqual(['claim']);
  });

  for (const status of ['failed', 'cancelled'] as const) {
    it(`is guarded when it says "${status}" with no cancellation recorded`, async () => {
      const held = await holding();
      await held.end();
      held.worker.submit(held.task, status);

      expect(await held.worker.reply()).toMatchObject({ type: 'protocolError' });
      expect(await stored(held.storage)).toMatchObject({ state: 'leased' });
    });
  }

  it('is guarded when it is too large to store', async () => {
    const held = await holding();
    await held.end();
    held.worker.submit(held.task, 'completed', TOO_LARGE);

    await held.worker.socket.closed;
    expect(await stored(held.storage)).toMatchObject({ state: 'leased' });
  });
});

describe('a Worker that polls', () => {
  it('hears 403 for a refused claim and 503 for one that cannot be checked', async () => {
    const complaint = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => complaint.mockRestore());
    const { storage, access, host, end } = await guarded();
    const session = await openSession(host);
    await dispatch(host);

    access.setReadable(false);
    const unchecked = await session.poll();
    expect([unchecked.status, unchecked.headers.get('retry-after')]).toEqual([503, '1']);
    expect(await stored(storage)).toMatchObject({ state: 'queued' });
    access.setReadable(true);
    await end();
    await waitUntil(() => host.server.taskQueue.isTracked(TASK), { message: 'the task offered' });
    const refused = await session.poll();
    expect([refused.status, await refused.json()]).toMatchObject([403, { code: 'access_refused' }]);
    expect(await stored(storage)).toMatchObject({ state: 'queued' });

    await storage.put(ACCESS_KEY, bytes('active again'));
    await waitUntil(() => host.server.taskQueue.isTracked(TASK), { message: 'the task offered' });
    expect(await session.take()).toMatchObject({ operationId: TASK });
    expect(access.asked.at(-1)).toMatchObject({
      workerId: session.sessionId,
      transport: 'long-poll',
    });
  });

  it('hears 503 with no task named for an answer that cannot be checked, and may send it again', async () => {
    const complaint = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => complaint.mockRestore());
    const { storage, access, host, end } = await guarded();
    const session = await openSession(host);
    await dispatch(host);
    const task = await session.take();

    for (const value of ['done', TOO_LARGE]) {
      access.setReadable(false);
      const unchecked = await session.submit(task, 'completed', value);
      expect(unchecked.status).toBe(503);
      expect(await unchecked.text()).not.toContain(TASK);
      expect(await storage.get(taskResultDeliveryKey(TASK))).toBeNull();
      access.setReadable(true);
    }
    expect(await session.submit(task, 'completed')).toMatchObject({ status: 200 });
    await end();
    const repeated = await session.submit(task, 'completed');
    expect(await repeated.json()).toMatchObject({ disposition: 'duplicate' });
  });

  it('hears 403 for a refused answer, which stores nothing', async () => {
    const { storage, host, end } = await guarded();
    const session = await openSession(host);
    await dispatch(host);
    const task = await session.take();
    beforeWrite(storage, 'completing', end);

    const refused = await session.submit(task, 'completed');
    expect([refused.status, await refused.json()]).toMatchObject([403, { operationId: TASK }]);
    expect(await stored(storage)).toMatchObject({ state: 'leased' });
  });
});

describe('`workerAdmissionPolicy` that returns a promise', () => {
  async function deployments(storage: MemoryStorage): Promise<string[]> {
    const keys: string[] = [];
    for await (const [key] of storage.scan('')) if (key.includes('deployment')) keys.push(key);
    return keys;
  }

  it('is awaited by long-poll, and its refusal or rejection registers nothing', async () => {
    const storage = new MemoryStorage();
    let answer: () => Promise<
      { status: 'accepted' } | { status: 'rejected'; reason: string }
    > = async () => ({ status: 'rejected', reason: 'not yours' });
    const host = await open(storage, { workerAdmissionPolicy: () => answer() });

    expect(await openSession(host)).toMatchObject({ status: 403 });
    answer = () => Promise.reject(new Error('unreadable'));
    expect(await openSession(host)).toMatchObject({ status: 403 });
    expect(host.server.registry.getAll()).toEqual([]);
    expect(await deployments(storage)).toEqual([]);

    answer = async () => ({ status: 'accepted' });
    expect(await openSession(host)).toMatchObject({ status: 200 });
    expect(host.server.registry.getAll()).toHaveLength(1);
  });

  for (const status of ['accepted', 'rejected'] as const) {
    it(`registers nothing for a socket that closed before it was ${status}`, async () => {
      const storage = new MemoryStorage();
      const asked = Promise.withResolvers<void>();
      const decided = Promise.withResolvers<void>();
      const host = await open(storage, {
        workerAdmissionPolicy: async ({ workerId }) => {
          if (workerId === 'two') return { status: 'accepted' };
          asked.resolve();
          await decided.promise;
          return status === 'accepted' ? { status } : { status, reason: 'not yours' };
        },
      });
      const worker = await connect(host);
      await asked.promise;
      await worker.socket.cleanClose();
      await waitUntil(() => host.server.connections().workers === 0, { message: 'the close' });
      decided.resolve();
      // A registration that starts later and finishes shows that the first one is over.
      const later = await connect(host, 'two');
      await later.registered();

      expect(host.server.registry.getAll().map(({ id }) => id)).toEqual(['two']);
      expect(host.server.registry.getRecentRejections(10)).toEqual([]);
      const recorded = await deployments(storage);
      expect(recorded.join(' ')).toContain('build-of-two');
      expect(recorded.join(' ')).not.toContain('build-of-one');
    });
  }
});
