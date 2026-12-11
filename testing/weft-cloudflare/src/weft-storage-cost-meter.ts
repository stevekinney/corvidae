import type { DurableObject } from 'cloudflare:workers';

import type { Sql, SqlStorageCursor, SqlStorageValue } from '@lostgradient/storage-cloudflare';

type DurableObjectState = ConstructorParameters<typeof DurableObject>[0];

/** What workerd's SQL cursor reports once it is drained, and the object's size. */
type WorkerdCursor = Iterable<unknown> & { rowsRead: number; rowsWritten: number };
type WorkerdSql = {
  exec(query: string, ...bindings: unknown[]): WorkerdCursor;
  readonly databaseSize?: number;
};

/** The storage work a stretch of code did, as workerd and the wrapper counted it. */
export type Counters = {
  /** `sql.exec()` calls. */
  statements: number;
  /** Statements that are not a read (insert, update, delete, create). */
  writeStatements: number;
  /** `rowsRead` from workerd's own cursor accounting. */
  rowsRead: number;
  /** `rowsWritten` from workerd's own cursor accounting; it counts index writes too. */
  rowsWritten: number;
  /** Bytes of bound parameters in write statements: text as UTF-8, a buffer by length, a number as 8. */
  bytesBound: number;
  /**
   * Runs of statements issued with no microtask between them that include a write. Durable Object
   * storage commits a synchronous run atomically, so this bounds the implicit transactions above.
   */
  writeGroups: number;
  /** `BEGIN`, `COMMIT`, `ROLLBACK` and `SAVEPOINT` statements: the transactions Weft opens itself. */
  transactionStatements: number;
  alarmsSet: number;
  alarmsDeleted: number;
  /** Statement count by leading keyword. */
  byKeyword: Record<string, number>;
};

export type MeasuredSection = { label: string; counters: Counters };

/** The `sql` and alarm calls a host hands its engine, counted. */
type MeteredStorage = {
  sql: Sql;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  /** The time of the alarm that is set, or null. Reading it is not counted. */
  getAlarm(): Promise<number | null>;
};

export type Meter = {
  storage: MeteredStorage;
  /** Run `callback` and record the counters it moved as a section named `label`. */
  measure<Result>(label: string, callback: () => Promise<Result>): Promise<Result>;
  sections(): MeasuredSection[];
  /** Everything counted so far. */
  snapshot(): Counters;
  /**
   * What the object did before its first workload: the schema, the engine's construction and its
   * recovery. The first call fixes it; later calls answer the same counters.
   */
  startup(): Counters;
  storedBytes(): number | undefined;
  alarmCount(): number;
  /** Run an alarm handler as the section `alarm`, and note when it has finished. */
  runAlarm(handler: () => Promise<void>): Promise<void>;
  /** Resolve once more alarms have finished than `seen`. */
  nextAlarm(seen: number): Promise<void>;
  /** Resolve once no alarm handler is running. */
  alarmsIdle(): Promise<void>;
};

function emptyCounters(): Counters {
  return {
    statements: 0,
    writeStatements: 0,
    rowsRead: 0,
    rowsWritten: 0,
    bytesBound: 0,
    writeGroups: 0,
    transactionStatements: 0,
    alarmsSet: 0,
    alarmsDeleted: 0,
    byKeyword: Object.create(null) as Record<string, number>,
  };
}

function copyOf(counters: Counters): Counters {
  return { ...counters, byKeyword: { ...counters.byKeyword } };
}

/** The counters `left` and `right` hold together. */
export function sumCounters(left: Counters, right: Counters): Counters {
  const byKeyword = { ...left.byKeyword };
  for (const [keyword, count] of Object.entries(right.byKeyword)) {
    byKeyword[keyword] = (byKeyword[keyword] ?? 0) + count;
  }
  return {
    statements: left.statements + right.statements,
    writeStatements: left.writeStatements + right.writeStatements,
    rowsRead: left.rowsRead + right.rowsRead,
    rowsWritten: left.rowsWritten + right.rowsWritten,
    bytesBound: left.bytesBound + right.bytesBound,
    writeGroups: left.writeGroups + right.writeGroups,
    transactionStatements: left.transactionStatements + right.transactionStatements,
    alarmsSet: left.alarmsSet + right.alarmsSet,
    alarmsDeleted: left.alarmsDeleted + right.alarmsDeleted,
    byKeyword,
  };
}

