/**
 * The server side of a live feed over a Durable Object's hibernatable WebSockets.
 *
 * Every send is one synchronous turn that reads the socket's position and the log, sends, and
 * stores the new position. The awaits come before it, and the turn reads the socket afresh.
 *
 * @module hibernating-websocket
 */

import {
  LIVE_FEED_CLOSE_CODES,
  LIVE_FEED_METHODS,
  LIVE_FEED_PING,
  LIVE_FEED_PONG,
  LIVE_FEED_RESERVED_PREFIX,
  LIVE_FEED_SOCKET_TAG,
} from './client/live-feed-wire.ts';
import { faultErrorData, faultToJsonRpcError } from './fault-to-json-rpc.ts';
import {
  readSocketAttachment,
  storeSocketAttachment,
  type AttachedSubscription,
  type AttachmentValue,
  type SocketAttachment,
} from './hibernating-attachment.ts';
import { dispatchJsonRpc } from './json-rpc-dispatch.ts';
import { parseJsonRpcRequest } from './json-rpc-parse.ts';
import {
  JSON_RPC_ERROR_CODES,
  JSON_RPC_VERSION,
  type JsonRpcId,
  type JsonRpcRequest,
} from './json-rpc-protocol.ts';
import { SESSION_METHODS } from './json-rpc-websocket-subscriptions.ts';
import { validateMessageFrame } from './json-rpc-websocket-validation.ts';
import {
  createOperationRegistry,
  executeSubscription,
  type FaultPolicy,
  type OperationHostFactory,
  type OperationInterceptor,
  type RegistrableOperation,
} from './operation-catalog.ts';
import type { OperationFault } from './operation-fault.ts';
import type { Principal } from './principal.ts';
import type { SequencedEventEnvelope } from './sequence-cursor.ts';
import {
  deliveryFor,
  followedFeedOf,
  type FollowedFeed,
  type SqliteReplayLog,
} from './sqlite-replay-live-backend.ts';

/** A socket of the object, as far as the live feed uses one. */
export type HibernatableSocket = {
  /** 1 while the socket is open. */
  readonly readyState: number;
  /** Sends one text frame. */
  send(message: string): void;
  /** Starts the closing handshake. */
  close(code?: number, reason?: string): void;
  /** Keeps a copy of `value` with the socket. Throws when it is over the runtime's limit. */
  serializeAttachment(value: unknown): void;
  /** Reads the copy back. */
  deserializeAttachment(): unknown;
};

/** The part of a `DurableObjectState` the live feed uses. */
export type HibernationContext = {
  /** Accepts a socket the object may hibernate with. */
  acceptWebSocket(socket: HibernatableSocket, tags?: string[]): void;
  /** The object's sockets, all of them or those carrying `tag`. */
  getWebSockets(tag?: string): HibernatableSocket[];
  /** The tags a socket was accepted with. */
  getTags(socket: HibernatableSocket): string[];
  /** Sets the one frame the runtime answers without waking the object. */
  setWebSocketAutoResponse(pair: unknown): void;
};

/** Options for {@link createHibernatingLiveFeed}. */
export type HibernatingLiveFeedOptions<TEnvelope extends SequencedEventEnvelope, Host = unknown> = {
  /** The catalog the socket serves. */
  readonly operations: ReadonlyArray<RegistrableOperation<NoInfer<Host>>>;
  /** Delivered as `host` to every `invoke` and `authorize` call. */
  readonly host: Host | OperationHostFactory<Host>;
  /** Interceptors that wrap each authorized invocation. */
  readonly interceptors?: readonly OperationInterceptor[];
  /** The application's error classes. */
  readonly faultPolicy?: FaultPolicy;
  /** The object's `ctx`. */
  readonly context: HibernationContext;
  /** The log subscriptions are read from. */
  readonly log: SqliteReplayLog<TEnvelope>;
  /**
   * Turns the reference stored with a socket back into the principal, or `undefined` when the
   * session has ended. Asked when the socket is accepted, for every frame it sends and on every
   * publish.
   */
  readonly restoreSession: (
    session: AttachmentValue,
  ) => Principal | undefined | Promise<Principal | undefined>;
  /** Origins that may open a socket, beside the request's own host. */
  readonly allowedOrigins?: readonly string[];
};

/** What a socket is accepted with. */
export type AcceptOptions = {
  /** The application's reference to the session, stored with the socket. Never a credential. */
  readonly session: AttachmentValue;
  /** Tags to close it by. At most nine, none reserved. */
  readonly tags?: readonly string[];
};

