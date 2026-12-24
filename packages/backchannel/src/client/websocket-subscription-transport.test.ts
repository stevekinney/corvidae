import { rejectionOf } from '@lostgradient/testing';
import { describe, expect, it } from 'bun:test';

import { CatalogClientError } from './catalog-client.ts';
import { LIVE_FEED_METHODS, LIVE_FEED_PING, LIVE_FEED_PONG } from './live-feed-wire.ts';
import type { SubscriptionMessage, SubscriptionTransport } from './subscription-client.ts';
import {
  webSocketSubscriptionTransport,
  type LiveFeedSocket,
  type WebSocketSubscriptionOptions,
} from './websocket-subscription-transport.ts';

type Frame = { id?: number; method: string; params?: Record<string, unknown> };

/** A socket the test drives, with the frames the client wrote to it. */
function fakeSocket() {
  const sent: Frame[] = [];
  const written = new Set<() => void>();
  const socket: LiveFeedSocket & {
    sent: Frame[];
    pings: number;
    closed: boolean;
    open(): void;
    receive(value: unknown): void;
    drop(code?: number): void;
    next(method: string, from?: number): Promise<Frame>;
    acknowledge(subscriptionId: string, cursor?: string): Promise<void>;
    event(subscriptionId: string, sequence: number): void;
    notify(method: string, params: Record<string, unknown>): void;
  } = {
    sent,
    pings: 0,
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) {
      if (data === LIVE_FEED_PING) socket.pings += 1;
      else sent.push(JSON.parse(data) as Frame);
      for (const wake of written) wake();
    },
    close() {
      socket.closed = true;
    },
    open: () => socket.onopen?.(),
    receive(value) {
      socket.onmessage?.({ data: typeof value === 'string' ? value : JSON.stringify(value) });
    },
    drop: (code = 1006) => socket.onclose?.({ code }),
    async next(method, from = 0) {
      for (;;) {
        const found = sent.slice(from).find((frame) => frame.method === method);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => written.add(resolve));
      }
    },
    async acknowledge(subscriptionId, cursor) {
      const request = await socket.next('probe.follow');
      socket.receive({ jsonrpc: '2.0', id: request.id, result: { subscriptionId, cursor } });
    },
    event(subscriptionId, sequence) {
      socket.notify('weft.events.deliver', {
        subscriptionId,
        envelope: { kind: 'job', cursor: String(sequence), sequence },
      });
    },
    notify(method, params) {
      socket.receive({ jsonrpc: '2.0', method, params });
    },
  };
  return socket;
}

/** A client whose sockets and timers the test controls. */
function client(overrides: Partial<WebSocketSubscriptionOptions> = {}) {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const opened = new Set<() => void>();
  const timers: { run(): void; milliseconds: number; cancelled: boolean }[] = [];
  const scheduled = new Set<() => void>();
  const transport = webSocketSubscriptionTransport({
    url: 'wss://app.example.test/live',
    openSocket: () => {
      const socket = fakeSocket();
      sockets.push(socket);
      for (const wake of opened) wake();
      return socket;
    },
    random: () => 0.5,
    schedule: (run, milliseconds) => {
      const timer = { run, milliseconds, cancelled: false };
      timers.push(timer);
      for (const wake of scheduled) wake();
      return () => {
        timer.cancelled = true;
      };
    },
    ...overrides,
  });
  return {
    transport,
    sockets,
    timers,
    async socket(index: number) {
      while (sockets[index] === undefined) {
        await new Promise<void>((resolve) => opened.add(resolve));
      }
      return sockets[index];
    },
    /** Waits for the next live timer of this length and fires it. */
    async fire(matching: (milliseconds: number) => boolean) {
      for (;;) {
        const timer = timers.find((entry) => !entry.cancelled && matching(entry.milliseconds));
        if (timer !== undefined) {
          timer.cancelled = true;
          timer.run();
          return timer.milliseconds;
        }
        await new Promise<void>((resolve) => scheduled.add(resolve));
      }
    },
  };
}

