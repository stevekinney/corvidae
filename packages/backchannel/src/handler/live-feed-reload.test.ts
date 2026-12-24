import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { inProcessSubscriptionTransport } from '../client/in-process-transport.ts';
import {
  LIVE_FEED_METHODS,
  LIVE_FEED_PING,
  LIVE_FEED_PONG,
  SubscriptionCaughtUp,
  SubscriptionReload,
} from '../client/live-feed-wire.ts';
import { createOperationRegistry } from '../operation-catalog.ts';
import { defineOperation } from '../operation-registry.ts';
import { anonymousPrincipal } from '../principal.ts';
import {
  eventStreamRequest,
  readFrames,
  testEventSchema,
} from './operation-handler.test-support.ts';
import { createOperationHandler } from './operation-handler.ts';

function reloadingOperation(...elements: unknown[]) {
  return defineOperation({
    name: 'probe.reloading',
    kind: 'subscription',
    mcpExposable: false,
    summary: 'Yield the given elements',
    destructive: false,
    inputSchema: z.object({ fromCursor: z.string().optional() }),
    outputSchema: z.object({ subscriptionId: z.string(), cursor: z.string() }),
    eventSchema: testEventSchema,
    access: { kind: 'public' },
    transports: { http: true, jsonRpcHttp: false, jsonRpcWebSocket: true, jsonRpcStdio: false },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
    invoke: async () => ({
      subscriptionId: 'sub_1',
      envelope: { subscriptionId: 'sub_1', cursor: '41' },
      iterable: (async function* () {
        yield* elements;
      })() as AsyncIterable<z.infer<typeof testEventSchema>>,
      close: async () => {},
    }),
  });
}

function handlerYielding(...elements: unknown[]) {
  return createOperationHandler({ operations: [reloadingOperation(...elements)], host: {} });
}

function frameData(frame: string): unknown {
  const line = frame.split('\n').find((entry) => entry.startsWith('data: '));
  return JSON.parse(line?.slice('data: '.length) ?? 'null');
}

async function firstFrame(handler: ReturnType<typeof handlerYielding>): Promise<string> {
  const response = await handler(eventStreamRequest('/v1/subscriptions/probe.reloading'));
  const reader = response.body!.getReader();
  const [frame = ''] = await readFrames(reader, 1);
  await reader.cancel();
  return frame;
}

/** The first `count` notifications a plain `/jsonrpc` socket receives after subscribing. */
async function overSocket(
  handler: ReturnType<typeof handlerYielding>,
  requests = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'probe.reloading', params: {} })],
  replies = 2,
) {
  const sent: Record<string, unknown>[] = [];
  const answered = Promise.withResolvers<void>();
  await handler.upgrade(new Request('http://localhost/jsonrpc'), {
    upgrade(_request, { data }) {
      const socket = {
        data,
        send(message: string) {
          sent.push(JSON.parse(message) as Record<string, unknown>);
          if (sent.length === replies) answered.resolve();
        },
        close() {},
      };
      handler.websocket.open(socket);
      for (const request of requests) handler.websocket.message(socket, request);
      return true;
    },
  });
  await answered.promise;
  return sent;
}

describe('a finished replay', () => {
  it('names its cursor over Server-Sent Events', async () => {
    const frame = await firstFrame(handlerYielding(new SubscriptionCaughtUp('7')));

    expect(frame).toStartWith('id: 7\nevent: ping\ndata: {');
    expect(frameData(frame)).toMatchObject({ replayComplete: true, cursor: '7' });
  });

  it('names its cursor over a WebSocket', async () => {
    const sent = await overSocket(handlerYielding(new SubscriptionCaughtUp('7')));

    expect(sent[1]).toEqual({
      jsonrpc: '2.0',
      method: LIVE_FEED_METHODS.REPLAY_COMPLETE,
      params: { subscriptionId: 'sub_1', cursor: '7' },
    });
  });

  it('names its cursor in process, and a reload stays a reload', async () => {
    const registry = createOperationRegistry([
      reloadingOperation(new SubscriptionReload('5'), new SubscriptionCaughtUp('5')),
    ]);
    const transport = inProcessSubscriptionTransport({
      registry,
      host: {},
      principal: anonymousPrincipal(),
    });
    const messages: unknown[] = [];
    for await (const message of transport('probe.reloading', {})) messages.push(message);

    expect(messages).toEqual([
      { type: 'reload', id: '5' },
      { type: 'replay-complete', cursor: '5' },
    ]);
  });
});

describe('a ping on a socket that does not hibernate', () => {
  it('is answered', async () => {
    // The request after the ping is what arrives first if the ping goes unanswered.
    const after = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'rpc.discover' });
    const sent = await overSocket(handlerYielding(), [LIVE_FEED_PING, after], 1);

    expect(sent[0]).toEqual(JSON.parse(LIVE_FEED_PONG));
  });
});

describe('a reload from a subscription', () => {
  it('is its own frame over Server-Sent Events', async () => {
    const frame = await firstFrame(handlerYielding(new SubscriptionReload('41')));

    expect(frame).toStartWith('id: 41\nevent: backchannel:reload\ndata: {"cursor":"41"}');
  });

  it('cannot be forged by an application event kind', async () => {
    const forged = { kind: 'backchannel:reload', cursor: '1', emittedAtMs: 1, payload: {} };

    expect(await firstFrame(handlerYielding(forged))).toStartWith('event: error');
  });

  it('is its own notification over a WebSocket', async () => {
    const handler = handlerYielding(new SubscriptionReload('41'));
    const sent: Record<string, unknown>[] = [];
    const answered = Promise.withResolvers<void>();
    await handler.upgrade(new Request('http://localhost/jsonrpc'), {
      upgrade(_request, { data }) {
        const socket = {
          data,
          send(message: string) {
            sent.push(JSON.parse(message) as Record<string, unknown>);
            // The acknowledgement, then the one thing the subscription yields.
            if (sent.length === 2) answered.resolve();
          },
          close() {},
        };
        handler.websocket.open(socket);
        handler.websocket.message(
          socket,
          JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'probe.reloading', params: {} }),
        );
        return true;
      },
    });
    await answered.promise;

    expect(sent[1]).toEqual({
      jsonrpc: '2.0',
      method: LIVE_FEED_METHODS.RELOAD,
      params: { subscriptionId: 'sub_1', cursor: '41' },
    });
  });
});
