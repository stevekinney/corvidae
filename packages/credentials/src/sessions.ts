/**
 * One session service for every way of signing in, over shared storage or one Durable Object per
 * person. The cookie, the stored session and the Durable Object calls outlive a deployment, so a
 * change to any of them needs a new version and a reader for the old one, released before any
 * writer of the new one.
 *
 * @module credentials/sessions
 */
import { MAX_BATCH_OPERATIONS, storageConditionalBatch, type Storage } from '@lostgradient/storage';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const longestIdle = 30 * day;
const longestMaximum = 90 * day;
const recentProof = 10 * minute;
const maximumPersonIdBytes = 256;
const proofAttempts = 8;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const randomToken = (bytes: number) => base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
const personSegment = (personId: string) => base64Url(encoder.encode(personId));
const recordKey = (person: SessionPerson, sessionId: string) =>
  `${personPrefix(person)}${sessionId}`;
const personPrefix = ({ namespace, personId }: SessionPerson) =>
  `sessions:${namespace}:${personSegment(personId)}:`;

/** SHA-256 of the ASCII characters of the cookie's secret, not of the bytes they encode. */
async function hashSecret(secret: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings in a time that depends only on their length. */
function equalHash(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

// Cookies

/** A cookie whose name and flags follow from the public origin alone. */
export interface OriginCookie {
  /** The name on the wire: `__Host-<name>` for an `https:` origin, `<name>` for loopback `http:`. */
  readonly name: string;
  /**
   * The `Set-Cookie` value, exactly
   * `<name>=<value>; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=<seconds>`, without `Secure`
   * for loopback `http:`. Throws a `TypeError` for a value that is not a legal cookie value.
   */
  set(value: string, maximumAgeSeconds: number): string;
  /** The `Set-Cookie` value that removes the cookie: an empty value with `Max-Age=0`. */
  clear(): string;
  /** The value the request sent under this name, or `null` if none or several. */
  read(request: Request): string | null;
}

const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Decides a cookie from the public origin, never from request headers. The origin must be exactly
 * what `new URL(origin).origin` returns: `https:` with an ordinary host name or IP address, or
 * `http:` on `localhost`, `127.0.0.1` or `[::1]`. `name` is 1 to 64 of `A-Z a-z 0-9 _ -` and may
 * not start with `__`. Anything else throws a `TypeError`.
 */
export function originCookie(publicOrigin: string, name: string): OriginCookie {
  if (!URL.canParse(publicOrigin)) throw new TypeError('publicOrigin must be an origin');
  const url = new URL(publicOrigin);
  const secure = url.protocol === 'https:';
  const host = secure
    ? /^([a-z0-9_-]+(\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/.test(url.hostname)
    : url.protocol === 'http:' && loopbackHosts.includes(url.hostname);
  if (url.origin !== publicOrigin || !host)
    throw new TypeError('publicOrigin must be an HTTPS or loopback origin');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || name.startsWith('__'))
    throw new TypeError('Invalid cookie name');
  const wireName = secure ? `__Host-${name}` : name;
  const header = (value: string, maximumAgeSeconds: number) =>
    `${wireName}=${value}; Path=/; HttpOnly; SameSite=Lax;${secure ? ' Secure;' : ''} Max-Age=${maximumAgeSeconds}`;
  return Object.freeze({
    name: wireName,
    set(value: string, maximumAgeSeconds: number) {
      if (
        !/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/.test(value) ||
        !Number.isSafeInteger(maximumAgeSeconds) ||
        maximumAgeSeconds < 0
      )
        throw new TypeError('Invalid cookie value or lifetime');
      return header(value, maximumAgeSeconds);
    },
    clear: () => header('', 0),
    read(request: Request) {
      const matches = (request.headers.get('cookie') ?? '')
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part.startsWith(`${wireName}=`));
      return matches.length === 1 ? matches[0]!.slice(wireName.length + 1) : null;
    },
  });
}

/**
 * Whether a request may write. `true` when `Sec-Fetch-Site` is `same-origin`; without that header,
 * when `Origin` equals `publicOrigin`; without either header, only when there is no `Cookie` header.
 */
export function isSameOriginWrite(request: Request, publicOrigin: string): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin';
  const origin = request.headers.get('origin');
  if (origin !== null) return origin === publicOrigin;
  return !request.headers.has('cookie');
}

// The stored session

/** One way the person proved who they are. */
export interface SessionProof {
  /** The sign-in method: `oauth`, `passkey`, `recovery-code`, `email-code` or another name. */
  method: string;
  /** When they proved it, in epoch milliseconds. */
  at: number;
  /** The issuer address of an OAuth identity, never a short name. */
  provider?: string;
}

/**
 * One session as a store keeps it. The key is the person and the id, and neither ever changes while
 * the session lives. The record holds the hash of the cookie's secret and never the secret.
 */
export interface StoredSession {
  /** The format of this record. A reader treats any other version as no session. */
  version: 1;
  /** Starts at 1 and rises by one with each replacement. A replacement names the one it follows. */
  revision: number;
  /** 16 random bytes as base64url. It is not secret and nothing secret derives from it. */
  id: string;
  /** The application's id for the person. */
  personId: string;
  /**
   * SHA-256, as 64 lower-case hexadecimal digits, of the ASCII characters of the cookie's secret:
   * the 43 base64url characters themselves, not the 32 bytes they encode.
   */
  secretHash: string;
  /**
   * Exactly one entry for now, which every store and reader enforces. A second is a new version.
   * It is an array and not a tuple so that Workers RPC types carry it unchanged.
   */
  proofs: SessionProof[];
  /** When the session started, in epoch milliseconds. Proving again does not move it. */
  createdAt: number;
  /** When its use was last recorded or it was proven, in epoch milliseconds. */
  lastActiveAt: number;
  /** When it ends unless renewed, in epoch milliseconds. A purge reads only this. */
  expiresAt: number;
  /** The device, as the application named it at the start, or an empty string. */
  label: string;
  /** Where the person was, when the application says. */
  place?: string;
  /** Recorded only when the application gives one. */
  workspaceId?: string;
}

/**
 * A row this release cannot read, such as one a later version wrote. It is nobody's session, but it
 * is there: an ending removes it, a read back counts it, and a purge leaves it.
 */
export interface UnreadableSession {
  /** The id in the row's key. */
  id: string;
  /** Tells it apart from a {@link StoredSession}. */
  unreadable: true;
}

/** What a store holds under one key. */
export type SessionEntry = StoredSession | UnreadableSession;

const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown) => value === undefined || isText(value);

