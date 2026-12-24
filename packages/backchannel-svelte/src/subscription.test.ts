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

/** A transport that delivers `2`, then asks for a reload that continues from the lower `1`. */
function reloadingHost(cursors: (string | undefined)[]) {
  return createCatalogHost({
    scope: 'a',
    cache: new QueryClient(),
    transport: async () => null,
    subscription: async function* (_name, _input, options) {
      cursors.push(options?.lastEventId);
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
    (cursor) => seen.push({ reload: cursor }),
  );

  await subscription.connect();
  await subscription.connect();

  expect(seen.slice(0, 3)).toEqual(['before', { reload: '1' }, 'after']);
  expect(cursors[1]).toBe('2');
});

it('fails rather than staying silently stale when nothing handles a reload', async () => {
  const subscription = createSubscription(reloadingHost([]), 'events', {}, () => {});

  await expect(subscription.connect()).rejects.toThrow('reload');
});
