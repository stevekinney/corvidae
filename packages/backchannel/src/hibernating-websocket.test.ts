import { awakeTurns } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import { LIVE_FEED_PING } from './client/live-feed-wire.ts';
import { createTestLiveFeed, createTestSocket, frames } from './live-feed.test-support.ts';

const command = (value: string, id = 9) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'probe.command', params: { value } });

describe('accept', () => {
  it('tags the socket, keeps the session reference and registers the ping pair', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open('a', ['session:a']);

    expect(socket.accepted).toBe(true);
    expect(socket.tags).toEqual(['backchannel', 'session:a']);
    expect(socket.deserializeAttachment()).toEqual({
      backchannel: 1,
      session: { id: 'a' },
      subscriptions: [],
    });
  });

  it('closes a session that ended between authentication and accept', async () => {
    const live = createTestLiveFeed();
    live.sessions.set('a', { allowed: false, scopes: [] });
    const socket = await live.open('a');

    expect(socket.accepted).toBe(false);
    expect(socket.closedWith).toBe(1008);
  });

  it('refuses another origin, reserved tags and more than nine tags', async () => {
    const live = createTestLiveFeed();
    const socket = createTestSocket();
    const crossSite = new Request('https://feed.test/live', {
      headers: { upgrade: 'websocket', origin: 'https://elsewhere.test' },
    });

    expect(await live.feed.accept(crossSite, socket, { session: { id: 'a' } })).toBe(false);
    expect(live.sockets).toEqual([]);
    for (const tags of [
      ['backchannel'],
      ['backchannel:x'],
      [''],
      ['x'.repeat(257)],
      Array.from({ length: 10 }, (_, index) => String(index)),
    ]) {
      let failure: unknown;
      await live.open('a', tags).catch((error: unknown) => {
        failure = error;
      });
      expect(failure).toBeInstanceOf(RangeError);
    }
  });
});

describe('delivery', () => {
  it('acknowledges, replays, says it caught up and follows each publish once', async () => {
    const live = createTestLiveFeed();
    live.append(1);
    const socket = await live.open();
    await live.subscribe(socket);
    live.append(2);
    await live.feed.publish();
    await live.feed.publish();

    expect((socket.sent[0]?.['result'] as { cursor: string }).cursor).toBe('-1');
    expect(frames(socket)).toEqual([1, 'caught-up:1', 2]);
  });

  it('names a cursor a client can store and reconnect with at once', async () => {
    const live = createTestLiveFeed({ retention: { maxRows: 1 } });
    live.append(1);
    live.append(2);
    const fresh = await live.open();
    await live.subscribe(fresh);
    const stale = await live.open();
    await live.subscribe(stale, { feed: 'jobs', fromCursor: '0' });

    expect((fresh.sent[0]?.['result'] as { cursor: string }).cursor).toBe('1');
    expect((stale.sent[0]?.['result'] as { cursor: string }).cursor).toBe('0');
    expect(frames(fresh)).toEqual([2, 'caught-up:2']);
    expect(frames(stale)).toEqual(['reload:2', 'caught-up:2']);
  });

  it('sends nothing before the write is durable, and nothing written during the wait', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    await live.subscribe(socket);
    live.append(1);
    const held = Promise.withResolvers<void>();
    live.storage.gate.held = held;
    const published = live.feed.publish();
    await awakeTurns(5);
    expect(frames(socket)).toEqual(['caught-up:-1']);

    // Another request's write, whose durability nothing has waited for.
    live.append(2);
    live.storage.gate.held = undefined;
    held.resolve();
    await published;

    expect(frames(socket)).toEqual(['caught-up:-1', 1]);
    await live.feed.publish();
    expect(frames(socket)).toEqual(['caught-up:-1', 1, 2]);
  });

  it('sends a write whose handler threw at the next publish', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    await live.subscribe(socket);
    live.append(1);
    live.append(2);
    await live.feed.publish();

    expect(frames(socket)).toEqual(['caught-up:-1', 1, 2]);
  });

  it('keeps the other subscriptions when one is denied on a later publish', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    await live.subscribe(socket, { feed: 'jobs' }, 1);
    await live.subscribe(socket, { feed: 'mail' }, 2);
    live.denied.add('mail');
    live.append(1, 'mail');
    live.append(1);
    await live.feed.publish();
    await live.feed.publish();

    expect(frames(socket)).toEqual(['caught-up:-1', 'caught-up:-1', 1, 'terminated:Forbidden']);
    expect(socket.readyState).toBe(1);
  });
});