function isProof(value: unknown): value is SessionProof {
  if (typeof value !== 'object' || value === null) return false;
  const proof = value as Record<string, unknown>;
  return (
    isText(proof['method']) &&
    proof['method'] !== '' &&
    Number.isFinite(proof['at']) &&
    isOptionalText(proof['provider'])
  );
}

function isStoredSession(
  value: unknown,
  person: SessionPerson,
  id: string,
): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const proofs = record['proofs'];
  return (
    record['version'] === 1 &&
    Number.isSafeInteger(record['revision']) &&
    record['id'] === id &&
    record['personId'] === person.personId &&
    isText(record['secretHash']) &&
    /^[0-9a-f]{64}$/.test(record['secretHash']) &&
    Array.isArray(proofs) &&
    proofs.length === 1 &&
    isProof(proofs[0]) &&
    Number.isFinite(record['createdAt']) &&
    Number.isFinite(record['lastActiveAt']) &&
    Number.isFinite(record['expiresAt']) &&
    isText(record['label']) &&
    isOptionalText(record['place']) &&
    isOptionalText(record['workspaceId'])
  );
}

const entryOf = (value: unknown, person: SessionPerson, id: string): SessionEntry =>
  isStoredSession(value, person, id) ? value : { id, unreadable: true };

const isReadable = (entry: SessionEntry | null): entry is StoredSession =>
  entry !== null && !('unreadable' in entry);

function requireOneProof(session: StoredSession): void {
  if (session.proofs.length !== 1) throw new TypeError('A session holds exactly one proof');
}

// The store interface

/** Whose sessions a store call concerns. */
export interface SessionPerson {
  /** The service's cookie name, so two services can share one store. */
  namespace: string;
  /** The application's id for the person. */
  personId: string;
}

/** Which of one person's sessions to remove. */
export type SessionSelection =
  | { scope: 'one'; sessionId: string }
  | { scope: 'others'; keepSessionId: string }
  | { scope: 'all' };

/** A session that a store removed. */
export interface RemovedSession {
  /** The person it belonged to. */
  personId: string;
  /** Its id. */
  sessionId: string;
}

/**
 * Where sessions live. Two rules keep an ended session ended: `replace` writes only over the exact
 * revision it follows, and `create` only fills a place that was never used, so nothing but `create`
 * with a new random id can ever bring a key into being. Every method rejects when the store fails,
 * and a rejected write may still have landed.
 */
export interface SessionStore {
  /** Writes a new session. `false`, writing nothing, when that id exists. */
  create(namespace: string, session: StoredSession): Promise<boolean>;
  /** What the key holds, or `null` when it holds nothing. */
  read(person: SessionPerson, sessionId: string): Promise<SessionEntry | null>;
  /** Everything one person's keys hold, expired and unreadable rows included. */
  list(person: SessionPerson): Promise<SessionEntry[]>;
  /**
   * Writes `next` only over a readable record whose revision is `next.revision - 1`. `false`,
   * writing nothing, when the session is gone or has moved on.
   */
  replace(namespace: string, next: StoredSession): Promise<boolean>;
  /**
   * Removes the selected rows, whatever their revision or format, and returns the ids it removed.
   * Every session whose `create` resolved before this call began is selected or kept.
   */
  remove(person: SessionPerson, selection: SessionSelection): Promise<string[]>;
  /**
   * Removes the readable sessions of `namespace` whose `expiresAt` is at or before `now`, and none
   * renewed since the store read it. It calls `removed` for each session as it goes, so that a
   * purge that rejects part way has already named what it removed. A store that purges itself has
   * no such method.
   */
  purge?(namespace: string, now: number, removed: (session: RemovedSession) => void): Promise<void>;
}

const selects = (selection: SessionSelection, id: string) =>
  selection.scope === 'all' ||
  (selection.scope === 'one' ? id === selection.sessionId : id !== selection.keepSessionId);

function requireSessionStorage(storage: Storage): void {
  const capabilities = storage.capabilities();
  if (
    !storage.conditionalBatch ||
    !capabilities.conditionalBatch ||
    !capabilities.atomicBatch ||
    capabilities.readAfterWrite !== 'linearizable' ||
    capabilities.scanConsistency !== 'snapshot'
  )
    throw new TypeError(
      'Sessions need storage with atomic conditional batches, linearizable reads and snapshot scans',
    );
}

