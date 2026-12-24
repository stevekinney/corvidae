/**
 * Why `sendWebPush` refused to make a request.
 *
 * - `endpoint-refused`: the endpoint is not an HTTPS URL to a public host.
 * - `invalid-option`: the options, or one of them, including an absent `vapid` and a bad
 *   `vapid.subject`. Only the two VAPID keys have their own code.
 * - `invalid-payload`: the payload is neither a string nor a `Uint8Array`.
 * - `invalid-subscription`: the subscription or its `keys`.
 * - `invalid-vapid-keys`: `vapid.publicKey` or `vapid.privateKey`.
 * - `payload-too-large`: the payload is over `MAXIMUM_PAYLOAD_BYTES`.
 */
export type WebPushErrorCode =
  | 'endpoint-refused'
  | 'invalid-option'
  | 'invalid-payload'
  | 'invalid-subscription'
  | 'invalid-vapid-keys'
  | 'payload-too-large';

/**
 * A request `sendWebPush` refused before sending anything. The message never carries the endpoint,
 * a key or the payload, and there is no `cause`: the errors underneath can carry their input.
 */
export class WebPushError extends Error {
  /** The reason, for a caller to branch on. */
  readonly code: WebPushErrorCode;

  /** Creates the error. `message` must not contain anything the caller passed in. */
  constructor(code: WebPushErrorCode, message: string) {
    super(message);
    this.name = 'WebPushError';
    this.code = code;
  }
}
