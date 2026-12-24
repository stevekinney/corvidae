import { throwingRejectionOf } from '@lostgradient/testing';
import { QueryClient } from '@tanstack/svelte-query';
import { expect, it } from 'bun:test';
import { createCatalogHost, createSubscription } from './index.ts';

it('resumes from the last cursor, drops duplicates and releases its stream', async () => {
  const cursors: (string | undefined)[] = [];
  const inputs: unknown[] = [];
  let aborted = false;
  const host = createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
    subscription: async function* (_name, input, options) {
      inputs.push(input);
      cursors.push(options?.lastEventId);
      options?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      yield { type: 'event', id: '1', data: 'one' };
      yield { type: 'event', id: '2', data: 'two' };
    },
  });
  const events: unknown[] = [];
  const input = { topic: 'original' };
  const subscription = createSubscription(host, 'events', input, (event) => events.push(event));
  input.topic = 'changed';
  await subscription.connect();
  await subscription.connect();
  expect(cursors).toEqual([undefined, '2']);
  expect(inputs).toEqual([{ topic: 'original' }, { topic: 'original' }]);
  expect(events).toEqual(['one', 'two']);
  subscription.dispose();
  expect(aborted).toBe(true);
});

it('reports an unsupported subscription transport', () => {
  const host = createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
  });
  expect(() => createSubscription(host, 'events', {}, () => {})).toThrow('unsupported');
});

type ReloadOptions = Partial<
  Pick<Parameters<typeof createCatalogHost>[0], 'onReload' | 'onReloadError'>
>;

/** A transport that delivers `2`, then asks for a reload that continues from the lower `1`. */
function reloadingHost(cursors: (string | undefined)[], options: ReloadOptions = {}) {
  return createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
    reloadRetryDelay: () => 0,
    ...options,
    subscription: async function* (_name, _input, call) {
      cursors.push(call?.lastEventId);
      yield { type: 'event', id: '2', data: 'before' };
      yield { type: 'reload', id: '1' };
      yield { type: 'event', id: '2', data: 'after' };
    },
  });
}

it('hands a reload to the application and follows from its cursor', async () => {
  const cursors: (string | undefined)[] = [];
  const seen: unknown[] = [];
  const subscription = createSubscription(
    reloadingHost(cursors),
    'events',
    {},
    (event) => seen.push(event),
    (cursor) => {
      seen.push({ reload: cursor });
    },
  );

  await subscription.connect();
  await subscription.connect();

  expect(seen.slice(0, 3)).toEqual(['before', { reload: '1' }, 'after']);
  expect(cursors[1]).toBe('2');
});

it('holds events until the reload succeeds, retrying a failed one', async () => {
  const cursors: (string | undefined)[] = [];
  const seen: unknown[] = [];
  const failures: unknown[] = [];
  let attempts = 0;
  const subscription = createSubscription(
    reloadingHost(cursors, { onReloadError: (error) => failures.push(error) }),
    'events',
    {},
    (event) => seen.push(event),
    async (cursor) => {
      attempts += 1;
      seen.push(`attempt ${attempts} at ${cursor}`);
      await Promise.resolve();
      if (attempts === 1) throw new Error('read failed');
    },
  );

  await subscription.connect();

  expect(seen).toEqual(['before', 'attempt 1 at 1', 'attempt 2 at 1', 'after']);
  expect(failures).toHaveLength(1);
});

it('keeps the old cursor while a reload has not succeeded', async () => {
  const cursors: (string | undefined)[] = [];
  const reading = Promise.withResolvers<void>();
  const called = Promise.withResolvers<void>();
  const subscription = createSubscription(
    reloadingHost(cursors),
    'events',
    {},
    () => {},
    () => {
      called.resolve();
      return reading.promise;
    },
  );

  const first = subscription.connect();
  await called.promise;
  void subscription.connect();
  reading.resolve();
  await first;

  expect(cursors).toEqual([undefined, '2']);
});

it('subscribes again from the head of the snapshot the application read', async () => {
  const cursors: (string | undefined)[] = [];
  let reloads = 0;
  const host = createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
    subscription: async function* (_name, _input, call) {
      cursors.push(call?.lastEventId);
      if (call?.lastEventId === '7') {
        yield { type: 'event', id: '8', data: 'after' };
        return;
      }
      yield { type: 'reload', id: '5' };
      yield { type: 'event', id: '6', data: 'already in the snapshot' };
    },
  });
  const seen: unknown[] = [];

  await createSubscription(
    host,
    'events',
    {},
    (event) => seen.push(event),
    async () => {
      reloads += 1;
      return '7';
    },
  ).connect();

  expect(cursors).toEqual([undefined, '7']);
  expect(seen).toEqual(['after']);
  expect(reloads).toBe(1);
});

it('asks the host’s handler when the binding has none', async () => {
  const asked: unknown[] = [];
  const host = reloadingHost([], {
    onReload: (reload) => {
      asked.push(reload);
    },
  });

  await createSubscription(host, 'events', { topic: 'a' }, () => {}).connect();

  expect(asked).toEqual([{ operation: 'events', input: { topic: 'a' }, cursor: '1' }]);
});

it('resumes from where the replay ended', async () => {
  const cursors: (string | undefined)[] = [];
  const host = createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
    subscription: async function* (_name, _input, call) {
      cursors.push(call?.lastEventId);
      yield { type: 'replay-complete', cursor: '12' };
    },
  });
  const subscription = createSubscription(host, 'events', {}, () => {});

  await subscription.connect();
  await subscription.connect();

  expect(cursors).toEqual([undefined, '12']);
});

it('fails rather than staying silently stale when nothing handles a reload', async () => {
  const subscription = createSubscription(reloadingHost([]), 'events', {}, () => {});

  expect(await throwingRejectionOf(subscription.connect())).toThrow('reload');
});
