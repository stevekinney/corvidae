import { expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';
import { quietFor } from '@lostgradient/testing/wait-until';

import {
  applyD1Migrations,
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  evictDurableObject,
  getQueueResult,
  instrumentDurableObjectClass,
  proxyIntoDurableObject,
  runInDurableObject,
  waitOnExecutionContext,
  type D1Database,
  type D1Statement,
  type DurableObjectState,
  type DurableObjectStub,
} from './runtime.ts';

function fakeState(aborted: string[] = []): DurableObjectState {
  return {
    id: { toString: () => 'object-id' },
    storage: {} as DurableObjectState['storage'],
    abort: (reason) => {
      aborted.push(reason ?? '');
    },
  };
}

function stubFor(instance: { fetch(request: Request): Promise<Response> | Response }) {
  return {
    async fetch(input: string, init?: { headers?: Record<string, string> }) {
      return instance.fetch(new Request(input, { headers: init?.headers ?? {} }));
    },
  } satisfies DurableObjectStub;
}

test('a proxied async iterable that throws leaves no unhandled rejection when iterated', async () => {
  class Scanner {
    constructor(readonly state: DurableObjectState) {}
    async *scan(): AsyncGenerator<number> {
      yield 1;
      throw new Error('scan failed');
    }
  }
  const Instrumented = instrumentDurableObjectClass(Scanner);
  const stub = stubFor(new Instrumented(fakeState()) as never);
  const proxy = await proxyIntoDurableObject<Scanner, Scanner>(stub, (instance) => instance);

  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    let caught: unknown;
    try {
      for await (const _item of proxy.scan()) void _item;
    } catch (error) {
      caught = error;
    }
    await quietFor(20);
    expect((caught as Error).message).toBe('scan failed');
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', listener);
  }
});

test('eviction rejects when the callback never reached abort', async () => {
  const uninstrumented = stubFor({ fetch: async () => new Response('plain') });
  expect(await rejectionOf(evictDurableObject(uninstrumented))).toBeInstanceOf(Error);

  const failing = {
    fetch: async () => {
      throw new Error('transport down');
    },
  } satisfies DurableObjectStub;
  expect(await rejectionOf(evictDurableObject(failing))).toHaveProperty(
    'message',
    'transport down',
  );
});

test('eviction calls abort on an instrumented object', async () => {
  const aborted: string[] = [];
  class Plain {
    constructor(readonly state: DurableObjectState) {}
  }
  const Instrumented = instrumentDurableObjectClass(Plain);
  const stub = stubFor(new Instrumented(fakeState(aborted)) as never);
  await evictDurableObject(stub);
  expect(aborted).toHaveLength(1);
});

test('a fetch handler defined as a class field is intercepted and still serves other requests', async () => {
  class FieldFetch {
    constructor(readonly state: DurableObjectState) {}
    fetch = async (_request: Request): Promise<Response> => new Response('own handler');
  }
  const Instrumented = instrumentDurableObjectClass(FieldFetch);
  const instance = new Instrumented(fakeState());
  const stub = stubFor(instance);

  expect(await runInDurableObject(stub, () => 'callback result')).toBe('callback result');
  const plain = await instance.fetch(new Request('https://example.invalid/'));
  expect(await plain.text()).toBe('own handler');
});

test('waitOnExecutionContext waits for a promise that a waited-on promise registered', async () => {
  const context = createExecutionContext();
  const order: string[] = [];
  const record = async (name: string): Promise<void> => {
    await Promise.resolve();
    order.push(name);
  };
  const outer = async (): Promise<void> => {
    await record('outer');
    context.waitUntil(record('inner'));
  };
  context.waitUntil(outer());
  await waitOnExecutionContext(context);
  expect(order).toEqual(['outer', 'inner']);
});

test('waitOnExecutionContext rejects with a waitUntil rejection, and refuses a foreign context', async () => {
  const context = createExecutionContext();
  context.waitUntil(Promise.reject(new Error('background failure')));
  expect(await rejectionOf(waitOnExecutionContext(context))).toHaveProperty(
    'message',
    'background failure',
  );
  const foreign = { waitUntil() {}, passThroughOnException() {}, props: {} };
  expect(await rejectionOf(waitOnExecutionContext(foreign))).toBeInstanceOf(Error);
});

