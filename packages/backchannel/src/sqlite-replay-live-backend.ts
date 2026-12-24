/**
 * A replay log in a Durable Object's SQLite database, ordered by the application's own sequence.
 *
 * Stage one of COR-3438: the types, the table and the signatures. The functions below do nothing
 * yet, so their tests fail.
 *
 * @module sqlite-replay-live-backend
 */

import type { SubscriptionReload } from './live-feed-wire.ts';
import {
  createReplayAwareClosableIterable,
  type ReplayAwareClosableIterable,
} from './operations/closable-iterable.ts';
import type { Cursor, SequencedEventEnvelope } from './sequence-cursor.ts';

/** The part of Durable Object `SqlStorage` the log uses. Every call is synchronous. */
export type ReplaySql = {
  /** Runs one statement and returns its rows. */
  exec(query: string, ...bindings: (string | number)[]): { toArray(): Record<string, unknown>[] };
};

/** The part of `ctx.storage` the log uses. */
export type ReplayStorage = {
  /** The object's SQLite database. */
  readonly sql: ReplaySql;
  /** Settles once every write made so far is durable. */
  sync(): Promise<void>;
};

/** How much of a feed is kept. Both limits apply, so whichever keeps fewer events wins. */
export type ReplayRetention = {
  /** The most events kept in one feed. A positive integer. */
  readonly maxRows: number;
  /** The oldest an event may be, measured from when it was appended. A positive integer. */
  readonly maxAgeMilliseconds: number;
};

/** Options for {@link createSqliteReplayLog}. */
export type SqliteReplayLogOptions = {
  /** Where the log is kept. */
  readonly storage: ReplayStorage;
  /** What is kept. */
  readonly retention: ReplayRetention;
  /** The clock that ages events. Defaults to `Date.now`. */
  readonly now?: () => number;
};

/** The two marks of a feed. Both are `-1` before anything has happened. */
export type ReplayPosition = {
  /** The newest sequence ever appended. */
  readonly head: number;
  /** The newest sequence ever pruned. A cursor below it has missed events. */
  readonly prunedThrough: number;
};

/** What a reader at some position is owed. */
export type ReplayDecision =
  | {
      /** Send the events after `after`. */
      readonly kind: 'replay';
      /** The sequence to read past. */
      readonly after: number;
    }
  | {
      /** The events after the cursor cannot all be delivered. */
      readonly kind: 'reload';
      /** The head, which the reader continues from. */
      readonly cursor: Cursor;
    };

/** One read of a feed. */
export type ReplayPage<TEnvelope extends SequencedEventEnvelope> =
  | {
      /** The retained events after the requested sequence, oldest first. */
      readonly kind: 'events';
      /** The events. */
      readonly events: readonly TEnvelope[];
      /** The feed's head when it was read. */
      readonly head: number;
    }
  | Extract<ReplayDecision, { kind: 'reload' }>;

/** A replay log of one or more named feeds. */
export type SqliteReplayLog<TEnvelope extends SequencedEventEnvelope> = {
  /**
   * Records an event and prunes its feed. Call it inside `ctx.storage.transactionSync`, beside
   * the application's own write: it sends nothing, and a rollback takes the row with it.
   * Throws unless the sequence is above the feed's head and `cursor` is its decimal form.
   */
  append(feed: string, envelope: TEnvelope): void;
  /** Reads past `after`; `undefined` reads everything retained and never asks for a reload. */
  read(feed: string, after: number | undefined): ReplayPage<TEnvelope>;
  /** The marks of a feed. A snapshot of application state hands out `head` as its cursor. */
  position(feed: string): ReplayPosition;
  /**
   * The iterable a catalog subscription operation returns: the retained events past `fromCursor`,
   * then each published one, with a {@link SubscriptionReload} wherever events were missed.
   * Server-Sent Events reads it; the hibernating socket takes its feed and filter and reads the
   * log itself.
   */
  follow(
    feed: string,
    options?: FollowOptions<TEnvelope>,
  ): ReplayAwareClosableIterable<TEnvelope | SubscriptionReload>;
};

/** Options for {@link SqliteReplayLog.follow}. */
export type FollowOptions<TEnvelope extends SequencedEventEnvelope> = {
  /** Resume after this cursor. */
  readonly fromCursor?: Cursor | undefined;
  /** Ends the iteration. */
  readonly signal?: AbortSignal;
  /** Drops the events for which this returns false. */
  readonly filterEnvelope?: (envelope: TEnvelope) => boolean;
};

/**
 * The package's tables. The `backchannel_` prefix is reserved. SQLite in a Durable Object has no
 * `PRAGMA user_version`, so the schema version is a row.
 */
export const REPLAY_TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS backchannel_replay_schema (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  )`,
  `INSERT OR IGNORE INTO backchannel_replay_schema (id, version) VALUES (1, 1)`,
  `CREATE TABLE IF NOT EXISTS backchannel_replay_feeds (
    feed TEXT PRIMARY KEY,
    head INTEGER NOT NULL,
    pruned_through INTEGER NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS backchannel_replay_events (
    feed TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    recorded_at_ms INTEGER NOT NULL,
    envelope TEXT NOT NULL,
    PRIMARY KEY (feed, sequence)
  ) WITHOUT ROWID`,
] as const;

/** Decides between replay and reload for a reader whose last sequence is `after`. */
export function planReplay(after: number | undefined, _position: ReplayPosition): ReplayDecision {
  return { kind: 'replay', after: after ?? -1 };
}

/** Creates a {@link SqliteReplayLog}, creating its tables if they are missing. */
export function createSqliteReplayLog<TEnvelope extends SequencedEventEnvelope>(
  _options: SqliteReplayLogOptions,
): SqliteReplayLog<TEnvelope> {
  return {
    append() {},
    read: () => ({ kind: 'events', events: [], head: -1 }),
    position: () => ({ head: -1, prunedThrough: -1 }),
    follow: () =>
      createReplayAwareClosableIterable(() => (async function* () {})(), { close() {} }),
  };
}
