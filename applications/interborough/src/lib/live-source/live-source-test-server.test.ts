import { afterEach, expect, spyOn, test } from 'bun:test';

import { startLiveSourceTestServer } from './live-source-test-server.test-support.ts';

const spies: { mockRestore(): void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test('a stopped server leaves no timer of its engine running into later tests', async () => {
  const running = new Set<unknown>();
  const start = globalThis.setInterval;
  const clear = globalThis.clearInterval;
  spies.push(
    spyOn(globalThis, 'setInterval').mockImplementation(((
      ...parameters: Parameters<typeof start>
    ) => {
      const timer = start(...parameters);
      running.add(timer);
      return timer;
    }) as typeof start),
    spyOn(globalThis, 'clearInterval').mockImplementation(((timer: Parameters<typeof clear>[0]) => {
      running.delete(timer);
      clear(timer);
    }) as typeof clear),
  );

  const server = await startLiveSourceTestServer();
  expect(running.size).toBeGreaterThan(0);
  await server.stop();

  expect(running.size).toBe(0);
});
