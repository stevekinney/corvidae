/**
 * A replay log in a Durable Object's SQLite database, ordered by the application's own sequence.
 *
 * @module sqlite-replay-live-backend
 */

import {
  LIVE_FEED_RESERVED_PREFIX,
  SubscriptionCaughtUp,
  SubscriptionReload,
} from './client/live-feed-wire.ts';
import type { ClosableAsyncIterable } from './operations/closable-iterable.ts';
import { decodeCursor, type Cursor, type SequencedEventEnvelope } from './sequence-cursor.ts';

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
type ReplayDecision =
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

/** Options for {@link SqliteReplayLog.follow}. */
export type FollowOptions<TEnvelope extends SequencedEventEnvelope> = {
  /** Resume after this cursor. */
  readonly fromCursor?: Cursor | undefined;
  /** Ends the iteration. */
  readonly signal?: AbortSignal;
  /** Drops the events for which this returns false. */
  readonly filterEnvelope?: (envelope: TEnvelope) => boolean;
};

/** A replay log of one or more named feeds. */
export type SqliteReplayLog<TEnvelope extends SequencedEventEnvelope> = {
  /**
   * Records an event and prunes its feed. Call it inside `ctx.storage.transactionSync`, beside
   * the application's own write: it sends nothing, and a rollback takes the row with it. Throws
   * unless the sequence is a safe integer above the feed's head, `cursor` is its decimal form and
   * `kind` does not start with `backchannel:`.
   */
  append(feed: string, envelope: TEnvelope): void;
  /** Reads past `after`; `undefined` reads everything retained and never asks for a reload. */
  read(feed: string, after: number | undefined): ReplayPage<TEnvelope>;
  /**
   * The marks of a feed, with retention applied first. A snapshot of application state hands out
   * `head` as its cursor.
   */
  position(feed: string): ReplayPosition;
  /**
   * Takes every feed's head, then waits until those writes are durable. Nothing above the returned
   * heads may be sent: a later write may not have committed.
   */
  durableHeads(): Promise<ReadonlyMap<string, number>>;
  /** Wakes every follower. Each takes its own durable heads before it yields anything. */
  notify(): void;
  /**
   * The iterable a catalog subscription operation returns: the retained events past `fromCursor`,
   * then each published one, with a `SubscriptionReload` wherever events were missed and a
   * `SubscriptionCaughtUp` once the replay has been yielded. Server-Sent Events reads it; the
   * hibernating socket takes its feed and filter and reads the log itself.
   */
  follow(
    feed: string,
    options?: FollowOptions<TEnvelope>,
  ): ClosableAsyncIterable<TEnvelope | SubscriptionReload | SubscriptionCaughtUp>;
};

/** What one delivery to a reader holds, capped at what is durable. */
export type Delivery<TEnvelope extends SequencedEventEnvelope> =
  | { readonly kind: 'events'; readonly events: readonly TEnvelope[]; readonly after: number }
  | { readonly kind: 'reload'; readonly cursor: Cursor; readonly after: number }
  /** The marks moved past what is durable. A later publish delivers. */
  | { readonly kind: 'wait' };

/** What a reader at `after` may be sent, given the head that is known to be durable. */
export function deliveryFor<TEnvelope extends SequencedEventEnvelope>(
  log: SqliteReplayLog<TEnvelope>,
  feed: string,
  after: number,
  durableHead: number,
): Delivery<TEnvelope> {
  const page = log.read(feed, after);
  if (page.kind === 'reload') {
    if (log.position(feed).prunedThrough > durableHead) return { kind: 'wait' };
    return { kind: 'reload', cursor: String(durableHead), after: durableHead };
  }
  const events = page.events.filter((entry) => entry.sequence <= durableHead);
  return { kind: 'events', events, after: Math.max(after, events.at(-1)?.sequence ?? after) };
}

/** What a follower was created with, which a hibernating socket reads instead of iterating. */
export type FollowedFeed = {
  readonly log: unknown;
  readonly feed: string;
  readonly after: number | undefined;
  readonly filter: ((envelope: never) => boolean) | undefined;
};

const followed = new WeakMap<object, FollowedFeed>();

/** The feed behind an iterable made by {@link SqliteReplayLog.follow}, if it is one. */
export function followedFeedOf(iterable: unknown): FollowedFeed | undefined {
  return typeof iterable === 'object' && iterable !== null ? followed.get(iterable) : undefined;
}

const REPLAY_SCHEMA_VERSION = 1;

/**
 * The package's tables. The `backchannel_` prefix is reserved. SQLite in a Durable Object has no
 * `PRAGMA user_version`, so the schema version is a row.
 */
