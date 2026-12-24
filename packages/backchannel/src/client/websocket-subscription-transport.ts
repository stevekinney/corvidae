/**
 * The browser's side of a live feed: one WebSocket shared by a transport's subscriptions, which
 * reconnects itself and falls back to another transport while a socket cannot be opened.
 *
 * Imports only from this directory and the fault code table, so a browser bundle carries no
 * catalog code.
 *
 * @module websocket-subscription-transport
 */

import { FAULT_CODE_RETRYABLE, type FaultCode } from '../fault-code.ts';
import { CatalogClientError } from './catalog-client.ts';
import {
  abortable,
  connect,
  isAborted,
  isFields,
  type Connection,
  type ConnectionSettings,
  type Fields,
  type Inbound,
  type LiveFeedSocket,
} from './live-feed-connection.ts';
import { LIVE_FEED_METHODS } from './live-feed-wire.ts';
import type {
  SubscriptionCallOptions,
  SubscriptionMessage,
  SubscriptionTransport,
} from './subscription-client.ts';

export type { LiveFeedSocket };

/** Options for {@link webSocketSubscriptionTransport}. */
export type WebSocketSubscriptionOptions = {
  /** The address the application accepts live feed sockets at. */
  readonly url: string;
  /**
   * What is read while a socket cannot be opened, usually `sseSubscriptionTransport` over the same
   * operations. Without one, the transport keeps trying the socket, even when the server is
   * refusing it for good.
   */
  readonly fallback?: SubscriptionTransport | undefined;
  /** Opens a socket. Defaults to `new WebSocket(url)`. */
  readonly openSocket?: (url: string) => LiveFeedSocket;
  /** The delay before reconnecting: a random part of a span that doubles up to the maximum. */
  readonly backoff?: {
    /** The first span. Defaults to 500. */
    readonly initialMilliseconds?: number;
    /** The longest span. Defaults to 30,000. */
    readonly maxMilliseconds?: number;
  };
  /** How often an open socket is pinged. One ping unanswered by the next closes it. 30,000. */
  readonly pingIntervalMilliseconds?: number;
  /** How long a socket may take to open. Defaults to 10,000. */
  readonly openTimeoutMilliseconds?: number;
  /** The source of jitter, from 0 up to 1. Defaults to `Math.random`. */
  readonly random?: () => number;
  /** Runs `callback` once after `milliseconds` and returns what cancels it. */
  readonly schedule?: (callback: () => void, milliseconds: number) => () => void;
};

/** How one attempt at a subscription ended. */
type Ending = 'done' | 'retry';

/** How long an attempt lasts before the next wait starts over. */
const STEADY_MILLISECONDS = 60_000;

/** What a subscription keeps from one attempt to the next. */
type Progress = {
  cursor: string | undefined;
  /** Attempts that ended with no event since, and without staying up. */
  failures: number;
  caughtUp: boolean;
};

type Call = {
  readonly operationName: string;
  readonly input: unknown;
  readonly signal: AbortSignal | undefined;
  readonly fetch: SubscriptionCallOptions['fetch'];
  readonly progress: Progress;
};

type Messages = AsyncGenerator<SubscriptionMessage<unknown>, Ending>;

// The session's method names. The resume test reads them from a real server.
const DELIVER = 'weft.events.deliver';
const TERMINATED = 'weft.events.terminated';

/** Whether trying again cannot change what `error` says. */
function isFinal(error: unknown): boolean {
  if (!(error instanceof CatalogClientError)) return false;
  const { code, data } = error;
  if (code >= 400 && code < 500) return code !== 408 && code !== 429;
  return code < 0 && !(isFields(data) && data['retryable'] === true);
}

/** The input a resumed call sends: the caller's, with the cursor to continue from. */
function resumed(input: unknown, cursor: string | undefined): unknown {
  if (cursor === undefined) return input;
  if (input === undefined) return { fromCursor: cursor };
  return isFields(input) ? { ...input, fromCursor: cursor } : input;
}

/**
 * What one message becomes for the caller. The cursor moves only after the yield resumes, so an
 * event the caller never finished with is asked for again.
 */