/** A live feed over a Durable Object's hibernatable sockets. */
export type HibernatingLiveFeed = {
  /**
   * Accepts the server end of a `WebSocketPair` for an upgrade request. `false` means the caller
   * answers with a refusal instead of the client end.
   */
  accept(request: Request, socket: HibernatableSocket, options: AcceptOptions): Promise<boolean>;
  /** Call from `webSocketMessage`. `false` means the socket is not this feed's. */
  message(socket: HibernatableSocket, data: string | ArrayBuffer): Promise<boolean>;
  /** Call from `webSocketClose` and `webSocketError`. `false` means the socket is not this feed's. */
  close(socket: HibernatableSocket, code?: number, reason?: string): boolean;
  /**
   * Sends what the log holds to every subscribed socket and wakes every follower. Safe to repeat:
   * a socket is never sent an event twice. Call it after the transaction that appended has
   * returned, and from the application's alarm if a write may have gone unpublished.
   */
  publish(): Promise<void>;
  /** Closes every socket carrying `tag`. Nothing the package still holds is sent to them. */
  closeByTag(tag: string): void;
};

const MAX_SUBSCRIPTIONS = 100;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_APPLICATION_TAGS = 9;
const MAX_TAG_CHARACTERS = 256;

type RuntimeGlobals = {
  readonly WebSocketRequestResponsePair?: new (request: string, response: string) => unknown;
};

type Dispatched =
  | {
      readonly ok: true;
      readonly source: FollowedFeed;
      readonly parses: (element: unknown) => boolean;
    }
  | { readonly ok: false; readonly fault: OperationFault };

const isOpen = (socket: HibernatableSocket): boolean => socket.readyState === 1;

const internalFault: OperationFault = {
  code: 'EngineFailure',
  message: 'internal error',
  data: {},
};

function send(socket: HibernatableSocket, frame: Record<string, unknown>): void {
  if (!isOpen(socket)) return;
  try {
    socket.send(JSON.stringify({ jsonrpc: JSON_RPC_VERSION, ...frame }));
  } catch {
    // The connection is gone. Its attachment goes with it, and the client resumes from its cursor.
  }
}

function sendError(socket: HibernatableSocket, id: JsonRpcId, fault: OperationFault): void {
  send(socket, { id, error: faultToJsonRpcError(fault) });
}

function closeSocket(socket: HibernatableSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}

function assertApplicationTag(tag: string): void {
  if (
    tag.length === 0 ||
    tag.length > MAX_TAG_CHARACTERS ||
    tag === LIVE_FEED_SOCKET_TAG ||
    tag.startsWith(LIVE_FEED_RESERVED_PREFIX)
  ) {
    throw new RangeError(`"${tag.slice(0, 40)}" cannot be a socket tag`);
  }
}

