/** Why `sendWebPush` refused to make a request. */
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