describe('a session that ends', () => {
  it('gets nothing from the next publish, without closeByTag', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open('a');
    await live.subscribe(socket);
    live.sessions.set('a', { allowed: false, scopes: [] });
    live.append(1);
    await live.feed.publish();

    expect(frames(socket)).toEqual(['caught-up:-1']);
    expect(socket.closedWith).toBe(1008);
  });

  it('has no command run by a frame that arrives after the close', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open('a', ['session:a']);
    await live.feed.message(socket, command('before'));
    live.feed.closeByTag('session:a');
    await live.feed.message(socket, command('after'));

    expect(live.commands).toEqual(['before']);
  });

  it('has no command run once it has expired', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open('a');
    live.sessions.set('a', { allowed: false, scopes: [] });
    await live.feed.message(socket, command('late'));

    expect(live.commands).toEqual([]);
    expect(socket.closedWith).toBe(1008);
  });

  it('gets nothing the package still holds when it is closed during a publish', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open('a', ['session:a']);
    const other = await live.open('b', ['session:b']);
    await live.subscribe(socket);
    await live.subscribe(other);
    live.append(1);
    const held = Promise.withResolvers<void>();
    live.storage.gate.held = held;
    const published = live.feed.publish();
    live.feed.closeByTag('session:a');
    live.storage.gate.held = undefined;
    held.resolve();
    await published;

    expect(frames(socket)).toEqual(['caught-up:-1']);
    expect(frames(other)).toEqual(['caught-up:-1', 1]);
  });
});

describe('sockets that are not the feed’s', () => {
  it('are left alone', async () => {
    const live = createTestLiveFeed();
    const own = createTestSocket();
    live.context.acceptWebSocket(own, ['session:a']);

    expect(await live.feed.message(own, command('mine'))).toBe(false);
    expect(live.feed.close(own, 1000)).toBe(false);
    live.feed.closeByTag('session:a');
    await live.feed.publish();
    expect(own.sent).toEqual([]);
    expect(own.readyState).toBe(1);
    expect(() => live.feed.closeByTag('backchannel')).toThrow(RangeError);
  });
});

describe('frames', () => {
  it('answers a ping that reaches the object', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    await live.feed.message(socket, LIVE_FEED_PING);

    expect(socket.sent).toEqual([{ jsonrpc: '2.0', method: 'backchannel.pong' }]);
  });

  it('closes a socket whose attachment this version cannot read', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    socket.serializeAttachment({ backchannel: 2 });
    await live.feed.publish();

    expect(socket.closedWith).toBe(1012);
  });

  it('refuses a subscription that does not fit and keeps the others', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    await live.subscribe(socket, { feed: 'jobs' }, 1);
    await live.subscribe(socket, { feed: 'x'.repeat(16_384) }, 2);
    live.append(1);
    await live.feed.publish();

    expect(socket.sent.find((frame) => frame['id'] === 2)?.['error']).toBeDefined();
    expect(frames(socket)).toEqual(['caught-up:-1', 1]);
  });

  it('stops a subscription on unsubscribe', async () => {
    const live = createTestLiveFeed();
    const socket = await live.open();
    const subscriptionId = await live.subscribe(socket);
    await live.feed.message(
      socket,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'weft.workflows.unsubscribe',
        params: { subscriptionId },
      }),
    );
    live.append(1);
    await live.feed.publish();

    expect(frames(socket)).toEqual(['caught-up:-1', 'terminated:undefined']);
  });
});
