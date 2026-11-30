import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { startWorker, type RunningWorker } from '@lostgradient/workerd-testing';
import { D1Storage, migrate, migrationSql, migrations, type D1Database } from './index.ts';

const entry = new URL('./fixture-worker.ts', import.meta.url).pathname;
const bytes = (value: string) => new TextEncoder().encode(value);

type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null };
type ColumnRow = {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: unknown;
  pk: number;
};

const EXPECTED_TABLES = ['storage_d1_expectation_guard', 'storage_d1_kv'];

let worker: RunningWorker;

beforeAll(async () => {
  worker = await startWorker({ entry, d1Databases: ['MIGRATED', 'EXPORTED', 'EXISTING'] });
});

afterAll(async () => {
  await worker.dispose();
});

async function open(name: string): Promise<D1Database> {
  return (await worker.getD1Database(name)) as D1Database;
}

async function applyExported(database: D1Database): Promise<void> {
  for (const migration of migrations) await database.exec(migrationSql(migration));
}

async function schemaRows(database: D1Database): Promise<SchemaRow[]> {
  const result = await database
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
    )
    .all<SchemaRow>();
  return result.results;
}

async function tableInfo(database: D1Database, table: string): Promise<ColumnRow[]> {
  const result = await database.prepare(`PRAGMA table_info(${table})`).all<ColumnRow>();
  return result.results;
}

describe('exported migrations', () => {
  it('build the same schema as migrate()', async () => {
    const migrated = await open('MIGRATED');
    const exported = await open('EXPORTED');
    await migrate(migrated);
    await applyExported(exported);

    const migratedRows = await schemaRows(migrated);
    expect(migratedRows.map((row) => row.name)).toEqual(EXPECTED_TABLES);
    expect(await schemaRows(exported)).toEqual(migratedRows);
    for (const table of EXPECTED_TABLES) {
      const columns = await tableInfo(migrated, table);
      expect(columns.length).toBeGreaterThan(0);
      expect(await tableInfo(exported, table)).toEqual(columns);
    }
  });

  it('keep rows and schema on a migrated database, and migrate() afterwards changes nothing', async () => {
    const database = await open('EXISTING');
    await migrate(database);
    const storage = new D1Storage(database);
    await storage.put('preserved', bytes('before'));
    const schemaBefore = await schemaRows(database);

    await applyExported(database);
    expect(await storage.get('preserved')).toEqual(bytes('before'));
    expect(await schemaRows(database)).toEqual(schemaBefore);

    await storage.put('second', bytes('written'));
    await migrate(database);
    expect(await storage.get('preserved')).toEqual(bytes('before'));
    expect(await storage.get('second')).toEqual(bytes('written'));
    expect(await schemaRows(database)).toEqual(schemaBefore);
  });
});
