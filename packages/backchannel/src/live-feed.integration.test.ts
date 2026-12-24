import { quietFor } from '@lostgradient/testing/wait-until';
import { withWorker } from '@lostgradient/workerd-testing';
import { describe, expect, it } from 'bun:test';

import { LIVE_FEED_PING, LIVE_FEED_PONG } from './client/live-feed-wire.ts';

const options = {
  entry: new URL('./live-feed-workerd-fixture.test-support.ts', import.meta.url).pathname,
  durableObjects: { FEED: { className: 'Feed', useSQLite: true } },
};

type Bindings = Parameters<Parameters<typeof withWorker>[1]>[0];

/** A client socket, with the frames it received and a way to wait for the next ones. */
async function open({ dispatchFetch }: Bindings, session = 'a') {
  const response = await dispatchFetch(`https://feed.test/live?session=${session}`, {
    headers: { upgrade: 'websocket' },
  });
  const socket = response.webSocket!;
  const received: string[] = [];
  const waiting = new Set<() => void>();
  const state: { closed?: number } = {};
  socket.addEventListener('message', ({ data }) => {
    received.push(typeof data === 'string' ? data : '');
    for (const wake of waiting) wake();
  });
  socket.addEventListener('close', ({ code }) => {
    state.closed = code;
    for (const wake of waiting) wake();
  });
  socket.accept();
  const next = () => new Promise<void>((resolve) => waiting.add(resolve));
  return {
    socket,
    received,
    state,
    async until(count: number) {
      while (received.length < count) await next();
    },
    async closed() {
      while (state.closed === undefined) await next();
      return state.closed;
    },
    subscribe(input: Record<string, unknown> = { feed: 'jobs' }, id = 1) {
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'probe.follow', params: input }));
    },
    /** The delivered sequences, in order. */
    sequences: () =>
      received.flatMap((frame) => {
        const { method, params } = JSON.parse(frame) as {
          method?: string;
          params?: { envelope?: { sequence: number } };
        };
        return method === 'weft.events.deliver' ? [params?.envelope?.sequence] : [];
      }),
  };
}

async function append({ dispatchFetch }: Bindings, sequence: number, flags = '') {
  const response = await dispatchFetch(`https://feed.test/append?sequence=${sequence}${flags}`);
  return (await response.json()) as { head: number; jobs: number };
}

const count = (bindings: Bindings, line: string) =>
  bindings.logs().filter(({ message }) => message === line).length;

describe('the live feed in workerd', () => {
  it('keeps its sockets and subscriptions through an eviction', async () => {
    await withWorker(options, async (bindings) => {
      const client = await open(bindings);
      client.subscribe();
      // The acknowledgement and the replay-complete notification.
      await client.until(2);

      await bindings.evictDurableObject('FEED', { name: 'feed' });
      await append(bindings, 1);
      await client.until(3);

      expect(client.sequences()).toEqual([1]);
      expect(client.state.closed).toBeUndefined();
      expect(count(bindings, 'feed constructed')).toBe(2);
    });
  });

  it('runs no handler for an idle socket, pings included', async () => {
    await withWorker(options, async (bindings) => {
      const client = await open(bindings);
      client.subscribe();
      await client.until(2);
      await bindings.evictDurableObject('FEED', { name: 'feed' });
      const constructions = count(bindings, 'feed constructed');
      const messages = count(bindings, 'feed message');

      // An idle minute is the observation the criterion names, so it is a real one.
      client.socket.send(LIVE_FEED_PING);
      await quietFor(60_000);
      client.socket.send(LIVE_FEED_PING);
      await client.until(4);

      expect(client.received.slice(2)).toEqual([LIVE_FEED_PONG, LIVE_FEED_PONG]);
      expect(count(bindings, 'feed constructed')).toBe(constructions);
      expect(count(bindings, 'feed message')).toBe(messages);
    });
  });

  it('leaves no row and sends nothing when the transaction rolls back', async () => {
    await withWorker(options, async (bindings) => {
      const client = await open(bindings);
      client.subscribe();
      await client.until(2);

      expect(await append(bindings, 1, '&fail')).toEqual({ head: -1, jobs: 0 });
      expect(await append(bindings, 2)).toEqual({ head: 2, jobs: 1 });
      await client.until(3);

      expect(client.sequences()).toEqual([2]);
    });
  });

  it('sends a write nobody published with the next publish', async () => {
    await withWorker(options, async (bindings) => {
      const client = await open(bindings);
      client.subscribe();
      await client.until(2);

      await append(bindings, 1, '&silent');
      await append(bindings, 2);
      await client.until(4);

      expect(client.sequences()).toEqual([1, 2]);
    });
  });

  it('closes one session’s sockets by tag and leaves the same person’s others', async () => {
    await withWorker(options, async (bindings) => {
      const laptop = await open(bindings, 'laptop');
      const phone = await open(bindings, 'phone');
      for (const client of [laptop, phone]) {
        client.subscribe();
        await client.until(2);
      }
      await bindings.evictDurableObject('FEED', { name: 'feed' });

      await bindings.dispatchFetch('https://feed.test/close?session=laptop');
      expect(await laptop.closed()).toBe(1008);
      await append(bindings, 1);
      await phone.until(3);

      expect(phone.sequences()).toEqual([1]);
      expect(phone.state.closed).toBeUndefined();
      expect(laptop.sequences()).toEqual([]);
    });
  });

  it('refuses a subscription the runtime will not keep, and keeps the others', async () => {
    await withWorker(options, async (bindings) => {
      const client = await open(bindings);
      client.subscribe();
      await client.until(2);
      // Under 16,384 characters and over 16,384 bytes as the runtime stores them.
      client.subscribe({ feed: '漢'.repeat(9_000) }, 2);
      await client.until(3);
      await append(bindings, 1);
      await client.until(4);

      expect(JSON.parse(client.received[2]!)).toMatchObject({ id: 2, error: {} });
      expect(client.sequences()).toEqual([1]);
    });
  });
});
