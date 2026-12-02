import { expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';
import { quietFor } from '@lostgradient/testing/wait-until';

import {
  evictDurableObject,
  instrumentDurableObjectClass,
  proxyIntoDurableObject,
  runInDurableObject,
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
