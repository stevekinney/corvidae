/**
 * The reconnecting client against the hibernating server and the Server-Sent Events route, over a
 * network that drops, refuses sockets and loses frames in flight, in an order drawn from a seed.
 */

import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { sseSubscriptionTransport } from './client/sse-subscription-transport.ts';
import {
  webSocketSubscriptionTransport,
  type LiveFeedSocket,
} from './client/websocket-subscription-transport.ts';
import { createOperationHandler } from './handler/operation-handler.ts';
import { createTestLiveFeed, createTestSocket } from './live-feed.test-support.ts';

const SEED = 3438;

/** Mulberry32: a small generator whose sequence the seed fixes. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** One turn, for the client to get partway before the next thing happens to it. */
// load-proof: nothing waits on it; the run's order is the seed's, and every callback here is in process.
const interleave = () => new Promise<void>((resolve) => setImmediate(resolve));

/** One run: append events while the network misbehaves, then heal it and collect. */
async function run(seed: number) {
  const random = generator(seed);
  const live = createTestLiveFeed({ retention: { maxRows: 1_000 } });
  const handler = createOperationHandler({ operations: live.operations, host: {} });
  const network = { sockets: true, healed: false };
  const drops = new Set<() => void>();
  const used = { socket: 0, fallback: 0 };

  const openSocket = (): LiveFeedSocket => {
    let cut = false;
    // load-proof: the network double's own delivery, a turn late; nothing is asserted on the turn.
    const later = (deliver: () => void) =>
      setImmediate(() => {
        if (!cut) deliver();
      });
    const server = createTestSocket((message) =>
      later(() => client.onmessage?.({ data: message })),
    );
    const drop = () => {
      if (cut) return;
      cut = true;
      server.readyState = 3;
      drops.delete(drop);
      setImmediate(() => client.onclose?.({ code: 1006 }));
    };
    const client: LiveFeedSocket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (data) => later(() => void live.feed.message(server, data)),
      close: drop,
    };
    if (!network.sockets) {
      setImmediate(drop);
      return client;
    }
    drops.add(drop);
    live.sessions.set('a', { allowed: true, scopes: [] });
    void live.feed
      .accept(new Request('https://feed.test/live'), server, { session: { id: 'a' } })
      .then(() => later(() => client.onopen?.()));
    return client;
  };

  const sse = sseSubscriptionTransport({
    baseUrl: 'https://feed.test',
    fetch: async (input, init) => {
      const response = await handler(new Request(input, init));
      const reader = response.body!.getReader();
      // The route's stream, cut when the network drops.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const drop = () => {
            drops.delete(drop);
            void reader.cancel();
            controller.error(new TypeError('network'));
          };
          drops.add(drop);
          void (async () => {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done || !drops.has(drop)) return;
              controller.enqueue(chunk.value);
            }
          })();
        },
        cancel: () => reader.cancel(),
      });
      return new Response(body, { status: response.status, headers: response.headers });
    },
  });

  const transport = webSocketSubscriptionTransport({
    url: 'wss://feed.test/live',
    openSocket: () => {
      used.socket += 1;
      return openSocket();
    },
    fallback: (...call) => {
      used.fallback += 1;
      return sse(...call);
    },
    random,
    schedule: (callback, milliseconds) => {
      // Backoff only: nothing here is slow to open or silent long enough to matter.
      if (milliseconds >= 10_000) return () => {};
      const timer = setImmediate(callback);
      return () => clearImmediate(timer);
    },
    backoff: { initialMilliseconds: 1, maxMilliseconds: 8 },
  });

  const controller = new AbortController();
  const delivered: number[] = [];
  const reloads: string[] = [];
  let sequence = 0;
  const total = 60;
  const reading = (async () => {
    for await (const message of transport(
      'probe.follow',
      { feed: 'jobs' },
      { signal: controller.signal },
    )) {
      if (message.type === 'event') delivered.push(Number(message.id));
      if (message.type === 'reload') reloads.push(message.id);
      if (delivered.length === total) return;
    }
  })();

  while (sequence < total) {
    const roll = random();
    if (roll < 0.4) {
      live.append((sequence += 1));
      if (random() < 0.8) await live.feed.publish();
    } else if (roll < 0.5) {
      for (const drop of Array.from(drops)) drop();
    } else if (roll < 0.55) {
      network.sockets = !network.sockets;
    }
    // load-proof: a number of turns the seed draws, to vary where the client is; no wait ends here.
    for (let turns = Math.floor(random() * 4); turns > 0; turns -= 1) await interleave();
  }
  network.sockets = true;
  // Publishing again is how a write nobody published goes out.
  await waitUntil(async () => {
    await live.feed.publish();
    return delivered.length >= total;
  });
  await reading;
  controller.abort();
  return { delivered, reloads, used, total };
}

describe('a client resuming across transports', () => {
  it(`delivers every event once, in order (seed ${SEED})`, async () => {
    console.log(`live feed resume seed: ${SEED}`);
    for (let offset = 0; offset < 5; offset += 1) {
      const { delivered, reloads, used, total } = await run(SEED + offset);

      expect(delivered).toEqual(Array.from({ length: total }, (_value, index) => index + 1));
      expect(reloads).toEqual([]);
      // Both transports carried some of it, so the claim covers the change between them.
      expect(used.socket).toBeGreaterThan(1);
      expect(used.fallback).toBeGreaterThan(0);
    }
  });
});
