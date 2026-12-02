import { describe, expect, test } from 'bun:test';

import { splitSqlStatements } from './sql-statements.ts';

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

  test('a column named end inside a trigger body does not close the body', () => {
    const trigger =
      'create trigger t after insert on a begin update windows set end = 1; update windows set a = 2, end = case when x then 3 else 4 end where end > 0; end;';
    expect(splitSqlStatements(`${trigger} select 1;`)).toEqual([trigger, 'select 1;']);
  });

  test('a word like end or begin outside a trigger changes nothing', () => {
    expect(splitSqlStatements('begin transaction; select ending, a.end from t; commit;')).toEqual([
      'begin transaction;',
      'select ending, a.end from t;',
      'commit;',
    ]);
  });
});