const REPLAY_TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS backchannel_replay_schema (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  )`,
  `INSERT OR IGNORE INTO backchannel_replay_schema (id, version) VALUES (1, ${REPLAY_SCHEMA_VERSION})`,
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
function planReplay(after: number | undefined, position: ReplayPosition): ReplayDecision {
  if (after === undefined) return { kind: 'replay', after: position.prunedThrough };
  return after < position.prunedThrough || after > position.head
    ? { kind: 'reload', cursor: String(position.head) }
    : { kind: 'replay', after };
}

function assertPositiveLimit(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`createSqliteReplayLog: ${name} must be a positive integer`);
  }
}

/** The sequence a client's cursor names, or an invalid-parameters fault. */
function sequenceOfCursor(cursor: Cursor): number {
  const sequence = decodeCursor(cursor);
  if (sequence !== null) return sequence;
  throw {
    code: 'InvalidParams',
    message: 'fromCursor is not a cursor',
    data: { issues: [] },
  };
}

/** A place to wait for a publish. One that lands while nobody waits is remembered. */
function createLatch(wakers: Set<() => void>, ended: AbortSignal) {
  let pending = true;
  let resume: (() => void) | undefined;
  const wake = () => {
    pending = true;
    resume?.();
  };
  wakers.add(wake);
  ended.addEventListener('abort', wake, { once: true });
  return {
    async wait(): Promise<void> {
      if (!pending) await new Promise<void>((resolve) => (resume = resolve));
      resume = undefined;
      pending = false;
    },
    release(): void {
      wakers.delete(wake);
      ended.removeEventListener('abort', wake);
    },
  };
}

type FollowSource<TEnvelope extends SequencedEventEnvelope> = {
  readonly log: SqliteReplayLog<TEnvelope>;
  readonly feed: string;
  readonly from: number | undefined;
  readonly wakers: Set<() => void>;
  readonly ended: AbortSignal;
  readonly filter: ((envelope: TEnvelope) => boolean) | undefined;
};

/** What one delivery yields to a follower. */
function elementsOf<TEnvelope extends SequencedEventEnvelope>(
  delivery: Exclude<Delivery<TEnvelope>, { kind: 'wait' }>,
  filter: ((envelope: TEnvelope) => boolean) | undefined,
): (TEnvelope | SubscriptionReload)[] {
  if (delivery.kind === 'reload') return [new SubscriptionReload(delivery.cursor)];
  return delivery.events.filter((entry) => filter?.(entry) ?? true);
}

async function* followFrom<TEnvelope extends SequencedEventEnvelope>(
  source: FollowSource<TEnvelope>,
): AsyncGenerator<TEnvelope | SubscriptionReload | SubscriptionCaughtUp> {
  const { log, feed, ended, filter } = source;
  let after = source.from;
  let caughtUp = false;
  const latch = createLatch(source.wakers, ended);
  try {
    while (!ended.aborted) {
      await latch.wait();
      const heads = await log.durableHeads();
      if (ended.aborted) return;
      // Taken in the turn of the first read, so nothing can be pruned between the two.
      after ??= log.position(feed).prunedThrough;
      const delivery = deliveryFor(log, feed, after, heads.get(feed) ?? -1);
      if (delivery.kind === 'wait') continue;
      after = delivery.after;
      yield* elementsOf(delivery, filter);
      if (!caughtUp) {
        caughtUp = true;
        yield new SubscriptionCaughtUp(String(after));
      }
    }
  } finally {
    latch.release();
  }
}

/** Creates a {@link SqliteReplayLog}, creating its tables if they are missing. */
export function createSqliteReplayLog<TEnvelope extends SequencedEventEnvelope>(
  options: SqliteReplayLogOptions,
): SqliteReplayLog<TEnvelope> {
  const { storage } = options;
  const { maxRows, maxAgeMilliseconds } = options.retention;
  assertPositiveLimit(maxRows, 'maxRows');
  assertPositiveLimit(maxAgeMilliseconds, 'maxAgeMilliseconds');
  const now = options.now ?? Date.now;
  const rows = (query: string, ...bindings: (string | number)[]) =>
    storage.sql.exec(query, ...bindings).toArray();
  for (const statement of REPLAY_TABLE_STATEMENTS) rows(statement);
  // Code rolled back behind a schema change must not read or write tables it does not know.
  const [schema] = rows('SELECT version FROM backchannel_replay_schema WHERE id = 1');
  const version = Number(schema?.['version']);
  if (version > REPLAY_SCHEMA_VERSION) {
    throw new Error(
      `createSqliteReplayLog: the tables have schema version ${version}, newer than ${REPLAY_SCHEMA_VERSION}; run the newer code`,
    );
  }
  const wakers = new Set<() => void>();

  const marks = (feed: string): ReplayPosition => {
    const [mark] = rows(
      'SELECT head, pruned_through FROM backchannel_replay_feeds WHERE feed = ?',
      feed,
    );
    return mark === undefined
      ? { head: -1, prunedThrough: -1 }
      : { head: Number(mark['head']), prunedThrough: Number(mark['pruned_through']) };
  };

  const prune = (feed: string): void => {
    const [overflow] = rows(
      'SELECT sequence FROM backchannel_replay_events WHERE feed = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?',
      feed,
      maxRows,
    );
    const [expired] = rows(
      'SELECT MAX(sequence) AS sequence FROM backchannel_replay_events WHERE feed = ? AND recorded_at_ms < ?',
      feed,
      now() - maxAgeMilliseconds,
    );
    const through = Math.max(
      Number(overflow?.['sequence'] ?? -1),
      Number(expired?.['sequence'] ?? -1),
    );
    if (through < 0) return;
    rows('DELETE FROM backchannel_replay_events WHERE feed = ? AND sequence <= ?', feed, through);
    rows(
      'UPDATE backchannel_replay_feeds SET pruned_through = MAX(pruned_through, ?) WHERE feed = ?',
      through,
      feed,
    );
  };

  /** The marks once retention has been applied, so a position taken from them can be read from. */
  const position = (feed: string): ReplayPosition => {
    prune(feed);
    return marks(feed);
  };

  const durableHeads = async (): Promise<ReadonlyMap<string, number>> => {
    const heads = new Map(
      rows('SELECT feed, head FROM backchannel_replay_feeds').map((row) => [
        String(row['feed']),
        Number(row['head']),
      ]),
    );
    await storage.sync();
    return heads;
  };

  const log: SqliteReplayLog<TEnvelope> = {
    append(feed, envelope) {
      const { sequence, cursor } = envelope;
      if (!Number.isSafeInteger(sequence) || sequence < 0 || cursor !== String(sequence)) {
        throw new RangeError('An event needs a safe integer sequence and its decimal cursor');
      }
      const { kind } = envelope as { readonly kind?: unknown };
      if (typeof kind === 'string' && kind.startsWith(LIVE_FEED_RESERVED_PREFIX)) {
        throw new RangeError(`An event kind may not start with "${LIVE_FEED_RESERVED_PREFIX}"`);
      }
      const { head } = marks(feed);
      if (sequence <= head) {
        throw new RangeError(`Sequence ${sequence} is not above the head ${head} of "${feed}"`);
      }
      rows(
        'INSERT INTO backchannel_replay_events (feed, sequence, recorded_at_ms, envelope) VALUES (?, ?, ?, ?)',
        feed,
        sequence,
        now(),
        JSON.stringify(envelope),
      );
      rows(
        'INSERT INTO backchannel_replay_feeds (feed, head, pruned_through) VALUES (?, ?, -1) ON CONFLICT (feed) DO UPDATE SET head = excluded.head',
        feed,
        sequence,
      );
      prune(feed);
    },
    read(feed, after) {
      const current = position(feed);
      const plan = planReplay(after, current);
      if (plan.kind === 'reload') return plan;
      const events = rows(
        'SELECT envelope FROM backchannel_replay_events WHERE feed = ? AND sequence > ? ORDER BY sequence',
        feed,
        plan.after,
      ).map((row) => JSON.parse(String(row['envelope'])) as TEnvelope);
      return { kind: 'events', events, head: current.head };
    },
    position,
    durableHeads,
    notify() {
      for (const wake of Array.from(wakers)) wake();
    },
    follow(feed, followOptions = {}) {
      const { fromCursor, signal, filterEnvelope } = followOptions;
      const from = fromCursor === undefined ? undefined : sequenceOfCursor(fromCursor);
      const closed = new AbortController();
      const ended = signal === undefined ? closed.signal : AbortSignal.any([signal, closed.signal]);

      const iterable: ClosableAsyncIterable<TEnvelope | SubscriptionReload | SubscriptionCaughtUp> =
        {
          [Symbol.asyncIterator]: () =>
            followFrom({ log, feed, from, wakers, ended, filter: filterEnvelope }),
          async close() {
            closed.abort();
          },
        };
      followed.set(iterable, { log, feed, after: from, filter: filterEnvelope });
      return iterable;
    },
  };
  return log;
}
