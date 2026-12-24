/**
 * What a hibernatable socket carries while its object is out of memory.
 *
 * @module hibernating-attachment
 */

import { isPlainObject } from './json-schema-utilities.ts';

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
 * cookie or token.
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
  /** Keeps a copy of `value` with the socket. Throws when it is over the runtime's limit. */
  serializeAttachment(value: unknown): void;
};

function isSubscription(value: unknown): value is AttachedSubscription {
  return (
    isPlainObject(value) &&
    typeof value['id'] === 'string' &&
    typeof value['operation'] === 'string' &&
    'input' in value &&
    Number.isSafeInteger(value['after']) &&
    typeof value['caughtUp'] === 'boolean'
  );
}

/** Reads a stored attachment, or `undefined` when this version of the package cannot. */
export function readSocketAttachment(value: unknown): SocketAttachment | undefined {
  if (!isPlainObject(value) || value['backchannel'] !== 1 || !('session' in value)) {
    return undefined;
  }
  const subscriptions = value['subscriptions'];
  return Array.isArray(subscriptions) && subscriptions.every(isSubscription)
    ? (value as unknown as SocketAttachment)
    : undefined;
}

/**
 * Stores an attachment if it will still fit once every position has grown as large as it can.
 * Returns `false`, leaving the previous one in place, when it does not. The runtime decides what
 * fits: it measures its own serialization, which no string length predicts.
 */
export function storeSocketAttachment(
  socket: AttachmentSocket,
  attachment: SocketAttachment,
): boolean {
  try {
    socket.serializeAttachment({
      ...attachment,
      subscriptions: attachment.subscriptions.map((subscription) => ({
        ...subscription,
        after: Number.MAX_SAFE_INTEGER,
      })),
    });
  } catch {
    return false;
  }
  // The worst case fitted, so the real one does.
  socket.serializeAttachment(attachment);
  return true;
}
