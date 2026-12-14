/**
 * Rebuilds the upgrade fixture: an on-disk Bun SQLite store written by a PUBLISHED Weft release.
 *
 * Run `bun packages/weft/tests/upgrade-fixture/generate.ts [--directory <empty scratch directory>]`
 * from the repository root. It installs `@lostgradient/weft` at `PUBLISHED_WEFT_VERSION` from npm
 * into the scratch directory, runs `write-store.mjs` there against a fresh database, and copies the
 * database and `provenance.json` beside this file. Tests never download anything: they read the
 * committed copy.
 *
 * Raise `PUBLISHED_WEFT_VERSION` only when a newer release ships AND still stamps the schema
 * versions the current code requires; if the versions differ, the upgrade needs a drain, not a
 * new fixture (`documentation/reference/operating-contract.md`, "Upgrades, retention and
 * maintenance").
 *
 * @module tests/upgrade-fixture/generate
 */

import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decode as decodeMessagePack } from '@msgpack/msgpack';
import { Database } from 'bun:sqlite';

/** The newest published release the fixture was written by. */
const PUBLISHED_WEFT_VERSION = '0.30.1';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));

async function run(command: string[], cwd: string): Promise<void> {
  const child = Bun.spawn(command, { cwd, stdout: 'inherit', stderr: 'inherit' });
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`${command.join(' ')} exited with ${exitCode}`);
}

function readStoredVersion(databasePath: string, key: string): number {
  const database = new Database(databasePath, { readonly: false });
  try {
    const row = database.query('SELECT value FROM kv WHERE key = ?').get(key) as {
      value: Uint8Array | string;
    } | null;
    if (row === null) throw new Error(`The store holds no "${key}" record`);
    const text = typeof row.value === 'string' ? row.value : new TextDecoder().decode(row.value);
    return Number(text);
  } finally {
    database.close();
  }
}

/** The `schemaVersion` every live checkpoint in the store carries; throws when they disagree. */
function readCheckpointSchemaVersion(databasePath: string): number {
  const database = new Database(databasePath, { readonly: false });
  try {
    const rows = database.query("SELECT value FROM kv WHERE key LIKE 'wf:%:ckpt'").all() as Array<{
      value: Uint8Array;
    }>;
    const versions = new Set(
      rows.map((row) => (decodeMessagePack(row.value) as { schemaVersion: number }).schemaVersion),
    );
    const [version] = versions;
    if (versions.size !== 1 || version === undefined) {
      throw new Error(`Expected one checkpoint schema version, found ${[...versions].join(', ')}`);
    }
    return version;
  } finally {
    database.close();
  }
}

const argumentList = Bun.argv.slice(2);
const directoryFlag = argumentList.indexOf('--directory');
const workDirectory =
  directoryFlag === -1
    ? mkdtempSync(join(tmpdir(), 'weft-upgrade-fixture-'))
    : (argumentList[directoryFlag + 1] ?? '');
if (workDirectory === '') throw new Error('--directory needs a path');
mkdirSync(workDirectory, { recursive: true });
if (readdirSync(workDirectory).length > 0) {
  throw new Error(`${workDirectory} is not empty; pass a new directory`);
}

writeFileSync(
  join(workDirectory, 'package.json'),
  JSON.stringify(
    {
      name: 'weft-upgrade-fixture-writer',
      private: true,
      type: 'module',
      dependencies: { '@lostgradient/weft': PUBLISHED_WEFT_VERSION },
    },
    null,
    2,
  ),
);
copyFileSync(join(fixtureDirectory, 'write-store.mjs'), join(workDirectory, 'write-store.mjs'));
copyFileSync(join(fixtureDirectory, 'story.json'), join(workDirectory, 'story.json'));

await run(['bun', 'install'], workDirectory);
const databasePath = join(workDirectory, 'weft.sqlite');
await run(['bun', 'write-store.mjs', databasePath], workDirectory);

const installed = (await Bun.file(
  join(workDirectory, 'node_modules/@lostgradient/weft/package.json'),
).json()) as { version: string };
if (installed.version !== PUBLISHED_WEFT_VERSION) {
  throw new Error(`Installed ${installed.version}, expected ${PUBLISHED_WEFT_VERSION}`);
}

const provenance = {
  weftVersion: installed.version,
  persistedDataSchemaVersion: readStoredVersion(databasePath, 'weft:schema-version'),
  checkpointSchemaVersion: readCheckpointSchemaVersion(databasePath),
};
copyFileSync(databasePath, join(fixtureDirectory, 'weft-store.sqlite'));
copyFileSync(`${databasePath}.recorded.json`, join(fixtureDirectory, 'recorded.json'));
writeFileSync(
  join(fixtureDirectory, 'provenance.json'),
  `${JSON.stringify(provenance, null, 2)}\n`,
);
// The repository formats its JSON with Prettier; format what was written so a rebuild diffs clean.
await run(['bunx', 'prettier', '--write', 'recorded.json', 'provenance.json'], fixtureDirectory);
console.info(`Wrote weft-store.sqlite with Weft ${provenance.weftVersion}`);