/** What moved between `before` and `after`. */
export function difference(after: Counters, before: Counters): Counters {
  const byKeyword = Object.create(null) as Record<string, number>;
  for (const [keyword, count] of Object.entries(after.byKeyword)) {
    const moved = count - (before.byKeyword[keyword] ?? 0);
    if (moved !== 0) byKeyword[keyword] = moved;
  }
  return {
    statements: after.statements - before.statements,
    writeStatements: after.writeStatements - before.writeStatements,
    rowsRead: after.rowsRead - before.rowsRead,
    rowsWritten: after.rowsWritten - before.rowsWritten,
    bytesBound: after.bytesBound - before.bytesBound,
    writeGroups: after.writeGroups - before.writeGroups,
    transactionStatements: after.transactionStatements - before.transactionStatements,
    alarmsSet: after.alarmsSet - before.alarmsSet,
    alarmsDeleted: after.alarmsDeleted - before.alarmsDeleted,
    byKeyword,
  };
}

const READ_KEYWORDS = new Set(['SELECT', 'PRAGMA', 'EXPLAIN']);
const TRANSACTION_KEYWORDS = new Set([
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'END',
]);
const encoder = new TextEncoder();

function boundBytes(bindings: readonly unknown[]): number {
  let bytes = 0;
  for (const binding of bindings) {
    if (typeof binding === 'string') bytes += encoder.encode(binding).byteLength;
    else if (binding instanceof ArrayBuffer) bytes += binding.byteLength;
    else if (typeof binding === 'number') bytes += 8;
  }
  return bytes;
}

const meters = new WeakMap<object, Meter>();

/**
 * The meter of one Durable Object: its `storage.sql.exec()` calls are counted from workerd's own
 * cursor accounting. A cursor reports `rowsRead` and `rowsWritten` once drained, so each cursor is
 * drained here and the rows are handed back as an array, which the storage adapter iterates the
 * same way. The meter is made on first use and the same one answers every later call for `state`.
 */
export function meterOf(state: DurableObjectState): Meter {
  const existing = meters.get(state);
  if (existing !== undefined) return existing;

  const counters = emptyCounters();
  const recorded: MeasuredSection[] = [];
  let groupOpen = false;
  let groupHasWrite = false;
  let startup: Counters | undefined;
  let alarms = 0;
  let alarmsRunning = 0;
  let waiters: Array<() => void> = [];
  let idleWaiters: Array<() => void> = [];
  const realSql = state.storage.sql as WorkerdSql;

  const sql: Sql = {
    exec<Row>(query: string, ...bindings: SqlStorageValue[]): SqlStorageCursor<Row> {
      const keyword = /^\s*([A-Za-z]+)/u.exec(query)?.[1]?.toUpperCase() ?? 'UNKNOWN';
      const isWrite = !READ_KEYWORDS.has(keyword) && !TRANSACTION_KEYWORDS.has(keyword);
      const cursor = realSql.exec(query, ...bindings);
      const rows = [...cursor];
      counters.statements += 1;
      counters.byKeyword[keyword] = (counters.byKeyword[keyword] ?? 0) + 1;
      counters.rowsRead += cursor.rowsRead;
      counters.rowsWritten += cursor.rowsWritten;
      if (TRANSACTION_KEYWORDS.has(keyword)) counters.transactionStatements += 1;
      if (!groupOpen) {
        groupOpen = true;
        groupHasWrite = false;
        queueMicrotask(() => {
          groupOpen = false;
        });
      }
      if (isWrite) {
        counters.writeStatements += 1;
        counters.bytesBound += boundBytes(bindings);
        if (!groupHasWrite) {
          groupHasWrite = true;
          counters.writeGroups += 1;
        }
      }
      return rows as Row[];
    },
  };

  const meter: Meter = {
    storage: {
      sql,
      setAlarm(time) {
        counters.alarmsSet += 1;
        return state.storage.setAlarm(time);
      },
      deleteAlarm() {
        counters.alarmsDeleted += 1;
        return state.storage.deleteAlarm();
      },
      getAlarm: () => state.storage.getAlarm(),
    },
    async measure(label, callback) {
      const before = copyOf(counters);
      const result = await callback();
      recorded.push({ label, counters: difference(counters, before) });
      return result;
    },
    sections: () => recorded.map((section) => ({ ...section })),
    snapshot: () => copyOf(counters),
    startup() {
      startup ??= copyOf(counters);
      return copyOf(startup);
    },
    storedBytes: () => realSql.databaseSize,
    alarmCount: () => alarms,
    async runAlarm(handler) {
      alarmsRunning += 1;
      try {
        await meter.measure('alarm', handler);
      } finally {
        alarmsRunning -= 1;
        alarms += 1;
        const ready = waiters;
        waiters = [];
        for (const resolve of ready) resolve();
        if (alarmsRunning === 0) {
          const idle = idleWaiters;
          idleWaiters = [];
          for (const resolve of idle) resolve();
        }
      }
    },
    nextAlarm(seen) {
      if (alarms > seen) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    alarmsIdle() {
      if (alarmsRunning === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },
  };
  meters.set(state, meter);
  return meter;
}
