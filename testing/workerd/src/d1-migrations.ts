import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { D1Migration } from './runtime.ts';

/** A statement that creates a trigger, whose `BEGIN ... END` body holds semicolons. */
const TRIGGER_START = /^\s*create\s+(?:temp(?:orary)?\s+)?trigger\b/i;
const WORD = /[A-Za-z_][A-Za-z0-9_$]*/y;

/** The end of the quoted run that starts at `start`, where a doubled quote is an escaped quote. */
function endOfQuoted(sql: string, start: number, close: string): number {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === close) {
      if (sql[index + 1] === close) index += 2;
      else return index + 1;
    } else {
      index += 1;
    }
  }
  return sql.length;
}

/** The end of the comment that starts at `start`, whether `--` to the line's end or a block. */
function endOfComment(sql: string, start: number): number {
  if (sql[start + 1] === '-') {
    const newline = sql.indexOf('\n', start);
    return newline === -1 ? sql.length : newline;
  }
  const close = sql.indexOf('*/', start + 2);
  return close === -1 ? sql.length : close + 2;
}

/**
 * Split SQL into statements on its semicolons, except those inside a `--` or block comment, a
 * quoted string or identifier, or the `BEGIN ... END` body of a trigger (where a `CASE ... END`
 * does not close the body). Each statement keeps its trailing semicolon, and a run of nothing but
 * whitespace and comments is dropped.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  // The statement as written, comments included, and the same without comments.
  let raw = '';
  let code = '';
  let depth = 0;
  const finish = (): void => {
    // A lone semicolon is an empty statement.
    if (code.trim().replace(/;$/, '').trim() !== '') statements.push(raw.trim());
    raw = '';
    code = '';
    depth = 0;
  };
  let index = 0;
  while (index < sql.length) {
    const character = sql[index]!;
    const next = sql[index + 1];
    if ((character === '-' && next === '-') || (character === '/' && next === '*')) {
      const end = endOfComment(sql, index);
      raw += sql.slice(index, end);
      index = end;
    } else if (character === "'" || character === '"' || character === '`' || character === '[') {
      const end = endOfQuoted(sql, index, character === '[' ? ']' : character);
      raw += sql.slice(index, end);
      code += sql.slice(index, end);
      index = end;
    } else if (/[A-Za-z_]/.test(character)) {
      WORD.lastIndex = index;
      const word = WORD.exec(sql)![0];
      const keyword = word.toLowerCase();
      // A word after a dot is a column or table name, never a keyword.
      if (!code.endsWith('.')) {
        if (keyword === 'begin' && depth === 0 && TRIGGER_START.test(code)) depth = 1;
        else if (keyword === 'case' && depth > 0) depth += 1;
        else if (keyword === 'end' && depth > 0) depth -= 1;
      }
      raw += word;
      code += word;
      index += word.length;
    } else if (character === ';' && depth === 0) {
      raw += character;
      code += character;
      finish();
      index += 1;
    } else {
      raw += character;
      code += character;
      index += 1;
    }
  }
  finish();
  return statements;
}

/**
 * Read the `.sql` files of `directory`, in filename order, as migrations. A migration's name is
 * its filename and its queries are the file's statements. Throws when the directory is missing.
 */
export async function readD1Migrations(directory: string): Promise<D1Migration[]> {
  let entries: { name: string; isFile(): boolean }[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (failure) {
    throw new Error(
      `Unable to read the D1 migrations directory ${directory}: ${failure instanceof Error ? failure.message : String(failure)}`,
      { cause: failure },
    );
  }
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .toSorted();
  return Promise.all(
    names.map(async (name) => ({
      name,
      queries: splitSqlStatements(await Bun.file(join(directory, name)).text()),
    })),
  );
}
