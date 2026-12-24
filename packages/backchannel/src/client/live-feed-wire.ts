/**
 * The wire names of a live feed, shared by the server and the browser client. Published strings:
 * changing one breaks every client already deployed. Imports nothing but types.
 *
 * @module live-feed-wire
 */

import type { Cursor } from '../sequence-cursor.ts';

/** The JSON-RPC notifications a live feed adds to the subscription protocol. */
export const LIVE_FEED_METHODS = {
  /**
   * `params: { subscriptionId, cursor }`. Everything recorded before the subscribe has been sent;
   * `cursor` is where that replay ended.
   */
  REPLAY_COMPLETE: 'weft.events.replay-complete',
  /** `params: { subscriptionId, cursor }`. Read the state again, then follow from `cursor`. */
  RELOAD: 'weft.events.reload',
} as const;

/**
 * The frame a client sends to check its socket. The runtime answers it without waking a
 * hibernating object, which works only when the whole frame matches byte for byte.
 */
export const LIVE_FEED_PING = '{"jsonrpc":"2.0","method":"backchannel.ping"}';

/** The reply to {@link LIVE_FEED_PING}. */
export const LIVE_FEED_PONG = '{"jsonrpc":"2.0","method":"backchannel.pong"}';

/**
 * The `event:` name of a reload over Server-Sent Events. An application's event `kind` may not
 * start with `backchannel:`.
 */
export const LIVE_FEED_RELOAD_EVENT = 'backchannel:reload';

/** Why the server closed a socket. A client reconnects after either one. */
export const LIVE_FEED_CLOSE_CODES = {
  /** The session may no longer be used. */
  UNAUTHORIZED: 1008,
  /** The server cannot continue this socket: connect again and resume from your cursor. */
  RESUBSCRIBE: 1012,
} as const;

/** The tag every socket of a live feed carries, so the object's other sockets are left alone. */
export const LIVE_FEED_SOCKET_TAG = 'backchannel';

/** The prefix reserved for this package's event kinds and socket tags. */
export const LIVE_FEED_RESERVED_PREFIX = 'backchannel:';

/** What a subscription's iterable yields after its replay: all up to `cursor` has been sent. */
export class SubscriptionCaughtUp {
  /** Creates a marker for a replay that reached `cursor`. */
  constructor(
    /** The cursor the replay reached. */
    readonly cursor: Cursor,
  ) {}
}

/** What a subscription's iterable yields, in place of an event, when its cursor cannot resume. */
export class SubscriptionReload {
  /** Creates a reload that continues from `cursor`. */
  constructor(
    /** The cursor the subscription continues from. */
    readonly cursor: Cursor,
  ) {}
}
