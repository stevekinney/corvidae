import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';

import { playRandomOrder } from './task-tracking-random.test-support.ts';

/** Refusals of late answers and lost races are the point here, and each is logged. */
let quiet: Array<ReturnType<typeof spyOn>>;
beforeAll(() => {
  quiet = [
    spyOn(console, 'error').mockImplementation(() => {}),
    spyOn(console, 'warn').mockImplementation(() => {}),
  ];
});
afterAll(() => {
  for (const spy of quiet) spy.mockRestore();
});

it('leaves nothing behind in random orders of two servers, and offers or ends every task', async () => {
  const events = new Set<string>();
  for (let seed = 0; seed < 250; seed++) {
    const log = await playRandomOrder(seed);
    for (const [, event] of log.matchAll(/^(\w+) on/gm)) events.add(event!);
  }
  expect([...events].toSorted()).toEqual([
    'answer',
    'cancel',
    'connect',
    'disconnect',
    'expire',
    'heartbeat',
    'poll',
    'start',
    'sweep',
  ]);
});