const isBackoff = (milliseconds: number) => milliseconds < 10_000;
const isOpenTimeout = (milliseconds: number) => milliseconds === 10_000;
const isPing = (milliseconds: number) => milliseconds === 30_000;
const isSteady = (milliseconds: number) => milliseconds === 60_000;

/** Reads a subscription in the background so the test can drive the socket. */
function read(
  transport: SubscriptionTransport,
  input: unknown = { feed: 'jobs' },
  options: { lastEventId?: string } = {},
) {
  const controller = new AbortController();
  const seen: SubscriptionMessage<unknown>[] = [];
  const waiting = new Set<() => void>();
  const done = (async () => {
    for await (const message of transport('probe.follow', input, {
      ...options,
      signal: controller.signal,
    })) {
      seen.push(message);
      for (const wake of waiting) wake();
    }
  })();
  return {
    seen,
    done,
    controller,
    labels: () =>
      seen.map((message) =>
        message.type === 'replay-complete'
          ? `caught-up:${message.cursor}`
          : message.type === 'reload'
            ? `reload:${message.id}`
            : Number(message.id),
      ),
    async until(count: number) {
      while (seen.length < count) await new Promise<void>((resolve) => waiting.add(resolve));
    },
  };
}

describe('over the socket', () => {
  it('yields events, one replay-complete and reloads, then resumes from the last of them', async () => {
    const run = client();
    const reading = read(run.transport);
    const first = await run.socket(0);
    first.open();
    await first.acknowledge('sub_1', '-1');
    first.event('sub_1', 1);
    first.notify(LIVE_FEED_METHODS.REPLAY_COMPLETE, { subscriptionId: 'sub_1', cursor: '1' });
    first.notify(LIVE_FEED_METHODS.RELOAD, { subscriptionId: 'sub_1', cursor: '9' });
    await reading.until(3);
    first.drop();
    await run.fire(isBackoff);
    const second = await run.socket(1);
    second.open();
    const request = await second.next('probe.follow');
    second.receive({ jsonrpc: '2.0', id: request.id, result: { subscriptionId: 'sub_2' } });
    second.notify(LIVE_FEED_METHODS.REPLAY_COMPLETE, { subscriptionId: 'sub_2', cursor: '9' });
    second.event('sub_2', 10);
    await reading.until(4);

    expect(reading.labels()).toEqual([1, 'caught-up:1', 'reload:9', 10]);
    expect(request.params).toEqual({ feed: 'jobs', fromCursor: '9' });
    reading.controller.abort();
    await reading.done;
  });

  it('resumes from the acknowledged cursor when nothing arrived', async () => {
    const run = client();
    const reading = read(run.transport);
    const first = await run.socket(0);
    first.open();
    await first.acknowledge('sub_1', '41');
    first.drop();
    await run.fire(isBackoff);
    const second = await run.socket(1);
    second.open();

    const request = await second.next('probe.follow');
    expect(request.params).toEqual({ feed: 'jobs', fromCursor: '41' });
    reading.controller.abort();
    await reading.done;
  });

  it('sends the input it was called with, and the caller’s cursor', async () => {
    const run = client();
    const input = { feed: 'jobs' };
    const reading = read(run.transport, input, { lastEventId: '3' });
    input.feed = 'other';
    const socket = await run.socket(0);
    socket.open();

    const request = await socket.next('probe.follow');
    expect(request.params).toEqual({ feed: 'jobs', fromCursor: '3' });
    reading.controller.abort();
    await reading.done;
  });

  it('shares one socket, unsubscribes what stops and closes it with the last', async () => {
    const run = client();
    const one = read(run.transport);
    const two = read(run.transport);
    const socket = await run.socket(0);
    socket.open();
    const first = await socket.next('probe.follow');
    const secondAt = socket.sent.indexOf(first) + 1;
    const second = await socket.next('probe.follow', secondAt);
    socket.receive({ jsonrpc: '2.0', id: first.id, result: { subscriptionId: 'sub_1' } });
    socket.receive({ jsonrpc: '2.0', id: second.id, result: { subscriptionId: 'sub_2' } });
    one.controller.abort();
    await one.done;

    const unsubscribed = await socket.next('weft.workflows.unsubscribe');
    expect(unsubscribed.params).toEqual({ subscriptionId: 'sub_1' });
    expect(socket.closed).toBe(false);
    two.controller.abort();
    await two.done;
    expect(socket.closed).toBe(true);
    expect(run.sockets).toHaveLength(1);
  });

  it('waits longer each time a socket closes just after acknowledging, until it stays up', async () => {
    const run = client({ backoff: { initialMilliseconds: 100 } });
    const reading = read(run.transport);
    const waits: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const socket = await run.socket(index);
      socket.open();
      await socket.acknowledge(`sub_${index}`, '7');
      socket.notify(LIVE_FEED_METHODS.REPLAY_COMPLETE, {
        subscriptionId: `sub_${index}`,
        cursor: '7',
      });
      socket.drop();
      waits.push(await run.fire(isBackoff));
    }
    // A quiet feed sends no event, so staying connected is what shows it is healthy.
    const steady = await run.socket(3);
    steady.open();
    await steady.acknowledge('sub_3', '7');
    await run.fire(isSteady);
    steady.drop();
    waits.push(await run.fire(isBackoff));

    expect(waits).toEqual([50, 100, 200, 50]);
    reading.controller.abort();
    await reading.done;
  });

  it('waits longer, with jitter, after each failure and starts again after an event', async () => {
    const run = client({ backoff: { initialMilliseconds: 100, maxMilliseconds: 300 } });
    const reading = read(run.transport);
    const waits: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const failed = await run.socket(index);
      failed.drop();
      waits.push(await run.fire(isBackoff));
    }
    const socket = await run.socket(4);
    socket.open();
    await socket.acknowledge('sub_1', '-1');
    socket.event('sub_1', 1);
    await reading.until(1);
    socket.drop();
    waits.push(await run.fire(isBackoff));

    expect(waits).toEqual([50, 100, 150, 150, 50]);
    reading.controller.abort();
    await reading.done;
  });

  it('gives up on a socket that does not open, or stops answering pings', async () => {
    const run = client();
    const reading = read(run.transport);
    const first = await run.socket(0);
    await run.fire(isOpenTimeout);
    await run.fire(isBackoff);
    const second = await run.socket(1);
    second.open();
    await second.acknowledge('sub_1', '-1');
    await run.fire(isPing);
    second.receive(LIVE_FEED_PONG);
    await run.fire(isPing);
    expect(second.closed).toBe(false);
    await run.fire(isPing);
    await run.fire(isBackoff);

    expect(first.closed).toBe(true);
    expect(second.pings).toBe(2);
    expect(second.closed).toBe(true);
    await run.socket(2);
    reading.controller.abort();
    await reading.done;
  });

  it('ends when the server completes the feed, and throws what retrying cannot fix', async () => {
    const run = client();
    const completed = read(run.transport);
    const socket = await run.socket(0);
    socket.open();
    await socket.acknowledge('sub_1');
    socket.notify('weft.events.terminated', {
      subscriptionId: 'sub_1',
      reason: 'server-closed',
    });
    await completed.done;

    const refused = read(run.transport);
    const next = await run.socket(1);
    next.open();
    await next.acknowledge('sub_2');
    next.notify('weft.events.terminated', {
      subscriptionId: 'sub_2',
      reason: 'server-closed',
      fault: { code: 'Forbidden', message: 'no', data: {} },
    });

    expect(await rejectionOf(refused.done)).toBeInstanceOf(CatalogClientError);
  });

  it.each(['Unavailable', 'Timeout', 'RateLimited'])(
    'resumes a subscription ended by %s, waiting longer each time',
    async (code) => {
      const run = client({ backoff: { initialMilliseconds: 100 } });
      const reading = read(run.transport);
      const waits: number[] = [];
      for (let index = 0; index < 2; index += 1) {
        const socket = await run.socket(index);
        socket.open();
        await socket.acknowledge(`sub_${index}`, '7');
        socket.notify('weft.events.replay-complete', {
          subscriptionId: `sub_${index}`,
          cursor: '7',
        });
        socket.notify('weft.events.terminated', {
          subscriptionId: `sub_${index}`,
          reason: 'server-closed',
          fault: { code, message: 'later', data: {} },
        });
        waits.push(await run.fire(isBackoff));
      }
      // The server answers a subscribe it cannot serve with an error, not a termination.
      const refusing = await run.socket(2);
      refusing.open();
      const refused = await refusing.next('probe.follow');
      refusing.receive({
        jsonrpc: '2.0',
        id: refused.id,
        error: { code: -32099, message: 'later', data: { weftCode: code, retryable: true } },
      });
      waits.push(await run.fire(isBackoff));
      const last = await run.socket(3);
      last.open();

      const request = await last.next('probe.follow');
      expect(request.params).toEqual({ feed: 'jobs', fromCursor: '7' });
      expect(waits).toEqual([50, 100, 200]);
      reading.controller.abort();
      await reading.done;
    },
  );

  it('retries a refusal the server says to retry, and throws one it does not', async () => {
    const run = client();
    const reading = read(run.transport);
    const outcome = reading.done.then(
      () => 'ended',
      (error: unknown) => (error as CatalogClientError).message,
    );
    for (const [index, retryable] of [true, false].entries()) {
      const socket = await run.socket(index);
      socket.open();
      const request = await socket.next('probe.follow');
      socket.receive({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32099, message: `retryable ${retryable}`, data: { retryable } },
      });
      if (retryable) await run.fire(isBackoff);
    }

    expect(await outcome).toBe('retryable false');
  });
});

