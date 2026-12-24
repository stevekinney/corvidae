import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';

import { SubscriptionCaughtUp, SubscriptionReload } from './client/live-feed-wire.ts';
import {
  createSqliteReplayLog,
  type ReplayRetention,
  type ReplayStorage,
  type SqliteReplayLog,
} from './sqlite-replay-live-backend.ts';

type Event = { readonly sequence: number; readonly cursor: string };

const event = (sequence: number): Event => ({ sequence, cursor: String(sequence) });

/** The log over a real SQLite database; a `bun:sqlite` transaction stands in for `transactionSync`. */
function open(retention: Partial<ReplayRetention> = {}) {
  const database = new Database(':memory:');
  const storage: ReplayStorage = {
    sql: {
      exec(query, ...bindings) {
        const rows = database.query(query).all(...bindings) as Record<string, unknown>[];
        return { toArray: () => rows };
      },
    },
    sync: async () => {},
  };
  const clock = { now: 1_000 };
  const log: SqliteReplayLog<Event> = createSqliteReplayLog<Event>({
    storage,
    retention: { maxRows: 100, maxAgeMilliseconds: 1_000, ...retention },
    now: () => clock.now,
  });
  const transaction = (body: () => void) => database.transaction(body)();
  const reopen = () =>
    createSqliteReplayLog<Event>({
      storage,
      retention: { maxRows: 100, maxAgeMilliseconds: 1_000 },
    });
  return { database, log, clock, transaction, reopen };
}

function sequences(log: SqliteReplayLog<Event>, after: number | undefined) {
  const page = log.read('jobs', after);
  return page.kind === 'events' ? page.events.map((entry) => entry.sequence) : page;
}

describe('reading past a cursor', () => {
  /** A feed whose head is 10 and whose events through 4 are pruned. */
  function pruned() {
    const opened = open({ maxRows: 6 });
    for (let sequence = 1; sequence <= 10; sequence += 1) {
      opened.log.append('jobs', event(sequence));
    }
    return opened.log;
  }

  it('replays from a cursor the log still covers, its edge included', () => {
    const log = pruned();

    expect(sequences(log, 4)).toEqual([5, 6, 7, 8, 9, 10]);
    expect(sequences(log, 10)).toEqual([]);
    expect(sequences(log, undefined)).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it('asks for a reload, continuing from the head, outside the log', () => {
    const log = pruned();

    for (const after of [3, -1, 11]) {
      expect(sequences(log, after)).toEqual({ kind: 'reload', cursor: '10' });
    }
  });
});

describe('createSqliteReplayLog', () => {
  it('opens its own tables again, and refuses ones a newer version wrote', () => {
    const { database, reopen } = open();
    expect(reopen).not.toThrow();

    database.run('UPDATE backchannel_replay_schema SET version = 2');

    expect(reopen).toThrow('schema version 2');
  });

  it('keeps the row of a committed write and none of a rolled-back one', () => {
    const { log, transaction } = open();
    transaction(() => log.append('jobs', event(1)));
    expect(() =>
      transaction(() => {
        log.append('jobs', event(2));
        throw new Error('rolled back');
      }),
    ).toThrow('rolled back');

    expect(sequences(log, -1)).toEqual([1]);
    expect(log.position('jobs')).toEqual({ head: 1, prunedThrough: -1 });
  });

  it('prunes to the row limit and remembers how far', () => {
    const { log } = open({ maxRows: 2 });
    for (const sequence of [3, 5, 8]) log.append('jobs', event(sequence));

    expect(log.position('jobs')).toEqual({ head: 8, prunedThrough: 3 });
    expect(sequences(log, 3)).toEqual([5, 8]);
    expect(sequences(log, 2)).toEqual({ kind: 'reload', cursor: '8' });
  });

  it('prunes by age on a read, keeping an event exactly at the limit', () => {
    const { log, clock } = open();
    log.append('jobs', event(1));
    clock.now = 1_500;
    log.append('jobs', event(2));

    clock.now = 2_000;
    expect(sequences(log, -1)).toEqual([1, 2]);
    clock.now = 2_501;
    expect(sequences(log, 1)).toEqual({ kind: 'reload', cursor: '2' });
    expect(sequences(log, 2)).toEqual([]);
    expect(log.position('jobs')).toEqual({ head: 2, prunedThrough: 2 });
  });

  it('gives a follower one reload for a pruned cursor', async () => {
    const { log } = open({ maxRows: 1 });
    log.append('jobs', event(1));
    log.append('jobs', event(2));
    const followed = log.follow('jobs', { fromCursor: '0' });
    const first = await followed[Symbol.asyncIterator]().next();
    await followed.close();

    // The two markers hold the same field, so equality alone would not tell them apart.
    expect(first.value).toBeInstanceOf(SubscriptionReload);
    expect(first.value).toEqual(new SubscriptionReload('2'));
  });

  it('starts a new follower of an idle feed at the head, without a reload', async () => {
    const { log, clock } = open();
    log.append('jobs', event(1));
    log.append('jobs', event(2));
    clock.now = 10_000;
    const followed = log.follow('jobs');
    const first = await followed[Symbol.asyncIterator]().next();
    await followed.close();

    expect(first.value).toBeInstanceOf(SubscriptionCaughtUp);
    expect(first.value).toEqual(new SubscriptionCaughtUp('2'));
  });

  it('says where a follower caught up', async () => {
    const { log } = open();
    log.append('jobs', event(4));
    const followed = log.follow('jobs');
    const iterator = followed[Symbol.asyncIterator]();

    const followedEvent = await iterator.next();
    const marker = await iterator.next();
    expect(marker.value).toBeInstanceOf(SubscriptionCaughtUp);
    expect([followedEvent.value, marker.value]).toEqual([event(4), new SubscriptionCaughtUp('4')]);
    await followed.close();
  });

  it('refuses a sequence past the safe integers and a reserved event kind', () => {
    const { log } = open();

    expect(() => log.append('jobs', event(2 ** 53))).toThrow(RangeError);
    expect(() => log.append('jobs', { ...event(1), kind: 'backchannel:reload' } as Event)).toThrow(
      RangeError,
    );
  });

  it('keeps feeds apart', () => {
    const { log } = open({ maxRows: 1 });
    log.append('jobs', event(1));
    log.append('mail', event(1));

    expect(sequences(log, -1)).toEqual([1]);
  });

  it('refuses a sequence that does not advance and a cursor that does not match it', () => {
    const { log } = open();
    log.append('jobs', event(2));

    expect(() => log.append('jobs', event(2))).toThrow(RangeError);
    expect(() => log.append('jobs', { sequence: 3, cursor: '4' })).toThrow(RangeError);
    expect(() => log.append('jobs', event(1.5))).toThrow(RangeError);
  });
});
