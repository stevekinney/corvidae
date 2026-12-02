import { expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { readD1Migrations } from './d1-migrations.ts';

const migrations = new URL('./fixtures/migrations', import.meta.url).pathname;

test('reads each .sql file in filename order', async () => {
  const read = await readD1Migrations(migrations);
  expect(read.map(({ name }) => name)).toEqual(['0001_create_notes.sql', '0002_audit_notes.sql']);
  expect(read[0]?.queries).toEqual([
    '-- Notes, and a note whose text holds a semicolon; it must not split the statement.\nCREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);',
    "INSERT INTO notes (body) VALUES ('first; seeded');",
  ]);
  // The second file holds a table and a trigger whose body keeps its semicolons.
  expect(read[1]?.queries).toHaveLength(2);
  expect(read[1]?.queries[1]).toContain("VALUES (NEW.id, 'inserted');\nEND;");
});

test('throws when the directory is missing', async () => {
  const failure = await rejectionOf(readD1Migrations(`${migrations}/missing`));
  expect((failure as Error).message).toContain('migrations/missing');
});
