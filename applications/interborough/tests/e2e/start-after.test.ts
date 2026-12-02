import { expect, test } from 'bun:test';

import { createHostStartupQueue, startAfter } from './start-after.ts';

test('does not start a dependent fixture until its host construction resolves', async () => {
  let resolveHost: (() => void) | undefined;
  const hostConstructed = new Promise<void>((resolve) => {
    resolveHost = resolve;
  });
  let started = false;

  const dependent = startAfter(hostConstructed, async () => {
    started = true;
    return 'showcase';
  });

  await Promise.resolve();
  expect(started).toBe(false);

  resolveHost?.();
  await expect(dependent).resolves.toBe('showcase');
  expect(started).toBe(true);
});

test('does not start a dependent fixture when host construction fails', async () => {
  let started = false;

  const dependent = startAfter(Promise.reject(new Error('main host failed')), async () => {
    started = true;
    return 'showcase';
  });

  await expect(dependent).rejects.toThrow('main host failed');
  expect(started).toBe(false);
});

test('serializes multiple host constructions and continues after a failure', async () => {
  const startHost = createHostStartupQueue();
  let releaseFirst: (() => void) | undefined;
  const firstStarted = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const calls: string[] = [];

  const first = startHost(async () => {
    calls.push('first');
    await firstStarted;
    throw new Error('first failed');
  });
  const second = startHost(async () => {
    calls.push('second');
    return 'second host';
  });

  await Promise.resolve();
  expect(calls).toEqual(['first']);

  releaseFirst?.();
  await expect(first).rejects.toThrow('first failed');
  await expect(second).resolves.toBe('second host');
  expect(calls).toEqual(['first', 'second']);
});
