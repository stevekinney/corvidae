import { Database } from 'bun:sqlite';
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

/** A trigger that copies each row of `a` into `b`, written with comments where SQLite allows them. */
const commented: ReadonlyArray<readonly [placement: string, trigger: string]> = [
  [
    'a block comment between CREATE and TRIGGER',
    'create /* c */ trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'block comments with no whitespace around CREATE and TRIGGER',
    'create/* c */trigger/* d */t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'a line comment with no whitespace before it',
    'create-- c\ntrigger-- d\nt after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'several comments of both kinds',
    'create/*1*//*2*/ -- 3\n  /*4*/trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'comments around TEMP',
    'create/**/temp/**/trigger/**/t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'comments around TEMPORARY',
    'create--\ntemporary/* c */trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'semicolons in a comment',
    'create/* ; end; */trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'keywords in a comment',
    '/* create table */create/* table begin case end */trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'quote characters in a comment',
    'create/* it\'s "x [ ` */trigger t after insert on a begin insert into b values (new.x); end;',
  ],
  [
    'comments next to BEGIN, CASE and END',
    'create trigger t after insert on a/**/begin/**/insert into b values (/**/case/**/when new.x > 0 then new.x/**/else/**/0/**/end/**/);/**/end/**/;',
  ],
  [
    'a comment between a dot and a column named end',
    'create/**/trigger t after insert on a begin insert into b select new./**/x from (select 1 as end) as e where e./**/end = 1; end;',
  ],
  [
    'comment markers inside quoted tokens',
    'create/**/trigger "t/*;" after insert on a begin insert into b select new.x from (select 1 as `*/;--`) where \'--;/*\' <> [*/;--]; end;',
  ],
];

describe('a trigger with comments between its words', () => {
  test.each(commented)('stays one statement SQLite runs: %s', (_placement, trigger) => {
    const setup = ['create table a (x);', 'create table b (x);'];
    const following = 'insert into a values (1);';

    const statements = splitSqlStatements([...setup, trigger, following].join('\n'));

    expect(statements).toEqual([...setup, trigger, following]);
    using database = new Database(':memory:');
    for (const statement of statements) database.run(statement);
    expect(database.query('select x from b').all()).toEqual([{ x: 1 }]);
  });

  test('a comment that opens or closes the text changes no statement', () => {
    expect(splitSqlStatements('/**/select 1/**/;/**/select/**/2;--')).toEqual([
      '/**/select 1/**/;',
      '/**/select/**/2;',
    ]);
  });

  test('an unclosed comment or quote after CREATE stays with its statement', () => {
    for (const sql of [
      'create /* trigger t after insert on a begin select 1; end;',
      "create/**/trigger t after insert on a begin select 'x; end;",
    ]) {
      const statements = splitSqlStatements(sql);

      expect(statements).toEqual([sql]);
      using database = new Database(':memory:');
      database.run('create table a (x);');
      expect(() => database.run(statements[0]!)).toThrow();
    }
  });
});
