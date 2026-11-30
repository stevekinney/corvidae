import { expect, test } from 'bun:test';

import { migrate, type D1Database } from './d1.ts';
import * as publicExports from './index.ts';
import {
  EXPECTATION_GUARD_TABLE,
  KEY_VALUE_TABLE,
  migrationSql,
  migrations,
  type D1Migration,
} from './migrations.ts';

const VERSION_ONE_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS storage_d1_kv (key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS storage_d1_expectation_guard (value INTEGER NOT NULL CHECK (value = 0))',
];

test('exports the migrations, the migration type and the renderer from the package entry', () => {
  expect(publicExports.migrations).toBe(migrations);
  expect(publicExports.migrationSql).toBe(migrationSql);
  const typed: publicExports.D1Migration = migrations[0] as D1Migration;
  expect(typed.version).toBe(1);
});

test('has the documented shapes and is deeply frozen', () => {
  expect(Array.isArray(migrations)).toBe(true);
  expect(Object.isFrozen(migrations)).toBe(true);
  for (const migration of migrations) {
    expect(typeof migration.version).toBe('number');
    expect(typeof migration.name).toBe('string');
    expect(Array.isArray(migration.statements)).toBe(true);
    expect(migration.statements.every((statement) => typeof statement === 'string')).toBe(true);
    expect(Object.isFrozen(migration)).toBe(true);
    expect(Object.isFrozen(migration.statements)).toBe(true);
  }
});

test('renders version 1 with each statement terminated and joined by a newline', () => {
  const [first] = migrations;
  expect(first).toBeDefined();
  expect(migrationSql(first as D1Migration)).toBe(
    [
      'CREATE TABLE IF NOT EXISTS storage_d1_kv (key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID;',
      'CREATE TABLE IF NOT EXISTS storage_d1_expectation_guard (value INTEGER NOT NULL CHECK (value = 0));',
    ].join('\n'),
  );
});

test('holds version 1 only, and its statements are the two tables migrate() always created', () => {
  expect(migrations).toHaveLength(1);
  expect(migrations[0]?.version).toBe(1);
  expect(migrations[0]?.statements).toEqual(VERSION_ONE_STATEMENTS);
});

test('keeps the structural rules for every migration', () => {
  const names = new Set<string>();
  migrations.forEach((migration, index) => {
    expect(migration.version).toBe(index + 1);
    expect(migration.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(names.has(migration.name)).toBe(false);
    names.add(migration.name);
    expect(migration.statements.length).toBeGreaterThan(0);
    for (const statement of migration.statements) {
      expect(
        statement.startsWith('CREATE TABLE IF NOT EXISTS ') ||
          statement.startsWith('CREATE INDEX IF NOT EXISTS '),
      ).toBe(true);
      expect(statement).not.toMatch(/[\r\n]/);
    }
  });
});

test('pins every released version so an edit fails and says to add a new version', () => {
  const pinned: Record<number, readonly string[]> = { 1: VERSION_ONE_STATEMENTS };
  for (const [version, statements] of Object.entries(pinned)) {
    const migration = migrations.find((candidate) => candidate.version === Number(version));
    const message = `Migration version ${version} is published and immutable: add a new version instead of editing it.`;
    expect(migration, message).toBeDefined();
    expect(migration?.statements, message).toEqual(statements);
  }
});

test('migrate() runs every statement of every migration in order through exec, once per call', async () => {
  const executed: string[] = [];
  const database = {
    async exec(query: string) {
      executed.push(query);
    },
  } as unknown as D1Database;

  await migrate(database);
  expect(executed).toEqual(migrations.flatMap((migration) => [...migration.statements]));
  await migrate(database);
  expect(executed).toHaveLength(
    migrations.flatMap((migration) => [...migration.statements]).length * 2,
  );
});

test('names the same tables in the migrations that the queries use', () => {
  const statements = migrations.flatMap((migration) => [...migration.statements]);
  for (const table of [KEY_VALUE_TABLE, EXPECTATION_GUARD_TABLE]) {
    expect(statements.some((statement) => statement.includes(` ${table} `))).toBe(true);
  }
  expect(KEY_VALUE_TABLE).toBe('storage_d1_kv');
  expect(EXPECTATION_GUARD_TABLE).toBe('storage_d1_expectation_guard');
});

test('defines the table-name constants once, in migrations.ts, and imports them in d1.ts', async () => {
  const d1Source = await Bun.file(new URL('./d1.ts', import.meta.url)).text();
  expect(d1Source).not.toMatch(/const\s+(KEY_VALUE_TABLE|EXPECTATION_GUARD_TABLE)\b/);
  expect(d1Source).toMatch(/from '\.\/migrations\.ts'/);
  expect(d1Source).not.toMatch(/CREATE (TABLE|INDEX)/);
  const migrationsSource = await Bun.file(new URL('./migrations.ts', import.meta.url)).text();
  expect(migrationsSource).toMatch(/export const KEY_VALUE_TABLE = /);
  expect(migrationsSource).toMatch(/export const EXPECTATION_GUARD_TABLE = /);
});
