import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { LIVE_FEED_METHODS, SubscriptionReload } from '../live-feed-wire.ts';
import { defineOperation } from '../operation-registry.ts';
import {
  eventStreamRequest,
  readFrames,
  testEventSchema,
} from './operation-handler.test-support.ts';
import { createOperationHandler } from './operation-handler.ts';

function handlerYielding(...elements: unknown[]) {
  const operation = defineOperation({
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
  return createOperationHandler({ operations: [operation], host: {} });
}

async function firstFrame(handler: ReturnType<typeof handlerYielding>): Promise<string> {
  const response = await handler(eventStreamRequest('/v1/subscriptions/probe.reloading'));
  const reader = response.body!.getReader();
  const [frame = ''] = await readFrames(reader, 1);
  await reader.cancel();
  return frame;
}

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
