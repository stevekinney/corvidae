import { describe, expect, test } from 'bun:test';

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
  instrumentWorkflowClass,
  introspectWorkflow,
  introspectWorkflowInstance,
  proxyIntoDurableObject,
  registerWorkflowBindings,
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

test('waitOnExecutionContext drains every task before it reports a rejection', async () => {
  const context = createExecutionContext();
  const order: string[] = [];
  context.waitUntil(Promise.reject(new Error('early failure')));
  context.waitUntil(
    (async () => {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      order.push('slow write');
    })(),
  );
  const failure = await rejectionOf(waitOnExecutionContext(context));
  expect(failure).toHaveProperty('message', 'early failure');
  expect(order).toEqual(['slow write']);
});

test('a message settles on its first call and later ack or retry calls are ignored', async () => {
  const batch = createMessageBatch('q', [
    { id: 'a', timestamp: 0, body: 1 },
    { id: 'b', timestamp: 0, body: 2 },
    { id: 'c', timestamp: 0, body: 3 },
  ]);
  batch.messages[0]?.ack();
  batch.messages[0]?.retry();
  batch.messages[0]?.ack();
  batch.messages[1]?.retry({ delaySeconds: 3 });
  batch.messages[1]?.ack();
  batch.messages[1]?.retry();
  const result = await getQueueResult(batch, createExecutionContext());
  expect(result.explicitAcks).toEqual(['a']);
  expect(result.retryMessages).toEqual([{ msgId: 'b', delaySeconds: 3 }]);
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

type FakeStep = {
  do(name: string, ...rest: unknown[]): Promise<unknown>;
  sleep(name: string, duration: unknown): Promise<void>;
  sleepUntil(name: string, timestamp: unknown): Promise<void>;
  waitForEvent(name: string, options: unknown): Promise<unknown>;
};

/** A step whose `do` runs its last argument and whose sleeps are recorded. */
function fakeStep(slept: string[] = []): FakeStep {
  return {
    do: async (_name, ...rest) => (rest.at(-1) as () => unknown)(),
    sleep: async (name) => void slept.push(name),
    sleepUntil: async (name) => void slept.push(name),
    waitForEvent: async () => 'event',
  };
}

class FakeFlow {
  async run(_event: unknown, step: FakeStep): Promise<unknown[]> {
    return [
      await step.do('first', () => 'real first'),
      await step.do('second', { retries: { limit: 0 } }, () => 'real second'),
      await step.waitForEvent('approval', {}),
    ];
  }
}

type FlowInstance = { run(event: unknown, step: FakeStep): Promise<unknown[]> };
const InstrumentedFlow = instrumentWorkflowClass(
  FakeFlow,
  'FakeFlow',
  'FLOW',
) as new () => FlowInstance;

/** A Workflow that hands back the step it was given, which is the instrumented one. */
class StepFlow {
  async run(_event: unknown, step: FakeStep): Promise<FakeStep> {
    return step;
  }
}
const InstrumentedStepFlow = instrumentWorkflowClass(StepFlow, 'FakeFlow', 'FLOW') as new () => {
  run(event: unknown, step: FakeStep): Promise<FakeStep>;
};

/** A binding whose instance `id` does not exist until `exists`, then reports `statuses` in turn. */
function fakeBinding(statuses: string[]) {
  let exists = false;
  return {
    appear: () => void (exists = true),
    binding: {
      get: async (_id: string) => {
        if (!exists) throw new Error('instance.not_found');
        return { status: async () => ({ status: statuses.shift() ?? 'complete' }) };
      },
    },
  };
}

function registerFakeFlow(binding: object): void {
  registerWorkflowBindings({ FLOW: binding }, [['FLOW', 'FakeFlow']]);
}

const runInstance = (id: string) => new InstrumentedFlow().run({ instanceId: id }, fakeStep());

async function firstResult(id: string): Promise<unknown> {
  const results = await runInstance(id);
  return results[0];
}

describe('Workflow instrumentation', () => {
  test('runs the real steps when nothing is mocked, and passes waitForEvent through', async () => {
    registerFakeFlow({});
    expect(await runInstance('plain')).toEqual(['real first', 'real second', 'event']);
  });

  test('mocks a step result and a step error by name, with or without a retry config', async () => {
    const binding = {};
    registerFakeFlow(binding);
    const handle = introspectWorkflowInstance(binding, 'mocked');
    await handle.modify(async (modifier) => {
      await modifier.mockStepResult({ name: 'first' }, 'mocked first');
      await modifier.mockStepError({ name: 'second' }, new Error('mocked second'));
    });
    expect(await rejectionOf(runInstance('mocked'))).toHaveProperty('message', 'mocked second');
    await handle.modify((modifier) => modifier.mockStepError({ name: 'second' }, new Error('x')));
    await handle.dispose();
    expect(await runInstance('mocked')).toEqual(['real first', 'real second', 'event']);
  });

  test('disables every sleep, or only the ones named', async () => {
    const binding = {};
    registerFakeFlow(binding);
    const slept: string[] = [];
    const stepOf = (id: string) =>
      new InstrumentedStepFlow().run({ instanceId: id }, fakeStep(slept));
    const all = introspectWorkflowInstance(binding, 'all');
    await all.modify((modifier) => modifier.disableSleeps());
    const allSteps = await stepOf('all');
    await allSteps.sleep('nap', '1 day');
    await allSteps.sleepUntil('later', 1);
    expect(slept).toEqual([]);

    const named = introspectWorkflowInstance(binding, 'named');
    await named.modify((modifier) => modifier.disableSleeps([{ name: 'nap' }]));
    const namedSteps = await stepOf('named');
    await namedSteps.sleep('nap', '1 day');
    await namedSteps.sleep('other', '1 day');
    expect(slept).toEqual(['other']);
  });

  test('a handle for the binding applies to every instance, and an instance handle wins', async () => {
    const binding = {};
    registerFakeFlow(binding);
    const every = introspectWorkflow(binding);
    await every.modify((modifier) => modifier.mockStepResult({ name: 'first' }, 'class-wide'));
    expect(await firstResult('one')).toBe('class-wide');
    expect(await firstResult('two')).toBe('class-wide');
    expect(every.get().map((instance) => instance.id)).toEqual(['one', 'two']);

    const own = introspectWorkflowInstance(binding, 'three');
    await own.modify((modifier) => modifier.mockStepResult({ name: 'first' }, 'instance-only'));
    expect(await firstResult('three')).toBe('instance-only');
    expect(await firstResult('four')).toBe('class-wide');

    await every.dispose();
    expect(await firstResult('four')).toBe('real first');
    expect(await firstResult('three')).toBe('instance-only');
    await own[Symbol.asyncDispose]();
  });

  test('a binding named __proto__ is registered and resolved by name', async () => {
    const protoBinding = {};
    // The generated entry writes the pairs as source, so they go through source here as well.
    const written: [string, string][] = JSON.parse(JSON.stringify([['__proto__', 'FakeFlow']]));
    registerWorkflowBindings(Object.fromEntries([['__proto__', protoBinding]]), written);
    const handle = introspectWorkflow(protoBinding);
    await handle.modify((modifier) => modifier.mockStepResult({ name: 'first' }, 'proto'));
    const Flow = instrumentWorkflowClass(
      FakeFlow,
      'FakeFlow',
      '__proto__',
    ) as new () => FlowInstance;
    const result = await new Flow().run({ instanceId: 'proto-one' }, fakeStep());
    expect(result[0]).toBe('proto');
    await handle.dispose();
  });

  test('two bindings that run one class keep their changes and instances apart', async () => {
    const first = {};
    const second = {};
    registerWorkflowBindings({ A: first, B: second }, [
      ['A', 'FakeFlow'],
      ['B', 'FakeFlow'],
    ]);
    const FlowA = instrumentWorkflowClass(FakeFlow, 'FakeFlow', 'A') as new () => FlowInstance;
    const FlowB = instrumentWorkflowClass(FakeFlow, 'FakeFlow', 'B') as new () => FlowInstance;
    const handleA = introspectWorkflow(first);
    await handleA.modify((modifier) => modifier.mockStepResult({ name: 'first' }, 'only A'));
    const resultA = await new FlowA().run({ instanceId: 'a-one' }, fakeStep());
    const resultB = await new FlowB().run({ instanceId: 'b-one' }, fakeStep());
    expect(resultA[0]).toBe('only A');
    expect(resultB[0]).toBe('real first');
    expect(handleA.get().map((instance) => instance.id)).toEqual(['a-one']);
    const handleB = introspectWorkflow(second);
    expect(handleB.get()).toEqual([]);
    await new FlowB().run({ instanceId: 'b-two' }, fakeStep());
    expect(handleB.get().map((instance) => instance.id)).toEqual(['b-two']);
    await handleA.dispose();
    await handleB.dispose();
  });

  test('modify fails once the handle is disposed', async () => {
    const binding = {};
    registerFakeFlow(binding);
    const handle = introspectWorkflow(binding);
    await handle.dispose();
    expect(await rejectionOf(handle.modify(() => undefined))).toBeInstanceOf(Error);
  });

  test('a class the suite does not export fails and names it', () => {
    expect(() => instrumentWorkflowClass(undefined, 'Missing', 'FLOW')).toThrow('Missing');
  });

  test('a binding that is not registered fails', () => {
    registerFakeFlow({});
    expect(() => introspectWorkflow({})).toThrow('workflows option');
  });

  test('accepts the binding name as well as the binding', async () => {
    const binding = {};
    registerFakeFlow(binding);
    const handle = introspectWorkflow('FLOW');
    await handle.modify((modifier) => modifier.mockStepResult({ name: 'first' }, 'by name'));
    expect(await firstResult('named-binding')).toBe('by name');
    await handle.dispose();
  });
});

describe('waitForStatus', () => {
  test('waits through an unknown instance and other statuses until it has the status', async () => {
    const { appear, binding } = fakeBinding(['queued', 'running', 'complete']);
    registerFakeFlow(binding);
    const handle = introspectWorkflowInstance(binding, 'waits');
    const waiting = handle.waitForStatus('complete');
    appear();
    await waiting;
    await handle.dispose();
  });

  test('rejects when the instance reaches a final status that is not the one waited for', async () => {
    for (const reached of ['errored', 'terminated']) {
      const { appear, binding } = fakeBinding(['running', reached]);
      appear();
      registerFakeFlow(binding);
      const handle = introspectWorkflowInstance(binding, 'ends');
      const failure = (await rejectionOf(handle.waitForStatus('complete'))) as Error & {
        status: string;
      };
      expect(failure.status).toBe(reached);
      expect(failure.message).toContain(reached);
      await handle.dispose();
    }
  });

  test('resolves for a final status it waits for, and rejects for another after complete', async () => {
    const reachedErrored = fakeBinding(['errored']);
    reachedErrored.appear();
    registerFakeFlow(reachedErrored.binding);
    await introspectWorkflowInstance(reachedErrored.binding, 'e').waitForStatus('errored');

    const reachedComplete = fakeBinding(['complete']);
    reachedComplete.appear();
    registerFakeFlow(reachedComplete.binding);
    const failure = await rejectionOf(
      introspectWorkflowInstance(reachedComplete.binding, 'c').waitForStatus('errored'),
    );
    expect(failure).toHaveProperty('status', 'complete');
  });

  test('rethrows a failure that is not a missing instance', async () => {
    const binding = {
      get: async () => {
        throw new Error('engine unavailable');
      },
    };
    registerFakeFlow(binding);
    expect(
      await rejectionOf(introspectWorkflowInstance(binding, 'x').waitForStatus('complete')),
    ).toHaveProperty('message', 'engine unavailable');
  });
});

test('applyD1Migrations applies what it was given, though the caller changes the list meanwhile', async () => {
  const { database, ran } = recordingDatabase([]);
  const given = [{ name: '0001.sql', queries: ['create table a (x)'] }];
  const applying = applyD1Migrations(database, given);
  given.push({ name: '0002.sql', queries: ['create table b (x)'] });
  given[0]?.queries.push('create table c (x)');
  expect(await applying).toEqual(['0001.sql']);
  expect(ran).toContain('create table a (x)');
  expect(ran).not.toContain('create table b (x)');
  expect(ran).not.toContain('create table c (x)');
});

test('applyD1Migrations refuses a table name that is not a plain identifier', async () => {
  const { database, ran } = recordingDatabase([]);
  expect(await rejectionOf(applyD1Migrations(database, [], 'x; drop table y'))).toBeInstanceOf(
    Error,
  );
  expect(ran).toEqual([]);
});
