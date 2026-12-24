/**
 * The AsyncAPI messages a live feed adds to a subscription: a reload, on both transports, and the
 * socket's replay-complete.
 *
 * @module asyncapi-live-feed
 */

import { LIVE_FEED_METHODS, LIVE_FEED_RELOAD_EVENT } from './client/live-feed-wire.ts';

type Message = Record<string, unknown>;

function reloadSummary(operationName: string): string {
  return `Sent by a live feed of ${operationName} when events were missed: read the state again, then follow from the cursor.`;
}

function notification(name: string, method: string, summary: string): Message {
  return {
    name,
    contentType: 'application/json',
    payload: {
      additionalProperties: false,
      properties: {
        jsonrpc: { const: '2.0', type: 'string' },
        method: { const: method, type: 'string' },
        params: {
          additionalProperties: false,
          properties: {
            cursor: { type: 'string' },
            subscriptionId: { type: 'string' },
          },
          required: ['subscriptionId', 'cursor'],
          type: 'object',
        },
      },
      required: ['jsonrpc', 'method', 'params'],
      type: 'object',
    },
    summary,
  };
}

/** The reload and replay-complete notifications of a WebSocket subscription, keyed by name. */
export function liveFeedNotificationMessages(
  operationName: string,
  names: { readonly eventReload: string; readonly eventReplayComplete: string },
): Record<string, Message> {
  return {
    [names.eventReload]: notification(
      names.eventReload,
      LIVE_FEED_METHODS.RELOAD,
      reloadSummary(operationName),
    ),
    [names.eventReplayComplete]: notification(
      names.eventReplayComplete,
      LIVE_FEED_METHODS.REPLAY_COMPLETE,
      `Sent once by a live feed of ${operationName} when everything recorded before the subscription has been delivered.`,
    ),
  };
}

/** The reload frame of a Server-Sent Events stream. */
export function liveFeedReloadSseMessage(operationName: string, name: string): Message {
  return {
    name,
    contentType: 'text/event-stream',
    payload: {
      additionalProperties: false,
      properties: { cursor: { type: 'string' } },
      required: ['cursor'],
      type: 'object',
    },
    summary: reloadSummary(operationName),
    bindings: {
      http: {
        event: LIVE_FEED_RELOAD_EVENT,
      },
    },
    'x-weft-sse-frame': `id: <cursor>\\nevent: ${LIVE_FEED_RELOAD_EVENT}\\ndata: {"cursor":"<cursor>"}\\n\\n`,
  };
}