/**
 * A store over shared storage. Each value is a {@link StoredSession} as UTF-8 JSON under
 * `sessions:<namespace>:<person>:<session id>`, where `<person>` is base64url. Throws a `TypeError`
 * at once unless `storage` has `conditionalBatch`, reports `conditionalBatch` and `atomicBatch`,
 * reports `readAfterWrite` as `linearizable` and `scanConsistency` as `snapshot`. It also uses
 * `get`, `scan` and `batch`.
 */
export function storageSessions(storage: Storage): SessionStore {
  requireSessionStorage(storage);
  const encode = (session: StoredSession) => encoder.encode(JSON.stringify(session));
  const decode = (bytes: Uint8Array, person: SessionPerson, id: string): SessionEntry => {
    try {
      return entryOf(JSON.parse(decoder.decode(bytes)), person, id);
    } catch {
      return { id, unreadable: true };
    }
  };
  const rows = async (prefix: string) => {
    const found: [string, Uint8Array][] = [];
    for await (const row of storage.scan(prefix)) found.push(row);
    return found;
  };
  const absent = (key: string) => ({ key, expectedValue: null });
  return {
    async create(namespace, session) {
      requireOneProof(session);
      const key = recordKey({ namespace, personId: session.personId }, session.id);
      const value = encode(session);
      return storageConditionalBatch(storage, [absent(key)], [{ type: 'put', key, value }]);
    },
    async read(person, sessionId) {
      const bytes = await storage.get(recordKey(person, sessionId));
      return bytes ? decode(bytes, person, sessionId) : null;
    },
    async list(person) {
      const prefix = personPrefix(person);
      const found = await rows(prefix);
      return found.map(([key, bytes]) => decode(bytes, person, key.slice(prefix.length)));
    },
    async replace(namespace, next) {
      requireOneProof(next);
      const { id, revision } = next;
      const person = { namespace, personId: next.personId };
      const key = recordKey(person, id);
      // Encoded before the first await, so a later change to the caller's object is not written.
      const value = encode(next);
      const bytes = await storage.get(key);
      if (!bytes) return false;
      const current = decode(bytes, person, id);
      if (!isReadable(current) || current.revision !== revision - 1) return false;
      return storageConditionalBatch(
        storage,
        [{ key, expectedValue: bytes }],
        [{ type: 'put', key, value }],
      );
    },
    async remove(person, selection) {
      person = { ...person };
      selection = { ...selection };
      const prefix = personPrefix(person);
      let ids: string[];
      if (selection.scope === 'one') {
        ids = (await storage.get(recordKey(person, selection.sessionId)))
          ? [selection.sessionId]
          : [];
      } else {
        const found = await rows(prefix);
        ids = found.map(([key]) => key.slice(prefix.length)).filter((id) => selects(selection, id));
      }
      for (let offset = 0; offset < ids.length; offset += MAX_BATCH_OPERATIONS)
        await storage.batch(
          ids
            .slice(offset, offset + MAX_BATCH_OPERATIONS)
            .map((id) => ({ type: 'delete', key: recordKey(person, id) })),
        );
      return ids;
    },
    async purge(namespace, now, removed) {
      const prefix = `sessions:${namespace}:`;
      for (const [key, bytes] of await rows(prefix)) {
        const [segment, id] = key.slice(prefix.length).split(':');
        const personId = personFromSegment(segment ?? '');
        if (personId === null || id === undefined) continue;
        const entry = decode(bytes, { namespace, personId }, id);
        if (!isReadable(entry) || entry.expiresAt > now) continue;
        let deleted: boolean;
        try {
          deleted = await storageConditionalBatch(
            storage,
            [{ key, expectedValue: bytes }],
            [{ type: 'delete', key }],
          );
        } catch (error) {
          // The delete may have landed, and no later purge would find the row. One that cannot be
          // read back is named too: closing a live connection too often is safe.
          const left = await storage.get(key).catch(() => null);
          if (left === null) removed({ personId, sessionId: id });
          throw error;
        }
        if (deleted) removed({ personId, sessionId: id });
      }
    },
  };
}

/** The person id a key or cookie segment encodes, or `null` unless it encodes one canonically. */
function personFromSegment(segment: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const binary = atob(segment.replaceAll('-', '+').replaceAll('_', '/'));
    const personId = decoder.decode(Uint8Array.from(binary, (byte) => byte.charCodeAt(0)));
    return personSegment(personId) === segment ? personId : null;
  } catch {
    return null;
  }
}

// The Durable Object interface

type SessionObjectRequest =
  | { type: 'create'; namespace: string; session: StoredSession }
  | { type: 'read'; person: SessionPerson; sessionId: string }
  | { type: 'list'; person: SessionPerson }
  | { type: 'replace'; namespace: string; session: StoredSession }
  | { type: 'remove'; person: SessionPerson; selection: SessionSelection };

/**
 * What a `durableObjectSessions` store sends to a person's object. Each call runs in one storage
 * transaction. The object refuses a version it does not know, so release objects that read a new
 * version before callers that send it.
 */
export type SessionObjectCall = SessionObjectRequest & { version: 1 };

/** The answer to each {@link SessionObjectCall}, in the version of the call it answers. */
export type SessionObjectReply = { version: 1 } & (
  | { type: 'create'; written: boolean }
  | { type: 'replace'; written: boolean }
  | { type: 'read'; session: SessionEntry | null }
  | { type: 'list'; sessions: SessionEntry[] }
  | { type: 'remove'; sessionIds: string[] }
);

