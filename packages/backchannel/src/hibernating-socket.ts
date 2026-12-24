/**
 * The runtime's side of a hibernatable socket: the parts the live feed uses, and the guarded
 * writes it makes to them.
 *
 * @module hibernating-socket
 */

import { LIVE_FEED_RESERVED_PREFIX, LIVE_FEED_SOCKET_TAG } from './client/live-feed-wire.ts';
import { faultToJsonRpcError } from './fault-to-json-rpc.ts';
import { JSON_RPC_VERSION, type JsonRpcId } from './json-rpc-protocol.ts';
import type { OperationFault } from './operation-fault.ts';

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

const MAX_APPLICATION_TAGS = 9;
const MAX_TAG_CHARACTERS = 256;

export const isOpen = (socket: HibernatableSocket): boolean => socket.readyState === 1;

export function send(socket: HibernatableSocket, frame: Record<string, unknown>): void {
  if (!isOpen(socket)) return;
  try {
    socket.send(JSON.stringify({ jsonrpc: JSON_RPC_VERSION, ...frame }));
  } catch {
    // The connection is gone. Its attachment goes with it, and the client resumes from its cursor.
  }
}

export function sendError(socket: HibernatableSocket, id: JsonRpcId, fault: OperationFault): void {
  send(socket, { id, error: faultToJsonRpcError(fault) });
}

export function closeSocket(socket: HibernatableSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}

export function assertApplicationTag(tag: string): void {
  if (
    tag.length === 0 ||
    tag.length > MAX_TAG_CHARACTERS ||
    tag === LIVE_FEED_SOCKET_TAG ||
    tag.startsWith(LIVE_FEED_RESERVED_PREFIX)
  ) {
    throw new RangeError(`"${tag.slice(0, 40)}" cannot be a socket tag`);
  }
}

export function assertApplicationTags(tags: readonly string[]): void {
  if (tags.length > MAX_APPLICATION_TAGS) throw new RangeError('A socket takes nine tags');
  tags.forEach(assertApplicationTag);
}

/**
 * Whether a page of this origin may open a socket here. A request with no `Origin` is not a page.
 * A page on the same host is refused only when it is less secure than the request: a proxy that
 * ends TLS hands on a plain request for a secure page.
 */
export function originAllowed(request: Request, allowed: readonly string[]): boolean {
  const origin = request.headers.get('origin');
  if (origin === null || allowed.includes(origin)) return true;
  try {
    const page = new URL(origin);
    const target = new URL(request.url);
    const downgraded = page.protocol === 'http:' && ['https:', 'wss:'].includes(target.protocol);
    return page.host === target.host && !downgraded;
  } catch {
    return false;
  }
}