describe('when a socket cannot open', () => {
  it('reads the fallback from the same cursor, then tries the socket again', async () => {
    const asked: (string | undefined)[] = [];
    const run = client({
      async *fallback(_operation, _input, options) {
        asked.push(options?.lastEventId);
        yield { type: 'event', id: '5', data: {} };
        yield { type: 'replay-complete', cursor: '5' };
      },
    });
    const reading = read(run.transport, {}, { lastEventId: '4' });
    const refused = await run.socket(0);
    refused.drop();
    await reading.until(2);
    await run.fire(isBackoff);
    const socket = await run.socket(1);
    socket.open();
    const request = await socket.next('probe.follow');
    socket.receive({ jsonrpc: '2.0', id: request.id, result: { subscriptionId: 'sub_1' } });
    socket.notify(LIVE_FEED_METHODS.REPLAY_COMPLETE, { subscriptionId: 'sub_1', cursor: '5' });
    socket.event('sub_1', 6);
    await reading.until(3);

    expect(asked).toEqual(['4']);
    expect(request.params).toEqual({ fromCursor: '5' });
    expect(reading.labels()).toEqual([5, 'caught-up:5', 6]);
    reading.controller.abort();
    await reading.done;
  });

  it('reads the fallback when opening a socket throws', async () => {
    const run = client({
      openSocket: () => {
        throw new TypeError('blocked');
      },
      async *fallback() {
        yield { type: 'event', id: '5', data: {} };
      },
    });
    const reading = read(run.transport);
    await reading.until(1);

    expect(reading.labels()).toEqual([5]);
    reading.controller.abort();
    await reading.done;
  });

  it('waits longer each time the fallback ends after saying it is caught up', async () => {
    const run = client({
      backoff: { initialMilliseconds: 100 },
      async *fallback() {
        yield { type: 'replay-complete', cursor: '5' };
      },
    });
    const reading = read(run.transport);
    const waits: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const refused = await run.socket(index);
      refused.drop();
      waits.push(await run.fire(isBackoff));
    }

    expect(waits).toEqual([50, 100, 200]);
    reading.controller.abort();
    await reading.done;
  });

  it('throws what the fallback cannot recover from', async () => {
    const run = client({
      async *fallback() {
        throw new CatalogClientError('probe.follow', { code: 401, message: 'signed out' });
      },
    });
    const reading = read(run.transport);
    const outcome = reading.done.then(
      () => 'ended',
      (error: unknown) => (error as Error).message,
    );
    const refused = await run.socket(0);
    refused.drop();

    expect(await outcome).toBe('signed out');
  });
});