/** The one method the application's Durable Object class adds, called over RPC. */
export interface SessionObjectStub {
  /** Passes a call to {@link SessionObject.call} inside the person's object. */
  sessions(call: SessionObjectCall): Promise<SessionObjectReply>;
}

/**
 * A store over one object per person. `find` returns the stub for a person, such as
 * `(personId) => namespace.get(namespace.idFromName(personId))`.
 */
export function durableObjectSessions(find: (personId: string) => SessionObjectStub): SessionStore {
  const send = async <Type extends SessionObjectReply['type']>(
    personId: string,
    request: SessionObjectRequest & { type: Type },
  ) => {
    const reply = await find(personId).sessions({ ...request, version: 1 });
    if (reply.version !== 1 || reply.type !== request.type)
      throw new Error('Unexpected reply from the session object');
    return reply as Extract<SessionObjectReply, { type: Type }>;
  };
  return {
    async create(namespace, session) {
      requireOneProof(session);
      const reply = await send(session.personId, { type: 'create', namespace, session });
      return reply.written;
    },
    async read(person, sessionId) {
      const reply = await send(person.personId, { type: 'read', person, sessionId });
      return reply.session;
    },
    async list(person) {
      const reply = await send(person.personId, { type: 'list', person });
      return reply.sessions;
    },
    async replace(namespace, session) {
      requireOneProof(session);
      const reply = await send(session.personId, { type: 'replace', namespace, session });
      return reply.written;
    },
    async remove(person, selection) {
      const reply = await send(person.personId, { type: 'remove', person, selection });
      return reply.sessionIds;
    },
  };
}

/** The part of `ctx.storage` the object half uses. SQLite-backed and key-value classes both have it. */
export interface SessionObjectStorage extends SessionObjectTransaction {
  /** Runs `change` atomically. */
  transaction<Result>(
    change: (transaction: SessionObjectTransaction) => Promise<Result>,
  ): Promise<Result>;
  /** When the object's one alarm is set to run, or `null`. */
  getAlarm(): Promise<number | null>;
  /** Sets the object's one alarm. */
  setAlarm(time: number): Promise<void>;
}

/** The key-value reads and writes of `ctx.storage` that the object half uses. */
export interface SessionObjectTransaction {
  /** One value. */
  get(key: string): Promise<unknown>;
  /** Writes one value. */
  put(key: string, value: unknown): Promise<void>;
  /** Removes one value. */
  delete(key: string): Promise<boolean>;
  /** Every value under a prefix. */
  list(options: { prefix: string }): Promise<Map<string, unknown>>;
}

/**
 * The half the application runs inside its object class. It keeps one value for each session, the
 * {@link StoredSession} object itself, under `sessions:<namespace>:<person>:<session id>`, where
 * `<person>` is the person's id as base64url of its UTF-8. The class leaves `sessions:` keys alone.
 */
export interface SessionObject {
  /**
   * Serves one call. Before writing a session it sets the object's alarm to that session's expiry,
   * unless an earlier alarm is already set, and writes nothing if it cannot.
   */
  call(call: SessionObjectCall): Promise<SessionObjectReply>;
  /**
   * Removes expired sessions, then sets the alarm for the next expiry unless an earlier one is set.
   * Returns that expiry, or `null` when no readable session remains, so a class with its own use
   * for the alarm can set the earlier of the two. It rejects when the next alarm cannot be set,
   * after telling the listener what it removed, so that the platform runs it again. `null` says
   * only what this run read: a session started meanwhile has set the alarm, so a class only moves
   * the alarm earlier from this value, and never clears or overwrites it.
   */
  alarm(): Promise<number | null>;
}

