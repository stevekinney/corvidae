import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { readD1Migrations, splitSqlStatements } from './d1-migrations.ts';

const migrations = new URL('./fixtures/migrations', import.meta.url).pathname;

describe('splitSqlStatements', () => {
  test('splits on semicolons and keeps each one', () => {
    expect(splitSqlStatements('create table a (x);\ncreate table b (y);')).toEqual([
      'create table a (x);',
      'create table b (y);',
    ]);
  });

  test('keeps a last statement that has no semicolon', () => {
    expect(splitSqlStatements('select 1; select 2')).toEqual(['select 1;', 'select 2']);
  });

  test('drops empty statements and text that is only comments', () => {
    expect(splitSqlStatements(';; select 1; ;\n-- trailing\n/* only a comment */')).toEqual([
      'select 1;',
    ]);
  });

  test('ignores a semicolon in a line comment', () => {
    expect(splitSqlStatements('select 1 -- one; two\n, 2; select 3;')).toEqual([
      'select 1 -- one; two\n, 2;',
      'select 3;',
    ]);
  });

  test('ignores a semicolon in a block comment', () => {
    expect(splitSqlStatements('select /* a; b\n; c */ 1; select 2;')).toEqual([
      'select /* a; b\n; c */ 1;',
      'select 2;',
    ]);
  });

  test('ignores a semicolon in a single-quoted string, with an escaped quote', () => {
    expect(splitSqlStatements("insert into t values ('a;b', 'it''s; fine'); select 1;")).toEqual([
      "insert into t values ('a;b', 'it''s; fine');",
      'select 1;',
    ]);
  });

  test('ignores a semicolon in a quoted identifier', () => {
    expect(splitSqlStatements('select "a;b", `c;d`, [e;f] from t; select 1;')).toEqual([
      'select "a;b", `c;d`, [e;f] from t;',
      'select 1;',
    ]);
  });

  test('ignores a quote or comment marker inside the other kind of text', () => {
    expect(splitSqlStatements("select '-- not a comment; /* nor this', 1; select 2;")).toEqual([
      "select '-- not a comment; /* nor this', 1;",
      'select 2;',
    ]);
    expect(splitSqlStatements("select 1 /* it's; fine */; select 2;")).toEqual([
      "select 1 /* it's; fine */;",
      'select 2;',
    ]);
  });

  test('keeps a trigger body, with its semicolons, as one statement', () => {
    const trigger = [
      'create trigger t after insert on a',
      'begin',
      '  insert into b values (new.x);',
      '  update c set n = n + 1;',
      'end;',
    ].join('\n');
    expect(splitSqlStatements(`${trigger}\nselect 1;`)).toEqual([trigger, 'select 1;']);
  });

  test('a CASE ... END in a trigger body does not close the body', () => {
    const trigger = [
      'create temp trigger t after insert on a',
      'begin',
      "  insert into b values (case when new.x > 1 then 'big' else 'small' end);",
      '  update c set n = n + 1;',
      'end;',
    ].join('\n');
    expect(splitSqlStatements(`${trigger}\nselect 1;`)).toEqual([trigger, 'select 1;']);
  });

  test('unclosed text stays in its statement, for the database to refuse', () => {
    expect(splitSqlStatements("select 'unclosed; select 2;")).toEqual([
      "select 'unclosed; select 2;",
    ]);
    expect(splitSqlStatements('select 1 /* unclosed; select 2;')).toEqual([
      'select 1 /* unclosed; select 2;',
    ]);
    expect(splitSqlStatements('create trigger t after insert on a begin select 1;')).toEqual([
      'create trigger t after insert on a begin select 1;',
    ]);
  });

  test('a word like end or begin outside a trigger changes nothing', () => {
    expect(splitSqlStatements('begin transaction; select ending, a.end from t; commit;')).toEqual([
      'begin transaction;',
      'select ending, a.end from t;',
      'commit;',
    ]);
  });
});

describe('readD1Migrations', () => {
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
});
