/**
 * The live feed over a Durable Object's hibernatable WebSockets: what a socket carries with it
 * while the object is out of memory, and what an application calls on the server.
 *
 * Stage one of COR-3438: the types and the signatures. The functions below do nothing yet, so
 * their tests fail.
 *
 * @module hibernating-websocket
 */

/** The most bytes the runtime stores as one socket's attachment. */
export const SOCKET_ATTACHMENT_LIMIT_BYTES = 16_384;

/** A value that survives a structured clone and a JSON round trip unchanged. */
export type AttachmentValue =
  | null
  | boolean
  | number
  | string
  | readonly AttachmentValue[]
  | { readonly [key: string]: AttachmentValue };

/** One live subscription of a socket. */
export type AttachedSubscription = {
  /** The id its notifications carry. */
  readonly id: string;
  /** The catalog operation, dispatched again after a wake so that it is authorized again. */
  readonly operation: string;
  /** The operation's input as the client sent it. */
  readonly input: AttachmentValue;
  /** The newest sequence this socket is done with, or `-1`. */
  readonly after: number;
  /** Whether the replay-complete notification has been sent. */
  readonly caughtUp: boolean;
};

/**
 * Everything the object keeps about a socket across hibernation. Version 1. It holds no principal,
 * cookie or token: `session` is the application's own reference, which it turns back into a
 * principal after every wake.
 */
export type SocketAttachment = {
  /** The format version. A socket with any other value is closed so its client resubscribes. */
  readonly backchannel: 1;
  /** The application's reference to the session that opened the socket. Never a credential. */
  readonly session: AttachmentValue;
  /** The live subscriptions. */
  readonly subscriptions: readonly AttachedSubscription[];
};

/** The part of a hibernatable socket that holds its attachment. */
export type AttachmentSocket = {
  /** Keeps a copy of `value` with the socket. Throws when it is over the limit. */
  serializeAttachment(value: unknown): void;
};

/** The server's two calls on a hibernating live feed. */
export type HibernatingLiveFeed = {
  /**
   * Sends what the log holds to every subscribed socket. Call it after the transaction that
   * appended has returned. It waits until those writes are durable before it sends anything.
   */
  publish(): Promise<void>;
  /** Closes every socket carrying `tag`. Nothing is sent to them afterwards. */
  closeByTag(tag: string): void;
};

/** Reads a stored attachment, or `undefined` when this version of the package cannot. */
export function readSocketAttachment(_value: unknown): SocketAttachment | undefined {
  return undefined;
}

/**
 * Stores an attachment. Returns `false`, leaving the previous one in place, when it does not fit.
 */
export function storeSocketAttachment(
  _socket: AttachmentSocket,
  _attachment: SocketAttachment,
): boolean {
  return false;
}