/** Options of the object half. */
export interface SessionObjectOptions {
  /** Called after an alarm removes expired sessions. */
  onSessionsEnded?: SessionsEndedListener;
  /** Receives a failure of `onSessionsEnded`. Defaults to `console.error`. */
  reportError?: (error: unknown) => void;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

async function listEntries(storage: SessionObjectTransaction, person: SessionPerson) {
  const prefix = personPrefix(person);
  const found = await storage.list({ prefix });
  return [...found].map(([key, value]) => entryOf(value, person, key.slice(prefix.length)));
}

async function createInObject(
  storage: SessionObjectStorage,
  namespace: string,
  session: StoredSession,
): Promise<boolean> {
  requireOneProof(session);
  const key = recordKey({ namespace, personId: session.personId }, session.id);
  return storage.transaction(async (transaction) => {
    if ((await transaction.get(key)) !== undefined) return false;
    await transaction.put(key, session);
    return true;
  });
}

async function replaceInObject(
  storage: SessionObjectStorage,
  namespace: string,
  next: StoredSession,
): Promise<boolean> {
  requireOneProof(next);
  const person = { namespace, personId: next.personId };
  const key = recordKey(person, next.id);
  return storage.transaction(async (transaction) => {
    const current = entryOf(await transaction.get(key), person, next.id);
    if (!isReadable(current) || current.revision !== next.revision - 1) return false;
    await transaction.put(key, next);
    return true;
  });
}

async function removeFromObject(
  storage: SessionObjectStorage,
  person: SessionPerson,
  selection: SessionSelection,
): Promise<string[]> {
  return storage.transaction(async (transaction) => {
    const found = await listEntries(transaction, person);
    const ids = found.map(({ id }) => id).filter((id) => selects(selection, id));
    for (const id of ids) await transaction.delete(recordKey(person, id));
    return ids;
  });
}

/** Creates the object half over `ctx.storage`. */
export function sessionObject(
  storage: SessionObjectStorage,
  options: SessionObjectOptions = {},
): SessionObject {
  const { onSessionsEnded, reportError = console.error, now = Date.now } = options;
  const arm = async (time: number) => {
    const current = await storage.getAlarm();
    if (current === null || current > time) await storage.setAlarm(time);
  };
  return {
    async call(call) {
      const version: unknown = call.version;
      if (version !== 1) throw new TypeError('Unknown session call version');
      switch (call.type) {
        case 'create':
        case 'replace': {
          const change = call.type === 'create' ? createInObject : replaceInObject;
          // The alarm first, so that no session is stored without one. An alarm for a write that
          // then fails or loses finds nothing of it and moves on to the next expiry.
          await arm(call.session.expiresAt);
          const written = await change(storage, call.namespace, call.session);
          return { version: 1, type: call.type, written };
        }
        case 'read': {
          const value = await storage.get(recordKey(call.person, call.sessionId));
          const session = value === undefined ? null : entryOf(value, call.person, call.sessionId);
          return { version: 1, type: 'read', session };
        }
        case 'list':
          return { version: 1, type: 'list', sessions: await listEntries(storage, call.person) };
        case 'remove': {
          const sessionIds = await removeFromObject(storage, call.person, call.selection);
          return { version: 1, type: 'remove', sessionIds };
        }
      }
    },
    async alarm() {
      const time = now();
      const { removed, next } = await storage.transaction(async (transaction) => {
        const gone: RemovedSession[] = [];
        let soonest: number | null = null;
        for (const [key, value] of await transaction.list({ prefix: 'sessions:' })) {
          const [, namespace, segment, id] = key.split(':');
          const personId = personFromSegment(segment ?? '');
          if (namespace === undefined || personId === null || id === undefined) continue;
          if (!isStoredSession(value, { namespace, personId }, id)) continue;
          if (value.expiresAt <= time) {
            await transaction.delete(key);
            gone.push({ personId, sessionId: id });
          } else if (soonest === null || value.expiresAt < soonest) soonest = value.expiresAt;
        }
        return { removed: gone, next: soonest };
      });
      // The platform's retry finds nothing left to report, so tell the listener even when this
      // rejects.
      try {
        if (next !== null) await arm(next);
      } finally {
        await notifyRemoved(removed, onSessionsEnded, reportError);
      }
      return next;
    },
  };
}

// The service

/** Told after sessions are removed, so the application can close their live connections. */
export type SessionsEndedListener = (ended: {
  personId: string;
  sessionIds: string[];
}) => void | Promise<void>;

async function notify(
  personId: string,
  sessionIds: string[],
  listener: SessionsEndedListener | undefined,
  reportError: (error: unknown) => void,
): Promise<void> {
  if (!listener || sessionIds.length === 0) return;
  try {
    await listener({ personId, sessionIds });
  } catch (error) {
    reportError(error);
  }
}

async function notifyRemoved(
  removed: RemovedSession[],
  listener: SessionsEndedListener | undefined,
  reportError: (error: unknown) => void,
): Promise<void> {
  for (const [personId, group] of Map.groupBy(removed, (session) => session.personId))
    await notify(
      personId,
      group.map((session) => session.sessionId),
      listener,
      reportError,
    );
}

/** How long sessions last. Each may only be shortened. */
export interface SessionLifetimes {
  /** A session ends this long after its last recorded use. At most, and by default, 30 days. */
  idleMilliseconds?: number;
  /** A session ends this long after it started. At most, and by default, 90 days. */
  maximumMilliseconds?: number;
  /**
   * Whether a lookup renews. A lookup records a use once a sixtieth of the idle lifetime, or an
   * hour if that is shorter, has passed since the last recorded one, so a session ends at most
   * that much sooner than the idle lifetime after its last use. Without renewal a lookup writes
   * nothing. Defaults to `true`.
   */
  renew?: boolean;
}

/** Options of {@link createSessions}. */
export interface SessionsOptions {
  /** The one public origin, which alone decides the cookie. */
  publicOrigin: string;
  /** Each application chooses its own, because `localhost` cookies are shared across ports. */
  cookieName: string;
  /** From {@link storageSessions} or {@link durableObjectSessions}. */
  store: SessionStore;
  /** Shorter lifetimes, or no renewal. */
  lifetimes?: SessionLifetimes;
  /** Told whenever sessions are signed out, ended or purged. A failure does not undo anything. */
  onSessionsEnded?: SessionsEndedListener;
  /** Receives failures that do not fail the request. Defaults to `console.error`. */
  reportError?: (error: unknown) => void;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

/** A live session as the application sees it: the stored record without its hash or revision. */
export type Session = Omit<StoredSession, 'version' | 'revision' | 'secretHash'>;

/** A session in a list, in the shared shape. The authentication service adds `providerLabel`. */
export interface SessionSummary {
  /** The session's id, which ends it. */
  id: string;
  /** The method of its proof. */
  method: string;
  /** The issuer address of an OAuth identity. */
  provider?: string;
  /** The device. */
  label: string;
  /** Where the person was. */
  place?: string;
  /** ISO 8601. */
  lastActiveAt: string;
  /** Whether this is the session asking. */
  current: boolean;
}

/**
 * What the application knows about a sign-in beyond the person and method. The service never reads
 * any of it from request headers.
 */
export interface SessionDetails {
  /** The issuer address of an OAuth identity. */
  provider?: string;
  /** The device. */
  label?: string;
  /** Where the person was. */
  place?: string;
  /** The workspace, when the application has one. */
  workspaceId?: string;
}

/** A session with the `Set-Cookie` value that carries its secret. */
export interface IssuedSession {
  /** The session. */
  session: Session;
  /** Send this on the response. */
  setCookie: string;
}

/** What an MCP issuer needs from a signed-in request. The application adds `signIn` and the rest. */
export interface IssuerSession {
  /** The person's id. */
  subject: string;
  /** The session's workspace, or the person's id. */
  tenant: string;
  /** Ties a consent form to this session. It is the session's id, so proving again keeps it. */
  binding: string;
  /** When the person last proved who they are, in epoch milliseconds. */
  signedInAt: number;
  /**
   * Looks the session up again by its id, without renewing it. `false` once it has ended or
   * expired. A session proven again is still signed in. Rejects when the store cannot be read.
   */
  stillSignedIn(): Promise<boolean>;
}

/**
 * The session service. Its cookie's value is `<person>.<session id>.<secret>`: the person's id as
 * base64url of its UTF-8, the session id, and 32 random bytes as base64url. A store that fails to
 * read makes a method reject; it never reports a person as signed out or signed in.
 */
export interface Sessions {
  /** The session cookie's rule. */
  readonly cookie: OriginCookie;
  /**
   * Starts a session. Throws a `TypeError` for an empty method, or a person id that is empty, not
   * well-formed Unicode, or longer than 256 bytes of UTF-8. That limit holds any OpenID Connect
   * `sub` and keeps the cookie under 500 bytes.
   */
  start(personId: string, method: string, details?: SessionDetails): Promise<IssuedSession>;
  /**
   * The request's session, renewed when due. `setCookie` is set only when this lookup renewed. A
   * renewal response that reaches the browser after a later proof's response puts the old cookie
   * back, and the person signs in again.
   */
  lookup(request: Request): Promise<{ session: Session; setCookie: string | null } | null>;
  /**
   * Replaces the request's session proof and secret in one write, so the old cookie stops working
   * as the new one starts. `personId` is who just proved it: when the request's session belongs to
   * anyone else, nothing changes. The id and start time stay. `null` when nothing changed.
   */
  proveAgain(
    request: Request,
    personId: string,
    method: string,
    details?: Pick<SessionDetails, 'provider'>,
  ): Promise<IssuedSession | null>;
  /** The person's live sessions. */
  list(personId: string, currentSessionId?: string): Promise<SessionSummary[]>;
  /**
   * Ends one session. The caller must already know the person may end it. Every ending reads the
   * person's sessions before it removes any, so a failed read rejects it and writes nothing, and
   * after a lost reply the listener is told the ids that read found. It removes a row this release
   * cannot read, too. An id the person does not hold ends nothing and tells nothing.
   */
  end(personId: string, sessionId: string): Promise<void>;
  /** Ends every session of the person but one, unreadable rows included. */
  endOthers(personId: string, keepSessionId: string): Promise<void>;
  /** Ends every session of the person, unreadable rows included. */
  endAll(personId: string): Promise<void>;
  /**
   * Ends the request's session, if its cookie's secret matches, and returns the clearing
   * `Set-Cookie` value. A row this release cannot read is removed without that check, so that no
   * later release honors a session the person signed out of.
   */
  signOut(request: Request): Promise<string>;
  /**
   * Removes expired sessions from a store that can, keeping rows it cannot read. Rejects with a
   * `TypeError` over a Durable Object store, whose alarm does it.
   */
  purge(): Promise<void>;
  /** The identity for the MCP issuer, for a session made by any method. It never renews. */
  issuerSession(request: Request): Promise<IssuerSession | null>;
}

interface Credential {
  personId: string;
  sessionId: string;
  secret: string;
}

interface Service {
  cookie: OriginCookie;
  namespace: string;
  store: SessionStore;
  idle: number;
  maximum: number;
  renew: boolean;
  now: () => number;
  listener: SessionsEndedListener | undefined;
  reportError: (error: unknown) => void;
}

function lifetime(value: number | undefined, longest: number): number {
  if (value === undefined) return longest;
  if (!Number.isSafeInteger(value) || value <= 0 || value > longest)
    throw new TypeError('A session lifetime may only be shortened');
  return value;
}

function requirePersonId(personId: string): void {
  const valid =
    typeof personId === 'string' &&
    personId !== '' &&
    personId.isWellFormed() &&
    encoder.encode(personId).length <= maximumPersonIdBytes;
  if (!valid) throw new TypeError('Invalid person id');
}

function requireMethod(method: string): void {
  if (typeof method !== 'string' || method === '') throw new TypeError('A method is required');
}

/** `{ [key]: value }`, or nothing for a value left out or passed as `null` by an untyped caller. */
const optional = <Key extends string>(key: Key, value: string | null | undefined) =>
  (value === undefined || value === null ? {} : { [key]: value }) as Partial<Record<Key, string>>;

function credentialOf(service: Service, request: Request): Credential | null {
  const parts = service.cookie.read(request)?.split('.');
  if (parts?.length !== 3) return null;
  const [segment, sessionId, secret] = parts as [string, string, string];
  const personId = personFromSegment(segment);
  if (personId === null || !/^[\w-]{22}$/.test(sessionId) || !/^[\w-]{43}$/.test(secret))
    return null;
  return { personId, sessionId, secret };
}

const expiry = (service: Service, createdAt: number, lastActiveAt: number) =>
  Math.min(lastActiveAt + service.idle, createdAt + service.maximum);

/** When a stored session ends under the stored time and the lifetimes now configured. */
const endsAt = (service: Service, stored: StoredSession) =>
  Math.min(stored.expiresAt, expiry(service, stored.createdAt, stored.lastActiveAt));

const isLive = (service: Service, stored: StoredSession) => service.now() < endsAt(service, stored);

function sessionOf(service: Service, stored: StoredSession): Session {
  const { version: _version, revision: _revision, secretHash: _hash, ...session } = stored;
  return {
    ...session,
    proofs: session.proofs.map((proof) => ({ ...proof })),
    expiresAt: endsAt(service, stored),
  };
}

function issued(service: Service, stored: StoredSession, secret: string): IssuedSession {
  const value = `${personSegment(stored.personId)}.${stored.id}.${secret}`;
  const seconds = Math.max(0, Math.floor((endsAt(service, stored) - service.now()) / 1000));
  return { session: sessionOf(service, stored), setCookie: service.cookie.set(value, seconds) };
}

const personOf = (service: Service, personId: string): SessionPerson => ({
  namespace: service.namespace,
  personId,
});

async function authenticate(
  service: Service,
  credential: Credential,
): Promise<StoredSession | null> {
  const { personId, sessionId, secret } = credential;
  const entry = await service.store.read(personOf(service, personId), sessionId);
  if (!isReadable(entry) || !equalHash(entry.secretHash, await hashSecret(secret))) return null;
  return isLive(service, entry) ? entry : null;
}

async function start(
  service: Service,
  personId: string,
  method: string,
  details: SessionDetails,
): Promise<IssuedSession> {
  const { provider, label, place, workspaceId } = details;
  requirePersonId(personId);
  requireMethod(method);
  const time = service.now();
  const secret = randomToken(32);
  const record: StoredSession = {
    version: 1,
    revision: 1,
    id: randomToken(16),
    personId,
    secretHash: await hashSecret(secret),
    proofs: [{ method, at: time, ...optional('provider', provider) }],
    createdAt: time,
    lastActiveAt: time,
    expiresAt: expiry(service, time, time),
    label: label ?? '',
    ...optional('place', place),
    ...optional('workspaceId', workspaceId),
  };
  let written: boolean;
  try {
    written = await service.store.create(service.namespace, record);
  } catch (error) {
    // The write may have landed. Only this call holds the secret, so read it back.
    const stored = await service.store
      .read(personOf(service, personId), record.id)
      .catch(() => null);
    if (!isReadable(stored) || stored.secretHash !== record.secretHash) throw error;
    written = true;
  }
  if (!written) throw new Error('Session collision');
  return issued(service, record, secret);
}

/** Records a use of `current`, and answers as the lookup that found it. */
async function renewSession(service: Service, current: StoredSession, credential: Credential) {
  const time = service.now();
  const next: StoredSession = {
    ...current,
    revision: current.revision + 1,
    lastActiveAt: time,
    expiresAt: expiry(service, current.createdAt, time),
  };
  const unrenewed = { session: sessionOf(service, current), setCookie: null };
  const renewed = () => issued(service, next, credential.secret);
  try {
    if (await service.store.replace(service.namespace, next)) return renewed();
  } catch (error) {
    service.reportError(error);
    let stored: SessionEntry | null;
    try {
      stored = await service.store.read(personOf(service, current.personId), current.id);
    } catch {
      return unrenewed;
    }
    if (!isReadable(stored) || stored.secretHash !== current.secretHash) return null;
    const landed = stored.revision === next.revision && stored.lastActiveAt === time;
    return landed ? renewed() : unrenewed;
  }
  // Another write got there first: it renewed, proved or ended the session.
  const again = await authenticate(service, credential);
  return again ? { session: sessionOf(service, again), setCookie: null } : null;
}

async function lookup(service: Service, request: Request) {
  const credential = credentialOf(service, request);
  const current = credential && (await authenticate(service, credential));
  if (!credential || !current) return null;
  const interval = Math.min(hour, Math.floor(service.idle / 60));
  if (!service.renew || service.now() - current.lastActiveAt < interval)
    return { session: sessionOf(service, current), setCookie: null };
  return renewSession(service, current, credential);
}

/** Reads a proof's row after its write failed, trying twice. */
async function readBack(service: Service, person: SessionPerson, sessionId: string) {
  try {
    return await service.store.read(person, sessionId);
  } catch {
    return service.store.read(person, sessionId);
  }
}

/** Writes a proof. `null` when the write lost, so the caller should read again. */
async function writeProof(
  service: Service,
  next: StoredSession,
): Promise<'written' | 'lost' | 'gone'> {
  try {
    return (await service.store.replace(service.namespace, next)) ? 'written' : 'lost';
  } catch (error) {
    const person = personOf(service, next.personId);
    const stored = await readBack(service, person, next.id).catch(() => {
      throw error;
    });
    if (stored === null) return 'gone';
    if (isReadable(stored) && stored.secretHash === next.secretHash) return 'written';
    throw error;
  }
}

async function proveAgain(
  service: Service,
  credential: Credential,
  method: string,
  provider: string | undefined,
): Promise<IssuedSession | null> {
  // Each lost write means another one landed; the bound stops a store that always refuses.
  for (let attempt = 0; attempt < proofAttempts; attempt += 1) {
    const current = await authenticate(service, credential);
    if (!current) return null;
    const time = service.now();
    const secret = randomToken(32);
    const next: StoredSession = {
      ...current,
      revision: current.revision + 1,
      secretHash: await hashSecret(secret),
      proofs: [{ method, at: time, ...optional('provider', provider) }],
      lastActiveAt: time,
      expiresAt: expiry(service, current.createdAt, time),
    };
    const outcome = await writeProof(service, next);
    if (outcome === 'written') return issued(service, next, secret);
    if (outcome === 'gone') return null;
  }
  throw new Error('The session store refused every write');
}

/** Removes the selected rows after reading them, and tells the listener what is gone. */
async function endSelected(
  service: Service,
  personId: string,
  selection: SessionSelection,
): Promise<void> {
  requirePersonId(personId);
  const person = personOf(service, personId);
  const tell = (ids: string[]) => notify(personId, ids, service.listener, service.reportError);
  const before = await service.store.list(person);
  const targets = before.map(({ id }) => id).filter((id) => selects(selection, id));
  let removed: string[];
  try {
    removed = await service.store.remove(person, selection);
  } catch (error) {
    let after: SessionEntry[];
    try {
      after = await service.store.list(person);
    } catch {
      // Closing a live connection too often is safe; missing one is not.
      await tell(targets);
      throw error;
    }
    // A row that cannot be read is still there.
    const present = new Set(after.map(({ id }) => id));
    await tell(targets.filter((id) => !present.has(id)));
    if (targets.some((id) => present.has(id))) throw error;
    return;
  }
  await tell(removed);
}

async function signOut(service: Service, request: Request): Promise<string> {
  const credential = credentialOf(service, request);
  if (credential) {
    const { personId, sessionId, secret } = credential;
    const entry = await service.store.read(personOf(service, personId), sessionId);
    const theirs =
      entry !== null &&
      (!isReadable(entry) || equalHash(entry.secretHash, await hashSecret(secret)));
    if (theirs) await endSelected(service, personId, { scope: 'one', sessionId });
  }
  return service.cookie.clear();
}

async function listSessions(
  service: Service,
  personId: string,
  currentSessionId: string | undefined,
): Promise<SessionSummary[]> {
  requirePersonId(personId);
  const entries = await service.store.list(personOf(service, personId));
  return entries
    .filter(isReadable)
    .filter((stored) => isLive(service, stored))
    .map((stored) => {
      const { method, provider } = stored.proofs[0]!;
      return {
        id: stored.id,
        method,
        ...optional('provider', provider),
        label: stored.label,
        ...optional('place', stored.place),
        lastActiveAt: new Date(stored.lastActiveAt).toISOString(),
        current: stored.id === currentSessionId,
      };
    });
}

async function issuerSession(service: Service, request: Request): Promise<IssuerSession | null> {
  const credential = credentialOf(service, request);
  const current = credential && (await authenticate(service, credential));
  if (!current) return null;
  const { id, personId, workspaceId } = current;
  return {
    subject: personId,
    tenant: workspaceId ?? personId,
    binding: id,
    signedInAt: current.proofs[0]!.at,
    async stillSignedIn() {
      const entry = await service.store.read(personOf(service, personId), id);
      return isReadable(entry) && isLive(service, entry);
    },
  };
}

/** Creates the session service. */
export function createSessions(options: SessionsOptions): Sessions {
  const { publicOrigin, cookieName, store, onSessionsEnded } = options;
  const { idleMilliseconds, maximumMilliseconds, renew = true } = options.lifetimes ?? {};
  const service: Service = {
    cookie: originCookie(publicOrigin, cookieName),
    namespace: cookieName,
    store,
    idle: lifetime(idleMilliseconds, longestIdle),
    maximum: lifetime(maximumMilliseconds, longestMaximum),
    renew,
    now: options.now ?? Date.now,
    listener: onSessionsEnded,
    reportError: options.reportError ?? console.error,
  };
  return {
    cookie: service.cookie,
    start: async (personId, method, details = {}) =>
      start(service, personId, method, { ...details }),
    lookup: async (request) => lookup(service, request),
    async proveAgain(request, personId, method, details = {}) {
      requirePersonId(personId);
      requireMethod(method);
      const { provider } = details;
      const credential = credentialOf(service, request);
      if (!credential || credential.personId !== personId) return null;
      return proveAgain(service, credential, method, provider);
    },
    list: async (personId, currentSessionId) => listSessions(service, personId, currentSessionId),
    end: async (personId, sessionId) => endSelected(service, personId, { scope: 'one', sessionId }),
    endOthers: async (personId, keepSessionId) =>
      endSelected(service, personId, { scope: 'others', keepSessionId }),
    endAll: async (personId) => endSelected(service, personId, { scope: 'all' }),
    signOut: async (request) => signOut(service, request),
    async purge() {
      if (!service.store.purge) throw new TypeError('This store purges itself');
      const removed: RemovedSession[] = [];
      try {
        await service.store.purge(service.namespace, service.now(), (session) => {
          removed.push(session);
        });
      } finally {
        await notifyRemoved(removed, service.listener, service.reportError);
      }
    },
    issuerSession: async (request) => issuerSession(service, request),
  };
}

/** Whether the session's proof is at most `maximumAgeMilliseconds` old. Defaults to ten minutes. */
export function requireRecent(
  session: Pick<Session, 'proofs'>,
  maximumAgeMilliseconds: number = recentProof,
  now: number = Date.now(),
): boolean {
  const proof = session.proofs[0];
  return proof !== undefined && now - proof.at <= maximumAgeMilliseconds;
}
