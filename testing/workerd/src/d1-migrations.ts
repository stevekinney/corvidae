import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { D1Migration } from './runtime.ts';
import { splitSqlStatements } from './sql-statements.ts';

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
