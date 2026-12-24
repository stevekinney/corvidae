/** Sending one push message (RFC 8030). Nothing is kept between calls. */

import { fromBase64Url } from './encoding.ts';
import {
  createMessageKeys,
  encryptPayload,
  MAXIMUM_PAYLOAD_BYTES,
  type Recipient,
} from './encryption.ts';
import { parseEndpoint } from './endpoint.ts';
import { WebPushError } from './errors.ts';
import { parseRetryAfter } from './retry-after.ts';
import { parseSigningIdentity, vapidAuthorization } from './vapid.ts';

/**
 * The parts of a browser's subscription a message needs. The browser's
 * `PushSubscription.toJSON()` returns them, but its type, `PushSubscriptionJSON`, marks `endpoint`
 * and `keys` optional: check that they are present before passing them on.
 */
export type WebPushSubscription = {
  /** The push resource URL. It is a secret: anyone holding it may be able to send to it. */
  endpoint: string;
  /** The subscription's keys, unpadded base64url. */
  keys: {
    /** The user agent's P-256 public key, 65 bytes. */
    p256dh: string;
    /** The authentication secret, 16 bytes. */
    auth: string;
  };
};

/** How urgently the push service should deliver (RFC 8030 section 5.3). */
export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

/** Options for one message. */
export type SendWebPushOptions = {
  /** The application server's identity. */
  vapid: {
    /** The `publicKey` string `generate-vapid-keys` printed. */
    publicKey: string;
    /** The `privateKey` string `generate-vapid-keys` printed. */
    privateKey: string;
    /** How the push service can reach you: a `mailto:` or `https:` URI. */
    subject: string;
  };
  /** Seconds the push service keeps an undelivered message. Defaults to 86400, one day. */
  timeToLiveSeconds?: number;
  /** Left to the push service (`normal`) when absent. */
  urgency?: PushUrgency;
  /** Replaces an undelivered message with the same topic: 1 to 32 base64url characters. */
  topic?: string;
  /**
   * Ends the request when it aborts, and the result is then `retry-later`: the message may or may
   * not have arrived. There is no default timeout, so a push service that never answers leaves the
   * send pending; `AbortSignal.timeout()` bounds it.
   */
  signal?: AbortSignal;
  /**
   * The `fetch` to send with, for tests. It receives `redirect: 'manual'` and the `signal`, and
   * must honor both. It does not relax any check on the endpoint.
   */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
};

/** What to do with the subscription. */
export type PushResult =
  /** The push service accepted the message. */
  | { outcome: 'delivered' }
  /** The subscription no longer exists: delete it. */
  | { outcome: 'gone'; statusCode: 404 | 410 }
  /**
   * Keep the subscription and try later. `statusCode` is absent when the request itself failed or
   * was aborted.
   * `retryAfterSeconds` is present when the service gave a usable delay, at most 86400.
   */
  | { outcome: 'retry-later'; statusCode?: number; retryAfterSeconds?: number }
  /** Any other answer, a redirect included. Sending the same request again will not help. */
  | { outcome: 'rejected'; statusCode: number };

const DEFAULT_TIME_TO_LIVE_SECONDS = 86_400;
const MAXIMUM_TIME_TO_LIVE_SECONDS = 2_147_483_647;
const URGENCIES: readonly unknown[] = ['very-low', 'low', 'normal', 'high'];

function copyPayload(payload: unknown): Uint8Array {
  // The copy is what gets measured: a caller's array can claim any `length`.
  let bytes: Uint8Array<ArrayBuffer>;
  if (typeof payload === 'string') bytes = new TextEncoder().encode(payload);
  else if (payload instanceof Uint8Array) bytes = new Uint8Array(payload);
  else throw new WebPushError('invalid-payload', 'The payload must be a string or a Uint8Array');
  if (bytes.length > MAXIMUM_PAYLOAD_BYTES) {
    throw new WebPushError(
      'payload-too-large',
      `The payload is ${bytes.length} bytes; a push message holds at most ${MAXIMUM_PAYLOAD_BYTES}`,
    );
  }
  return bytes;
}

function parseSubscription(subscription: unknown) {
  if (typeof subscription !== 'object' || subscription === null) {
    throw new WebPushError('invalid-subscription', 'The subscription must be an object');
  }
  const { endpoint, keys } = subscription as Record<string, unknown>;
  const url = parseEndpoint(endpoint);
  const { p256dh, auth } = (keys ?? {}) as Record<string, unknown>;
  const publicKeyBytes = fromBase64Url(p256dh);
  if (publicKeyBytes?.length !== 65 || publicKeyBytes[0] !== 4) {
    throw new WebPushError(
      'invalid-subscription',
      'keys.p256dh must be 65 bytes, uncompressed, as unpadded base64url',
    );
  }
  const authenticationSecret = fromBase64Url(auth);
  if (authenticationSecret?.length !== 16) {
    throw new WebPushError('invalid-subscription', 'keys.auth must be 16 bytes as base64url');
  }
  return { url, publicKeyBytes, authenticationSecret };
}