async function* hand(
  message: SubscriptionMessage<unknown>,
  progress: Progress,
): AsyncGenerator<SubscriptionMessage<unknown>> {
  if (message.type !== 'replay-complete') {
    // An event getting through, not a mere answer, is what starts the wait again.
    if (message.type === 'event') progress.failures = 0;
    yield message;
    progress.cursor = message.id;
    return;
  }
  if (!progress.caughtUp) {
    progress.caughtUp = true;
    yield message;
  }
  progress.cursor = message.cursor ?? progress.cursor;
}

function eventOf({ envelope }: Fields): SubscriptionMessage<unknown> | undefined {
  return isFields(envelope) && typeof envelope['cursor'] === 'string'
    ? { type: 'event', id: envelope['cursor'], data: envelope }
    : undefined;
}

/** How the server ended a subscription: completed, refused for now, or refused with a fault. */
function endOf(operationName: string, { fault }: Fields): Ending {
  if (!isFields(fault)) return 'done';
  const { code } = fault;
  if (typeof code === 'string' && Object.hasOwn(FAULT_CODE_RETRYABLE, code)) {
    if (FAULT_CODE_RETRYABLE[code as FaultCode]) return 'retry';
  }
  throw new CatalogClientError(operationName, {
    code: -32000,
    message: typeof fault['message'] === 'string' ? fault['message'] : 'The subscription ended',
    data: fault,
  });
}

/** The message a notification carries, or how the subscription ended. */
function messageOf(
  operationName: string,
  method: string,
  params: Fields,
): SubscriptionMessage<unknown> | Ending | undefined {
  const cursor = typeof params['cursor'] === 'string' ? params['cursor'] : undefined;
  switch (method) {
    case DELIVER:
      return eventOf(params);
    case TERMINATED:
      return endOf(operationName, params);
    case LIVE_FEED_METHODS.RELOAD:
      return cursor === undefined ? undefined : { type: 'reload', id: cursor };
    case LIVE_FEED_METHODS.REPLAY_COMPLETE:
      return { type: 'replay-complete', ...(cursor === undefined ? {} : { cursor }) };
    default:
      return undefined;
  }
}

/** The answer to the subscribe request: a refusal, or where the server starts from. */
function acknowledged(
  call: Call,
  { result, error }: Extract<Inbound, { kind: 'reply' }>,
): Ending | undefined {
  const { operationName, progress } = call;
  if (isFields(error)) {
    const refusal = new CatalogClientError(operationName, {
      code: Number(error['code']),
      message: String(error['message']),
      data: error['data'],
    });
    if (isFinal(refusal)) throw refusal;
    return 'retry';
  }
  const cursor = isFields(result) ? result['cursor'] : undefined;
  if (typeof cursor === 'string') progress.cursor ??= cursor;
  return undefined;
}

/** What one inbound item yields, and how the attempt ended if it did. */
async function* take(
  call: Call,
  item: Inbound,
): AsyncGenerator<SubscriptionMessage<unknown>, Ending | undefined> {
  if (item.kind === 'closed') return 'retry';
  if (item.kind === 'reply') return acknowledged(call, item);
  const message = messageOf(call.operationName, item.method, item.params);
  if (typeof message !== 'object') return message;
  yield* hand(message, call.progress);
  return undefined;
}

async function* overSocket(connection: Connection, call: Call): Messages {
  const params = resumed(call.input, call.progress.cursor);
  const listener = connection.subscribe(call.operationName, params);
  try {
    for (;;) {
      const item = await listener.queue.next(call.signal);
      if (item === undefined) return 'done';
      const ending = yield* take(call, item);
      if (ending !== undefined) return ending;
    }
  } finally {
    connection.leave(listener);
  }
}

function fallbackOptions({ fetch, progress, signal }: Call): SubscriptionCallOptions {
  return {
    ...(progress.cursor === undefined ? {} : { lastEventId: progress.cursor }),
    ...(signal === undefined ? {} : { signal }),
    ...(fetch === undefined ? {} : { fetch }),
  };
}

async function* overFallback(fallback: SubscriptionTransport, call: Call): Messages {
  try {
    const messages = fallback(call.operationName, call.input, fallbackOptions(call));
    for await (const message of messages) {
      yield* hand(message, call.progress);
    }
  } catch (error) {
    if (!isAborted(call.signal) && isFinal(error)) throw error;
  }
  return isAborted(call.signal) ? 'done' : 'retry';
}

