/**
 * One live feed WebSocket: its requests, its subscriptions' messages and its heartbeat.
 *
 * @module live-feed-connection
 */

import { LIVE_FEED_PING, LIVE_FEED_PONG } from './live-feed-wire.ts';

/** The part of a browser `WebSocket` the transport uses. */
export type LiveFeedSocket = {
  /** Sends one text frame. */
  send(data: string): void;
  /** Starts the closing handshake. */
  close(code?: number, reason?: string): void;
  /** Called once the connection is open. */
  onopen: (() => void) | null;
  /** Called for each frame received. */
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  /** Called once the connection has closed, or could not be made. */
  onclose: ((event: { readonly code: number }) => void) | null;
  /** Called on a failure that a close follows. */
  onerror: (() => void) | null;
};

/** What a socket hands one subscription. */
export type Inbound =
  | { readonly kind: 'reply'; readonly result: unknown; readonly error: unknown }
  | { readonly kind: 'notification'; readonly method: string; readonly params: Fields }
  | { readonly kind: 'closed' };

/** A decoded JSON object. */
export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resolves with `promise`, or with `undefined` as soon as the signal aborts. */
export async function abortable<Value>(
  promise: Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value | undefined> {
  if (signal === undefined) return promise;
  if (signal.aborted) return undefined;
  const aborted = Promise.withResolvers<undefined>();
  const onAbort = () => aborted.resolve(undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Items a socket pushes and a generator pulls. */
function createQueue() {
  const items: Inbound[] = [];
  let wake: (() => void) | undefined;
  return {
    push(item: Inbound): void {
      items.push(item);
      wake?.();
    },
    /** The next item, or `undefined` once the signal aborts. */
    async next(signal: AbortSignal | undefined): Promise<Inbound | undefined> {
      while (items.length === 0 && !isAborted(signal)) {
        await abortable(new Promise<void>((resolve) => (wake = resolve)), signal);
      }
      return isAborted(signal) ? undefined : items.shift();
    },
  };
}

/** One subscription's end of a socket. */
export type Listener = {
  readonly queue: ReturnType<typeof createQueue>;
  subscriptionId?: string;
  left: boolean;
};

export type Connection = {
  /** `true` once the socket is open, `false` when it could not be opened. */
  readonly opened: Promise<boolean>;
  /** Sends a subscribe request whose replies and notifications go to the returned listener. */
  subscribe(method: string, params: unknown): Listener;
  /** Stops a listener, telling the server when the socket is still open. */
  leave(listener: Listener): void;
  /** Holds the socket open; the returned function lets go. */
  hold(): () => void;
};

export type ConnectionSettings = {
  readonly url: string;
  readonly openSocket: (url: string) => LiveFeedSocket;
  readonly pingIntervalMilliseconds: number;
  readonly openTimeoutMilliseconds: number;
  readonly schedule: (callback: () => void, milliseconds: number) => () => void;
};

const UNSUBSCRIBE = 'weft.workflows.unsubscribe';

function parseFrame(data: unknown): Fields | undefined {
  if (typeof data !== 'string') return undefined;
  try {
    const value = JSON.parse(data) as unknown;
    return isFields(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Which listener each frame belongs to. */
function createRouter(unsubscribe: (subscriptionId: string) => void) {
  const byRequest = new Map<number, Listener>();
  const bySubscription = new Map<string, Listener>();

  const reply = (id: number, { result, error }: Fields): void => {
    const listener = byRequest.get(id);
    if (listener === undefined) return;
    byRequest.delete(id);
    const subscriptionId = isFields(result) ? result['subscriptionId'] : undefined;
    if (typeof subscriptionId === 'string') {
      // Left before the server answered: it has a subscription nobody wants.
      if (listener.left) return unsubscribe(subscriptionId);
      listener.subscriptionId = subscriptionId;
      bySubscription.set(subscriptionId, listener);
    }
    listener.queue.push({ kind: 'reply', result, error });
  };
  const notification = ({ method, params }: Fields): void => {
    if (typeof method !== 'string' || !isFields(params)) return;
    const { subscriptionId } = params;
    if (typeof subscriptionId !== 'string') return;
    bySubscription.get(subscriptionId)?.queue.push({ kind: 'notification', method, params });
  };

  return {
    expect: (id: number, listener: Listener) => byRequest.set(id, listener),
    forget: (subscriptionId: string) => bySubscription.delete(subscriptionId),
    route(data: unknown): void {
      const frame = parseFrame(data);
      if (frame === undefined) return;
      const { id } = frame;
      if (typeof id === 'number') return reply(id, frame);
      notification(frame);
    },
  };
}

/** One socket. `ended` is called once, when it is no longer usable. */
export function connect(settings: ConnectionSettings, ended: () => void): Connection {
  const opening = Promise.withResolvers<boolean>();
  const listeners = new Set<Listener>();
  let socket: LiveFeedSocket | undefined;
  let open = false;
  let over = false;
  let awaitingPong = false;
  let cancelTimer: (() => void) | undefined;
  let holders = 0;
  let requests = 0;

  const finish = (): void => {
    if (over) return;
    over = true;
    open = false;
    cancelTimer?.();
    ended();
    opening.resolve(false);
    for (const listener of listeners) listener.queue.push({ kind: 'closed' });
  };
  const drop = (): void => {
    const closing = socket;
    finish();
    try {
      closing?.close(1000);
    } catch {
      // Already closed.
    }
  };
  const transmit = (data: string): void => {
    try {
      socket?.send(data);
    } catch {
      drop();
    }
  };
  const request = (method: string, params: unknown): number => {
    requests += 1;
    transmit(JSON.stringify({ jsonrpc: '2.0', id: requests, method, params }));
    return requests;
  };
  const router = createRouter((subscriptionId) => {
    router.forget(subscriptionId);
    if (open) request(UNSUBSCRIBE, { subscriptionId });
  });
  const ping = (): void => {
    cancelTimer = settings.schedule(() => {
      if (awaitingPong) return drop();
      awaitingPong = true;
      ping();
      transmit(LIVE_FEED_PING);
    }, settings.pingIntervalMilliseconds);
  };

  try {
    socket = settings.openSocket(settings.url);
    socket.onopen = () => {
      if (over) return;
      open = true;
      cancelTimer?.();
      ping();
      opening.resolve(true);
    };
    socket.onmessage = ({ data }) => {
      if (over) return;
      awaitingPong = false;
      if (data !== LIVE_FEED_PONG) router.route(data);
    };
    socket.onclose = finish;
    socket.onerror = () => {};
    cancelTimer = settings.schedule(drop, settings.openTimeoutMilliseconds);
  } catch {
    finish();
  }

  return {
    opened: opening.promise,
    subscribe(method, params) {
      const listener: Listener = { queue: createQueue(), left: false };
      if (!open) {
        listener.queue.push({ kind: 'closed' });
        return listener;
      }
      listeners.add(listener);
      // Registered under the id the request is about to take.
      router.expect(requests + 1, listener);
      request(method, params);
      return listener;
    },
    leave(listener) {
      listener.left = true;
      listeners.delete(listener);
      const { subscriptionId } = listener;
      if (subscriptionId === undefined) return;
      router.forget(subscriptionId);
      if (open) request(UNSUBSCRIBE, { subscriptionId });
    },
    hold() {
      holders += 1;
      return () => {
        holders -= 1;
        if (holders === 0) drop();
      };
    },
  };
}
