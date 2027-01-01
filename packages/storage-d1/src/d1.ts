import {
  assertStorageBatchOperationCount,
  normalizeDeleteRangeOptions,
  type BatchOperation,
  type ConditionalBatchCondition,
  type DeleteRangeOptions,
  type ScanOptions,
  type Storage,
  type StorageCapabilities,
} from '@lostgradient/storage';
import {
  buildSqliteCountKeysByPrefix,
  buildSqliteDeleteKeysByPrefix,
  buildSqliteKeyRangeDelete,
  buildSqliteKeyRangeQuery,
  buildSqliteKeyValueSelectByKeys,
  bulkReadBlocks,
  valuesInKeyOrder,
} from '@lostgradient/storage/sql';

import { EXPECTATION_GUARD_TABLE, KEY_VALUE_TABLE, migrations } from './migrations.ts';

const EXPECTATION_FAILURE = 'CHECK constraint failed: value = 0';
// D1 accepts at most 100 bound parameters in one statement. A present-value
// expectation needs a key and a value binding; an absence expectation needs
// only its key. Keeping every guard under this cap leaves all guards and the
// mutations in the same D1 batch transaction.
const MAX_GUARD_PARAMETERS = 100;

type D1Result<Row> = { results: Row[] };
type ValueRow = { value: ArrayBuffer };
type KeyValueRow = { key: string; value: ArrayBuffer };
type KeyRow = { key: string };
type CountRow = { count: number };
type ChangesRow = { changes: number };

/** The D1 binding surface this adapter needs; no Cloudflare runtime types are imported. */
export type D1PreparedStatement = {
  /** Bind positional values to this statement. */
  bind(...values: unknown[]): D1PreparedStatement;
  /** Return the first row, or null when no row matched. */
  first<Row>(): Promise<Row | null>;
  /** Return every result row. */
  all<Row>(): Promise<D1Result<Row>>;
};

/** A Cloudflare D1 database binding, structurally typed for Bun and workerd. */
export type D1Database = {
  /** Prepare a SQL statement. */
  prepare(query: string): D1PreparedStatement;
  /** Execute statements together in a batch. */
  batch<Row>(statements: D1PreparedStatement[]): Promise<D1Result<Row>[]>;
  /** Execute SQL without returning rows. */
  exec(query: string): Promise<unknown>;
};

/**
 * Create the durable tables D1Storage owns by running every exported migration. It is safe to run on every Worker start.
 *
 * `storage_d1_kv` is the persisted key/value format. `storage_d1_expectation_guard` has a
 * constraint which lets a failed compare-and-set abort the surrounding D1 transaction before
 * any write runs; it intentionally remains empty.
 */
export async function migrate(database: D1Database): Promise<void> {
  for (const migration of migrations) {
    for (const statement of migration.statements) await database.exec(statement);
  }
}

/** Options for a D1Storage view. */
export type D1StorageOptions = {
  /** The clock a conditional batch deadline is checked against, in milliseconds since the epoch. Defaults to `Date.now`. */
  now?: () => number;
};

/** A non-owning Storage view over a D1 primary binding. */
export class D1Storage implements Storage {
  readonly #database: D1Database;
  readonly #now: () => number;

  constructor(database: D1Database, options: D1StorageOptions = {}) {
    this.#database = database;
    this.#now = options.now ?? Date.now;
  }

  capabilities(): StorageCapabilities {
    return {
      persistence: 'remote',
      readAfterWrite: 'linearizable',
      scanConsistency: 'snapshot',
      atomicBatch: true,
      conditionalBatch: true,
      conditionalBatchDeadline: true,
      boundedRangeDelete: true,
    };
  }

  /** Read a key, returning null when absent. */
  async get(key: string): Promise<Uint8Array | null> {
    const row = await this.#database
      .prepare(`SELECT value FROM ${KEY_VALUE_TABLE} WHERE key = ?`)
      .bind(key)
      .first<ValueRow>();
    return row === null ? null : new Uint8Array(row.value);
  }

  /** Read the values of `keys` in the order asked, with one statement per 100 distinct keys. */
  async getMany(keys: readonly string[]): Promise<(Uint8Array | null)[]> {
    const requested = [...keys];
    const found = new Map<string, Uint8Array>();
    for (const block of bulkReadBlocks(requested)) {
      const { parameters, sql } = buildSqliteKeyValueSelectByKeys(block, KEY_VALUE_TABLE);
      const result = await this.#database
        .prepare(sql)
        .bind(...parameters)
        .all<KeyValueRow>();
      for (const row of result.results) found.set(row.key, new Uint8Array(row.value));
    }
    return valuesInKeyOrder(requested, found);
  }