function schedule(callback: () => void, milliseconds: number): () => void {
  const timer = setTimeout(callback, milliseconds);
  return () => clearTimeout(timer);
}

function openWebSocket(url: string): LiveFeedSocket {
  return new WebSocket(url) as unknown as LiveFeedSocket;
}

function settingsOf(options: WebSocketSubscriptionOptions): ConnectionSettings {
  return {
    url: options.url,
    openSocket: options.openSocket ?? openWebSocket,
    pingIntervalMilliseconds: options.pingIntervalMilliseconds ?? 30_000,
    openTimeoutMilliseconds: options.openTimeoutMilliseconds ?? 10_000,
    schedule: options.schedule ?? schedule,
  };
}

/** The one socket a transport's subscriptions share, made again after it ends. */
function sharedConnection(settings: ConnectionSettings): () => Connection {
  let shared: Connection | undefined;
  return () => {
    if (shared !== undefined) return shared;
    let ended = false;
    // `connect` calls back before returning when opening the socket throws.
    let connection: Connection | undefined = undefined;
    connection = connect(settings, () => {
      ended = true;
      if (shared === connection) shared = undefined;
    });
    // One that failed while being made has already ended.
    if (!ended) shared = connection;
    return connection;
  };
}

/** Full jitter: a random part of a span that doubles with each failure. */
function backoffOf(
  options: WebSocketSubscriptionOptions,
  settings: ConnectionSettings,
): (failures: number, signal: AbortSignal | undefined) => Promise<void> {
  const initial = options.backoff?.initialMilliseconds ?? 500;
  const maximum = options.backoff?.maxMilliseconds ?? 30_000;
  const random = options.random ?? Math.random;
  return async (failures, signal) => {
    const waited = Promise.withResolvers<void>();
    const span = Math.min(maximum, initial * 2 ** Math.min(failures, 30));
    const cancel = settings.schedule(() => waited.resolve(), random() * span);
    try {
      await abortable(waited.promise, signal);
    } finally {
      cancel();
    }
  };
}

/**
 * A {@link SubscriptionTransport} over one reconnecting WebSocket. Each event is yielded once and
 * in order, across reconnects and a change to the fallback and back, because a subscription resumes
 * after the last message its caller finished with. A `reload` means events were missed. The
 * iteration ends when its signal aborts or the server completes the feed, and throws what trying
 * again cannot fix.
 *
 * @example
 * ```ts
 * import {
 *   sseSubscriptionTransport,
 *   webSocketSubscriptionTransport,
 * } from '@lostgradient/backchannel/client';
 *
 * const transport = webSocketSubscriptionTransport({
 *   url: 'wss://app.example.test/live',
 *   fallback: sseSubscriptionTransport({ baseUrl: '/api' }),
 * });
 * console.log(typeof transport);
 * ```
 */
export function webSocketSubscriptionTransport(
  options: WebSocketSubscriptionOptions,
): SubscriptionTransport {
  const { fallback } = options;
  const settings = settingsOf(options);
  const acquire = sharedConnection(settings);
  const pause = backoffOf(options, settings);

  async function* attempt(call: Call): Messages {
    const connection = acquire();
    const release = connection.hold();
    try {
      const opened = await abortable(connection.opened, call.signal);
      if (opened === undefined) return 'done';
      if (opened) return yield* overSocket(connection, call);
      return fallback === undefined ? 'retry' : yield* overFallback(fallback, call);
    } finally {
      release();
    }
  }

  async function* subscription(call: Call): AsyncGenerator<SubscriptionMessage<unknown>> {
    const { progress, signal } = call;
    while (!isAborted(signal)) {
      // A quiet feed sends no event, so an attempt that lasts starts the wait again too.
      const forget = settings.schedule(() => {
        progress.failures = 0;
      }, STEADY_MILLISECONDS);
      try {
        if ((yield* attempt(call)) === 'done') return;
      } finally {
        forget();
      }
      if (isAborted(signal)) return;
      await pause(progress.failures, signal);
      progress.failures += 1;
    }
  }

  return (operationName, input, callOptions) =>
    // Everything the caller owns is read here, before anything waits.
    subscription({
      operationName,
      input: structuredClone(input),
      signal: callOptions?.signal,
      fetch: callOptions?.fetch,
      progress: { cursor: callOptions?.lastEventId, failures: 0, caughtUp: false },
    });
}