test('createScheduledController takes a Date or a number and defaults the rest', () => {
  expect(
    createScheduledController({ scheduledTime: new Date(5), cron: '* * * * *' }),
  ).toMatchObject({ scheduledTime: 5, cron: '* * * * *' });
  expect(createScheduledController({ scheduledTime: 7 }).scheduledTime).toBe(7);
  const defaults = createScheduledController();
  expect(defaults.cron).toBe('');
  expect(Number.isFinite(defaults.scheduledTime)).toBe(true);
});

test('getQueueResult reports ackAll, retryAll, and an explicit ack or retry', async () => {
  const messages = [
    { id: 'a', timestamp: new Date(0), body: 1 },
    { id: 'b', timestamp: 0, body: 2, attempts: 4 },
  ];
  const untouched = createMessageBatch('q', messages);
  expect(untouched.messages[1]).toMatchObject({ attempts: 4, timestamp: new Date(0) });
  expect(await getQueueResult(untouched, createExecutionContext())).toEqual({
    outcome: 'ok',
    ackAll: false,
    retryBatch: { retry: false },
    explicitAcks: [],
    retryMessages: [],
  });

  const acked = createMessageBatch('q', messages);
  acked.ackAll();
  const ackedResult = await getQueueResult(acked, createExecutionContext());
  expect(ackedResult.ackAll).toBe(true);

  const retried = createMessageBatch('q', messages);
  retried.retryAll({ delaySeconds: 9 });
  retried.messages[0]?.retry();
  expect(await getQueueResult(retried, createExecutionContext())).toMatchObject({
    retryBatch: { retry: true, delaySeconds: 9 },
    retryMessages: [{ msgId: 'a' }],
  });
});

test('getQueueResult waits on the context and refuses a foreign batch', async () => {
  const context = createExecutionContext();
  let settled = false;
  context.waitUntil(Promise.resolve().then(() => void (settled = true)));
  await getQueueResult(createMessageBatch('q', []), context);
  expect(settled).toBe(true);
  const foreign = { queue: 'q', messages: [], ackAll() {}, retryAll() {} };
  expect(await rejectionOf(getQueueResult(foreign, createExecutionContext()))).toBeInstanceOf(
    Error,
  );
});

/** A D1 stand-in that records what runs, and answers the migrations table with `listed`. */
function recordingDatabase(listed: string[]) {
  const ran: string[] = [];
  const statement = (query: string): D1Statement => ({
    bind: () => statement(query),
    run: async () => void ran.push(query),
    all: async <Row>() => {
      ran.push(query);
      return { results: listed.map((name) => ({ name })) as Row[] };
    },
  });
  const database: D1Database = {
    prepare: (query) => statement(query),
    batch: async (statements) => {
      for (const batched of statements) await batched.run();
      return [];
    },
  };
  return { database, ran };
}

test('applyD1Migrations creates Wrangler’s table and applies only the unlisted migrations', async () => {
  const { database, ran } = recordingDatabase(['0001_first.sql']);
  const applied = await applyD1Migrations(database, [
    { name: '0001_first.sql', queries: ['create table first (x)'] },
    { name: '0002_second.sql', queries: ['create table second (x)', 'create table third (x)'] },
  ]);
  expect(applied).toEqual(['0002_second.sql']);
  expect(ran).toEqual([
    'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    'SELECT name FROM d1_migrations',
    'create table second (x)',
    'create table third (x)',
    'INSERT INTO d1_migrations (name) VALUES (?)',
  ]);
});

test('applyD1Migrations refuses a table name that is not a plain identifier', async () => {
  const { database, ran } = recordingDatabase([]);
  expect(await rejectionOf(applyD1Migrations(database, [], 'x; drop table y'))).toBeInstanceOf(
    Error,
  );
  expect(ran).toEqual([]);
});