/** Everything a request is built from, read and copied before anything is awaited. */
function snapshot(
  subscription: WebPushSubscription,
  payload: string | Uint8Array,
  options: SendWebPushOptions,
) {
  if (typeof options !== 'object' || options === null) {
    throw new WebPushError('invalid-option', 'The options are required');
  }
  const {
    vapid,
    timeToLiveSeconds = DEFAULT_TIME_TO_LIVE_SECONDS,
    urgency,
    topic,
    signal,
    fetch: send = fetch,
  } = options;
  if (
    !Number.isInteger(timeToLiveSeconds) ||
    timeToLiveSeconds < 0 ||
    timeToLiveSeconds > MAXIMUM_TIME_TO_LIVE_SECONDS
  ) {
    throw new WebPushError('invalid-option', 'timeToLiveSeconds must be a whole number of seconds');
  }
  if (urgency !== undefined && !URGENCIES.includes(urgency)) {
    throw new WebPushError('invalid-option', 'urgency must be very-low, low, normal or high');
  }
  if (topic !== undefined && !(typeof topic === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(topic))) {
    throw new WebPushError('invalid-option', 'topic must be 1 to 32 base64url characters');
  }
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new WebPushError('invalid-option', 'signal must be an AbortSignal');
  }
  if (typeof send !== 'function') {
    throw new WebPushError('invalid-option', 'fetch must be a function');
  }
  return {
    ...parseSubscription(subscription),
    plaintext: copyPayload(payload),
    identity: parseSigningIdentity(vapid),
    headers: {
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(timeToLiveSeconds),
      ...(urgency === undefined ? {} : { Urgency: urgency }),
      ...(topic === undefined ? {} : { Topic: topic }),
    },
    send,
    ...(signal === undefined ? {} : { signal }),
  };
}

async function importRecipient(
  publicKeyBytes: Uint8Array<ArrayBuffer>,
  authenticationSecret: Uint8Array<ArrayBuffer>,
): Promise<Recipient> {
  try {
    // The import rejects a point that is not on the curve (RFC 8291 section 7).
    const publicKey = await crypto.subtle.importKey(
      'raw',
      publicKeyBytes,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    return { publicKeyBytes, publicKey, authenticationSecret };
  } catch {
    throw new WebPushError('invalid-subscription', 'keys.p256dh is not a point on P-256');
  }
}

function resultOf(response: Response): PushResult {
  const { status } = response;
  if (status >= 200 && status < 300) return { outcome: 'delivered' };
  if (status === 404 || status === 410) return { outcome: 'gone', statusCode: status };
  if (status === 429 || (status >= 500 && status < 600)) {
    const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'), Date.now());
    return {
      outcome: 'retry-later',
      statusCode: status,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    };
  }
  return { outcome: 'rejected', statusCode: status };
}

/**
 * Encrypts `payload` for one subscription, signs the request and sends it once.
 *
 * @throws {@link WebPushError} before any request, for an endpoint, subscription, key, option or
 * payload it refuses. A failed or aborted request does not throw: it is a `retry-later` result.
 *
 * @example
 * ```ts
 * const result = await sendWebPush(subscription, JSON.stringify({ title: 'Reminder' }), {
 *   vapid: { publicKey, privateKey, subject: 'mailto:push@example.com' },
 * });
 * if (result.outcome === 'gone') await forget(subscription);
 * ```
 */
export async function sendWebPush(
  subscription: WebPushSubscription,
  payload: string | Uint8Array,
  options: SendWebPushOptions,
): Promise<PushResult> {
  const request = snapshot(subscription, payload, options);
  const recipient = await importRecipient(request.publicKeyBytes, request.authenticationSecret);
  const body = await encryptPayload(request.plaintext, recipient, await createMessageKeys());
  const authorization = await vapidAuthorization(request.identity, request.url.origin, Date.now());
  // Called as a bare function: the platform `fetch` refuses any other receiver.
  const { send } = request;
  let response: Response;
  try {
    response = await send(request.url.href, {
      method: 'POST',
      headers: { ...request.headers, Authorization: authorization },
      body,
      redirect: 'manual',
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch {
    // The error is dropped: it can name the endpoint.
    return { outcome: 'retry-later' };
  }
  // The body is not read. The status is already known, so releasing the body is not waited for,
  // and a failure to release it is not a failure to send.
  void response.body?.cancel().catch(() => {});
  return resultOf(response);
}