  /** Store bytes under a key. */
  async put(key: string, value: Uint8Array): Promise<void> {
    await this.#database.batch([
      this.#database
        .prepare(
          `INSERT INTO ${KEY_VALUE_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .bind(key, value.slice()),
    ]);
  }

  /** Delete a key if present. */
  async delete(key: string): Promise<void> {
    await this.#database.batch([
      this.#database.prepare(`DELETE FROM ${KEY_VALUE_TABLE} WHERE key = ?`).bind(key),
    ]);
  }

  /** Return whether a key exists. */
  async has(key: string): Promise<boolean> {
    return (
      (await this.#database
        .prepare(`SELECT key FROM ${KEY_VALUE_TABLE} WHERE key = ?`)
        .bind(key)
        .first<KeyRow>()) !== null
    );
  }

  /** Count keys with the given prefix. */
  async count(prefix: string): Promise<number> {
    const { parameters, sql } = buildSqliteCountKeysByPrefix(prefix, KEY_VALUE_TABLE);
    const row = await this.#database
      .prepare(sql)
      .bind(...parameters)
      .first<CountRow>();
    return row?.count ?? 0;
  }

  /** Delete keys with the prefix and return the count removed. */
  async deletePrefix(prefix: string): Promise<number> {
    const { parameters, sql } = buildSqliteDeleteKeysByPrefix(prefix, KEY_VALUE_TABLE);
    return this.#deleteAndCount(sql, parameters);
  }

  /** Delete keys within a prefix and range, returning the count removed. */
  async deleteRange(prefix: string, options: DeleteRangeOptions): Promise<number> {
    const { parameters, sql } = buildSqliteKeyRangeDelete(
      prefix,
      normalizeDeleteRangeOptions(options),
      KEY_VALUE_TABLE,
    );
    return this.#deleteAndCount(sql, parameters);
  }

  /** Iterate matching key/value pairs in the requested order. */
  async *scan(prefix: string, options: ScanOptions = {}): AsyncIterable<[string, Uint8Array]> {
    const { parameters, sqlSuffix } = buildSqliteKeyRangeQuery(prefix, options);
    const result = await this.#database
      .prepare(`SELECT key, value FROM ${KEY_VALUE_TABLE} ${sqlSuffix}`)
      .bind(...parameters)
      .all<KeyValueRow>();
    for (const row of result.results) yield [row.key, new Uint8Array(row.value)];
  }

  /** Iterate matching keys in the requested order. */
  async *keys(prefix: string, options: ScanOptions = {}): AsyncIterable<string> {
    const { parameters, sqlSuffix } = buildSqliteKeyRangeQuery(prefix, options);
    const result = await this.#database
      .prepare(`SELECT key FROM ${KEY_VALUE_TABLE} ${sqlSuffix}`)
      .bind(...parameters)
      .all<KeyRow>();
    for (const row of result.results) yield row.key;
  }

  /** Apply a batch of puts and deletes atomically. */
  async batch(operations: BatchOperation[]): Promise<void> {
    assertStorageBatchOperationCount('batch operations', operations.length);
    if (operations.length === 0) return;
    await this.#database.batch(operations.map((operation) => this.#operationStatement(operation)));
  }

  /** Apply a batch only if all value conditions still match. */
  async conditionalBatch(
    conditions: ConditionalBatchCondition[],
    operations: BatchOperation[],
    deadline?: number,
  ): Promise<boolean> {
    assertStorageBatchOperationCount('conditionalBatch conditions', conditions.length);
    assertStorageBatchOperationCount('conditionalBatch operations', operations.length);

    // Fast path: a batch that already starts at or after the deadline by the Worker's clock is
    // refused without a round trip. The guard statement below is what enforces the deadline.
    if (deadline !== undefined && this.#now() >= deadline) return false;

    const expectations = this.#expectationStatements(conditions);
    try {
      await this.#database.batch([
        ...expectations,
        ...operations.map((operation) => this.#operationStatement(operation)),
        ...(deadline === undefined ? [] : [this.#deadlineStatement(deadline)]),
      ]);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes(EXPECTATION_FAILURE)) return false;
      throw error;
    }
  }

  #operationStatement(operation: BatchOperation): D1PreparedStatement {
    if (operation.type === 'put') {
      return this.#database
        .prepare(
          `INSERT INTO ${KEY_VALUE_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .bind(operation.key, operation.value.slice());
    }
    return this.#database
      .prepare(`DELETE FROM ${KEY_VALUE_TABLE} WHERE key = ?`)
      .bind(operation.key);
  }

  /**
   * D1 has no transaction timer, so the deadline is a guard statement at the end of the same atomic
   * batch, evaluated by D1's own clock. It reuses the expectation guard table: once the deadline has
   * passed it inserts a row that violates the CHECK constraint, which rolls back every statement.
   */
  #deadlineStatement(deadline: number): D1PreparedStatement {
    return this.#database
      .prepare(
        `INSERT INTO ${EXPECTATION_GUARD_TABLE} (value) SELECT 1 WHERE unixepoch('subsec') * 1000 >= ?`,
      )
      .bind(deadline);
  }

  #expectationStatements(conditions: ConditionalBatchCondition[]): D1PreparedStatement[] {
    const statements: D1PreparedStatement[] = [];
    let clauses: string[] = [];
    let parameters: unknown[] = [];

    const append = () => {
      const matches = clauses.length === 0 ? '1' : clauses.join(' AND ');
      statements.push(
        this.#database
          .prepare(`INSERT INTO ${EXPECTATION_GUARD_TABLE} (value) SELECT 1 WHERE NOT (${matches})`)
          .bind(...parameters),
      );
      clauses = [];
      parameters = [];
    };

    for (const condition of conditions) {
      const parameterCount = condition.expectedValue === null ? 1 : 2;
      if (parameters.length > 0 && parameters.length + parameterCount > MAX_GUARD_PARAMETERS)
        append();
      if (condition.expectedValue === null) {
        clauses.push(`NOT EXISTS (SELECT 1 FROM ${KEY_VALUE_TABLE} WHERE key = ?)`);
        parameters.push(condition.key);
      } else {
        clauses.push(`EXISTS (SELECT 1 FROM ${KEY_VALUE_TABLE} WHERE key = ? AND value = ?)`);
        parameters.push(condition.key, condition.expectedValue.slice());
      }
    }
    append();
    return statements;
  }

  async #deleteAndCount(sql: string, parameters: (string | number)[]): Promise<number> {
    const [, result] = await this.#database.batch([
      this.#database.prepare(sql).bind(...parameters),
      this.#database.prepare('SELECT changes() AS changes'),
    ]);
    const rows = result?.results as ChangesRow[] | undefined;
    return rows?.[0]?.changes ?? 0;
  }

  /** Release this non-owning view. */
  [Symbol.dispose](): void {}
}
