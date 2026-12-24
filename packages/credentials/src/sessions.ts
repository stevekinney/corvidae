/**
 * The contract of the session service: the cookie, the stored session, the store interface and the
 * Durable Object interface. The cookie, the stored session and the Durable Object calls outlive a
 * deployment, so a change to any of them needs a new version and a reader for the old one.
 *
 * @module credentials/sessions
 */
import type { Storage } from '@lostgradient/storage';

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
  /** The value the request sent under {@link OriginCookie.name}, or `null` if none or several. */
  read(request: Request): string | null;
}

/**
 * Decides a cookie from the public origin, never from request headers. The origin must be exactly
 * what `new URL(origin).origin` returns: `https:` with an ordinary host name or IP address, or
 * `http:` on `localhost`, `127.0.0.1` or `[::1]`. `name` is 1 to 64 of `A-Z a-z 0-9 _ -` and may
 * not start with `__`. Anything else throws a `TypeError`.
 */
export declare function originCookie(publicOrigin: string, name: string): OriginCookie;

/**
 * Whether a request may write. `true` when `Sec-Fetch-Site` is `same-origin`; without that header,
 * when `Origin` equals `publicOrigin`; without either header, only when there is no `Cookie` header.
 */
export declare function isSameOriginWrite(request: Request, publicOrigin: string): boolean;

// The stored session

/**
 * The longest person id, in bytes of UTF-8. It is a chosen limit: it holds any OpenID Connect `sub`,
 * which is at most 255 ASCII characters, and keeps the session cookie under 500 bytes.
 */
export type MaximumPersonIdBytes = 256;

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
  /** SHA-256 of the cookie's secret, as 64 lower-case hexadecimal digits. */
  secretHash: string;
  /** Exactly one entry for now. A second would be a new version. */
  proofs: [SessionProof];
  /** When the session started, in epoch milliseconds. Proving again does not move it. */
  createdAt: number;
  /** When it was last renewed or proven, in epoch milliseconds. */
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
  /** The session, or `null` when there is none or its record is not a readable version 1. */
  read(person: SessionPerson, sessionId: string): Promise<StoredSession | null>;
  /** Every readable session of one person, expired ones included. */
  list(person: SessionPerson): Promise<StoredSession[]>;
  /**
   * Writes `next` only if the stored revision is `next.revision - 1`. `false`, writing nothing,
   * when the session is gone or has moved on.
   */
  replace(namespace: string, next: StoredSession): Promise<boolean>;
  /**
   * Removes the selected sessions, whatever their revision or format, and returns their ids. Every
   * session whose `create` resolved before this call began is among the selected or kept ones.
   */
  remove(person: SessionPerson, selection: SessionSelection): Promise<string[]>;
  /**
   * Removes the sessions of `namespace` whose `expiresAt` is at or before `now`, and no session
   * renewed since the store read it. A store that purges itself has no such method.
   */
  purge?(namespace: string, now: number): Promise<RemovedSession[]>;
}

/**
 * A store over shared storage. Each value is a {@link StoredSession} as UTF-8 JSON under
 * `sessions:<namespace>:<person>:<session id>`, where `<person>` is base64url. Throws a
 * `TypeError` at once unless `storage` has `conditionalBatch`, reports `conditionalBatch` and
 * `atomicBatch`, and reports `readAfterWrite` as `linearizable`. It also uses `get` and `scan`.
 */
export declare function storageSessions(storage: Storage): SessionStore;

// The Durable Object interface

/**
 * What a `durableObjectSessions` store sends to a person's object. Each call runs in one storage
 * transaction. The object refuses a version it does not know.
 */
export type SessionObjectCall =
  | { version: 1; type: 'create'; namespace: string; session: StoredSession }
  | { version: 1; type: 'read'; person: SessionPerson; sessionId: string }
  | { version: 1; type: 'list'; person: SessionPerson }
  | { version: 1; type: 'replace'; namespace: string; session: StoredSession }
  | { version: 1; type: 'remove'; person: SessionPerson; selection: SessionSelection };

/** The answer to each {@link SessionObjectCall}, matched to its `type`. */
export type SessionObjectReply =
  | { type: 'create' | 'replace'; written: boolean }
  | { type: 'read'; session: StoredSession | null }
  | { type: 'list'; sessions: StoredSession[] }
  | { type: 'remove'; sessionIds: string[] };