/** Whether a page of this origin may open a socket here. A request with no `Origin` is not a page. */
function originAllowed(request: Request, allowed: readonly string[]): boolean {
  const origin = request.headers.get('origin');
  if (origin === null || allowed.includes(origin)) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/** Creates a {@link HibernatingLiveFeed}. */
export function createHibernatingLiveFeed<TEnvelope extends SequencedEventEnvelope, Host = unknown>(
  options: HibernatingLiveFeedOptions<TEnvelope, Host>,
): HibernatingLiveFeed {
  const { context, log, restoreSession } = options;
  const allowedOrigins = [...(options.allowedOrigins ?? [])];
  const registry = createOperationRegistry<Host>(options.operations, {
    faultPolicy: options.faultPolicy,
    interceptors: options.interceptors,
  });
  const pair = (globalThis as RuntimeGlobals).WebSocketRequestResponsePair;
  context.setWebSocketAutoResponse(
    pair === undefined
      ? { request: LIVE_FEED_PING, response: LIVE_FEED_PONG }
      : new pair(LIVE_FEED_PING, LIVE_FEED_PONG),
  );

  const owns = (socket: HibernatableSocket): boolean =>
    context.getTags(socket).includes(LIVE_FEED_SOCKET_TAG);

  function attachmentOf(socket: HibernatableSocket): SocketAttachment | undefined {
    const attachment = readSocketAttachment(socket.deserializeAttachment());
    if (attachment === undefined) {
      closeSocket(socket, LIVE_FEED_CLOSE_CODES.RESUBSCRIBE, 'resubscribe');
    }
    return attachment;
  }

  /** The principal of an open socket, or `undefined` once the socket has been closed. */
  async function principalOf(
    socket: HibernatableSocket,
    session: AttachmentValue,
  ): Promise<Principal | undefined> {
    let principal: Principal | undefined;
    try {
      principal = await restoreSession(session);
    } catch {
      closeSocket(socket, LIVE_FEED_CLOSE_CODES.RESUBSCRIBE, 'session unavailable');
      return undefined;
    }
    if (principal === undefined) {
      closeSocket(socket, LIVE_FEED_CLOSE_CODES.UNAUTHORIZED, 'session ended');
    }
    return isOpen(socket) ? principal : undefined;
  }

  const dispatchContext = (principal: Principal) => ({
    principal,
    host: options.host,
    registry,
    transport: 'jsonRpcWebSocket' as const,
  });

  /** Runs a subscription through the catalog, which authorizes it, and finds the feed it reads. */
  async function dispatch(
    operation: string,
    input: unknown,
    principal: Principal,
  ): Promise<Dispatched> {
    const result = await executeSubscription(operation, input, dispatchContext(principal));
    if (!result.ok) return { ok: false, fault: result.fault };
    const source = followedFeedOf(result.value.source);
    const { eventSchema } = result.value;
    await result.value.close().catch(() => {});
    if (source === undefined || source.log !== log) return { ok: false, fault: internalFault };
    return {
      ok: true,
      source,
      parses: (element) => eventSchema.safeParse(element).success,
    };
  }

  /** Sends one subscription what it is owed, and returns it as it now is, or nothing if it ended. */
  function deliver(
    socket: HibernatableSocket,
    subscription: AttachedSubscription,
    dispatched: Dispatched,
    heads: ReadonlyMap<string, number>,
  ): AttachedSubscription | undefined {
    const subscriptionId = subscription.id;
    const terminate = (reason: string, fault: OperationFault): undefined => {
      send(socket, {
        method: SESSION_METHODS.TERMINATED,
        params: { subscriptionId, reason, fault },
      });
    };
    if (!dispatched.ok) return terminate('server-closed', dispatched.fault);
    const { feed, filter } = dispatched.source;
    const delivery = deliveryFor(log, feed, subscription.after, heads.get(feed) ?? -1);
    if (delivery.kind === 'wait') return subscription;
    if (delivery.kind === 'reload') {
      send(socket, {
        method: LIVE_FEED_METHODS.RELOAD,
        params: { subscriptionId, cursor: delivery.cursor },
      });
    } else {
      for (const envelope of delivery.events) {
        if (!(filter?.(envelope as never) ?? true)) continue;
        if (!dispatched.parses(envelope)) return terminate('validation-failed', internalFault);
        send(socket, {
          method: SESSION_METHODS.DELIVER,
          params: { subscriptionId, envelope },
        });
      }
    }
    if (!subscription.caughtUp) {
      send(socket, {
        method: LIVE_FEED_METHODS.REPLAY_COMPLETE,
        params: { subscriptionId, cursor: String(delivery.after) },
      });
    }
    return { ...subscription, after: delivery.after, caughtUp: true };
  }

  async function pump(
    socket: HibernatableSocket,
    heads: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (!isOpen(socket)) return;
    const before = attachmentOf(socket);
    if (before === undefined) return;
    const principal = await principalOf(socket, before.session);
    if (principal === undefined) return;
    const dispatched = new Map<string, Dispatched>();
    for (const { id, operation, input } of before.subscriptions) {
      dispatched.set(id, await dispatch(operation, input, principal));
    }

    // One synchronous turn from here, on the socket as it is now.
    if (!isOpen(socket)) return;
    const attachment = attachmentOf(socket);
    if (attachment === undefined) return;
    const subscriptions = attachment.subscriptions.flatMap((subscription) => {
      const found = dispatched.get(subscription.id);
      // One added since this pump started is sent by the pump its own subscribe began.
      if (found === undefined) return [subscription];
      return deliver(socket, subscription, found, heads) ?? [];
    });
    storeSocketAttachment(socket, { ...attachment, subscriptions });
  }

  async function subscribe(
    socket: HibernatableSocket,
    request: JsonRpcRequest,
    principal: Principal,
  ): Promise<void> {
    const id = request.id ?? null;
    const input = (request.params ?? {}) as AttachmentValue;
    const dispatched = await dispatch(request.method, input, principal);
    if (!dispatched.ok) return sendError(socket, id, dispatched.fault);
    if (!isOpen(socket)) return;
    const attachment = attachmentOf(socket);
    if (attachment === undefined) return;
    const refuse = (reason: string): void => {
      send(socket, {
        id,
        error: {
          code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          message: reason,
          data: faultErrorData('Unprocessable', { reason }),
        },
      });
    };
    if (attachment.subscriptions.length >= MAX_SUBSCRIPTIONS) {
      return refuse('too many subscriptions on one socket');
    }
    const { feed, after: from } = dispatched.source;
    const subscription: AttachedSubscription = {
      id: crypto.randomUUID(),
      operation: request.method,
      input,
      after: from ?? log.position(feed).prunedThrough,
      caughtUp: false,
    };
    const subscriptions = [...attachment.subscriptions, subscription];
    if (!storeSocketAttachment(socket, { ...attachment, subscriptions })) {
      return refuse('socket attachment is full');
    }
    // In the same turn as the store, so no publish can send ahead of the acknowledgement.
    send(socket, {
      id,
      result: { subscriptionId: subscription.id, cursor: String(subscription.after) },
    });
    await pump(socket, await log.durableHeads());
  }

  function unsubscribe(socket: HibernatableSocket, id: JsonRpcId, subscriptionId: unknown): void {
    const attachment = attachmentOf(socket);
    if (attachment === undefined) return;
    const subscriptions = attachment.subscriptions.filter((entry) => entry.id !== subscriptionId);
    if (subscriptions.length === attachment.subscriptions.length) {
      return sendError(socket, id, {
        code: 'NotFound',
        message: 'subscription not found',
        data: { resource: 'subscription', identifier: String(subscriptionId) },
      });
    }
    storeSocketAttachment(socket, { ...attachment, subscriptions });
    send(socket, { id, result: {} });
    send(socket, {
      method: SESSION_METHODS.TERMINATED,
      params: { subscriptionId, reason: 'client-unsubscribed' },
    });
  }

  async function route(socket: HibernatableSocket, text: string): Promise<void> {
    const attachment = attachmentOf(socket);
    if (attachment === undefined) return;
    const validation = validateMessageFrame(text, MAX_FRAME_BYTES);
    if (!validation.ok) return send(socket, { id: validation.id, error: validation.error });
    // Every frame is checked against the session as it is now, so an ended one runs nothing.
    const principal = await principalOf(socket, attachment.session);
    if (principal === undefined) return;
    const parsed = parseJsonRpcRequest(validation.parsed);
    if (parsed.kind === 'single') {
      const { method, id = null, params } = parsed.request;
      if (method === SESSION_METHODS.UNSUBSCRIBE) {
        return unsubscribe(socket, id, params?.['subscriptionId']);
      }
      if (registry.get(method)?.kind === 'subscription') {
        // A subscription nobody can be told the id of is not started.
        if (parsed.isNotification) return;
        return subscribe(socket, parsed.request, principal);
      }
    }
    const result = await dispatchJsonRpc(validation.parsed, dispatchContext(principal));
    // A command's answer waits for its writes, as an event does.
    await log.durableHeads();
    if (result.kind === 'single') send(socket, { ...result.response });
  }

  return {
    async accept(request, socket, acceptOptions) {
      const tags = [...(acceptOptions.tags ?? [])];
      if (tags.length > MAX_APPLICATION_TAGS) throw new RangeError('A socket takes nine tags');
      tags.forEach(assertApplicationTag);
      const session = structuredClone(acceptOptions.session);
      if (!originAllowed(request, allowedOrigins)) return false;
      context.acceptWebSocket(socket, [LIVE_FEED_SOCKET_TAG, ...tags]);
      if (!storeSocketAttachment(socket, { backchannel: 1, session, subscriptions: [] })) {
        closeSocket(socket, LIVE_FEED_CLOSE_CODES.UNAUTHORIZED, 'session too large');
        throw new RangeError('The session reference does not fit a socket attachment');
      }
      // Asked after the socket is tagged, so a session revoked meanwhile is caught by one or the other.
      return (await principalOf(socket, session)) !== undefined;
    },
    async message(socket, data) {
      if (!owns(socket)) return false;
      // Frames already in flight arrive after a close. None of them runs.
      if (!isOpen(socket)) return true;
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
      if (text === LIVE_FEED_PING) {
        socket.send(LIVE_FEED_PONG);
        return true;
      }
      await route(socket, text);
      return true;
    },
    close(socket, code, reason) {
      if (!owns(socket)) return false;
      const sendable = code !== undefined && code >= 1000 && code !== 1005 && code !== 1006;
      try {
        if (sendable) socket.close(code, reason);
        else socket.close();
      } catch {
        // The runtime has already answered the close.
      }
      return true;
    },
    async publish() {
      const heads = await log.durableHeads();
      log.notify();
      const outcomes = await Promise.allSettled(
        context.getWebSockets(LIVE_FEED_SOCKET_TAG).map((socket) => pump(socket, heads)),
      );
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === 'rejected' ? [outcome.reason as unknown] : [],
      );
      if (failures.length > 0) throw new AggregateError(failures, 'Publishing failed');
    },
    closeByTag(tag) {
      assertApplicationTag(tag);
      for (const socket of context.getWebSockets(tag)) {
        if (owns(socket)) {
          closeSocket(socket, LIVE_FEED_CLOSE_CODES.UNAUTHORIZED, 'session ended');
        }
      }
    },
  };
}