/** The one method the application's Durable Object class adds, called over RPC. */
export interface SessionObjectStub {
  /** Passes a call to {@link SessionObject.call} inside the person's object. */
  sessions(call: SessionObjectCall): Promise<SessionObjectReply>;
}

/**
 * A store over one object per person. `find` returns the stub for a person, such as
 * `(personId) => namespace.get(namespace.idFromName(personId))`.
 */
export declare function durableObjectSessions(
  find: (personId: string) => SessionObjectStub,
): SessionStore;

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
   * Serves one call. After a write it sets the object's alarm to the next expiry, unless an earlier
   * alarm is already set.
   */
  call(call: SessionObjectCall): Promise<SessionObjectReply>;
  /**
   * Removes expired sessions, then sets the alarm for the next expiry unless an earlier one is set.
   * Returns that expiry, or `null` when no session remains, so a class with its own use for the
   * alarm can set the earlier of the two.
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

/** Creates the object half over `ctx.storage`. */
export declare function sessionObject(
  storage: SessionObjectStorage,
  options?: SessionObjectOptions,
): SessionObject;

// The service

/** Told after sessions are removed, so the application can close their live connections. */
export type SessionsEndedListener = (ended: {
  personId: string;
  sessionIds: string[];
}) => void | Promise<void>;

/** How long sessions last. Each may only be shortened. */
export interface SessionLifetimes {
  /** A session ends this long after its last renewal. At most, and by default, 30 days. */
  idleMilliseconds?: number;
  /** A session ends this long after it started. At most, and by default, 90 days. */
  maximumMilliseconds?: number;
  /**
   * Whether a lookup renews. A lookup renews once an hour has passed since the last renewal, or
   * half the idle lifetime if that is shorter. Without renewal a lookup writes nothing. Defaults to
   * `true`.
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

/** What the application knows about a sign-in beyond the person and method. */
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
   * Starts a session. Throws a `TypeError` for an empty method, or a person id that is empty, longer
   * than {@link MaximumPersonIdBytes} bytes, or not well-formed Unicode.
   */
  start(personId: string, method: string, details?: SessionDetails): Promise<IssuedSession>;
  /** The request's session, renewed when due. `setCookie` is set only when this lookup renewed. */
  lookup(request: Request): Promise<{ session: Session; setCookie: string | null } | null>;
  /** A live session by its id, without renewing it. */
  find(personId: string, sessionId: string): Promise<Session | null>;
  /**
   * Replaces the request's session proof and secret in one write, so the old cookie stops working
   * as the new one starts. The id and start time stay. `null` when the request has no live session.
   */
  proveAgain(
    request: Request,
    method: string,
    details?: Pick<SessionDetails, 'provider'>,
  ): Promise<IssuedSession | null>;
  /** The person's live sessions. */
  list(personId: string, currentSessionId?: string): Promise<SessionSummary[]>;
  /**
   * Ends one session. The caller must already know the person may end it. Every ending reads the
   * person's sessions before it removes any, so a failed read rejects it and writes nothing, and
   * after a lost reply the listener is told the ids that read found. An id the person does not
   * hold ends nothing and tells nothing.
   */
  end(personId: string, sessionId: string): Promise<void>;
  /** Ends every session of the person but one. */
  endOthers(personId: string, keepSessionId: string): Promise<void>;
  /** Ends every session of the person. */
  endAll(personId: string): Promise<void>;
  /** Ends the request's session, if it has one, and returns the clearing `Set-Cookie` value. */
  signOut(request: Request): Promise<string>;
  /**
   * Removes expired sessions from a store that can. Rejects with a `TypeError` over a Durable
   * Object store, whose alarm does it.
   */
  purge(): Promise<void>;
  /** The identity for the MCP issuer, for a session made by any method. */
  issuerSession(request: Request): Promise<IssuerSession | null>;
}

/** Creates the session service. */
export declare function createSessions(options: SessionsOptions): Sessions;

/** Whether the session's proof is at most `maximumAgeMilliseconds` old. Defaults to ten minutes. */
export declare function requireRecent(
  session: Pick<Session, 'proofs'>,
  maximumAgeMilliseconds?: number,
  now?: number,
): boolean;
