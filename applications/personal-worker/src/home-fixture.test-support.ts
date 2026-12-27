/**
 * The frozen home in `fixtures/home.v1.json`, and the changes a newer program could have made to
 * one. The home was written by the program that first stored each of these records, and killed
 * during a call. Nothing regenerates it: a new format adds a fixture beside it.
 *
 * `home.v1.json` was made once, on 2026-12-27, by the program at commit
 * 8d8b0f0e103028bb4470b86f637f99e0f486be8a, with a script that isn't kept. To make the next one, do
 * the same in a throwaway test at the commit whose format it freezes, with an empty `HOME`:
 *
 * - `readyWorld('openai', 'chatgpt')` pairs a new home and connects both providers to the fakes.
 * - `world.ready('openai')` starts `run`. One task is asked for and its receipt waited for.
 * - `world.state.answer` is set to one that never settles, a second task is asked for, and the
 *   process gets `SIGKILL` once the provider has its request. That leaves the call `sending`, and
 *   `instance.lock` and `model-connections/lock` stale.
 * - `PRAGMA wal_checkpoint(TRUNCATE)` runs on `enrollment.sqlite`, and its `-wal` and `-shm` go.
 * - Every file and folder under the home becomes an entry: its path, its permission bits, and its
 *   text, or base64 for a `.sqlite` file.
 * - By hand, `home` in `installation.json` becomes a path under `/home/example`, and
 *   `standsInFor` is written first. Nothing else is changed.
 * - `gitleaks dir <folder> --config scripts/npm-release-gitleaks.toml` finds nothing.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { importEncryptionKey } from '@lostgradient/cryptography';
import {
  openRecord,
  SEALED_CREDENTIAL_VERSION,
  sealRecord,
  type CredentialBinding,
} from '@lostgradient/model-connections/credential-store';
import {
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  ENROLLMENT_STORAGE_KEY,
  type EnrollmentRecord,
} from '@lostgradient/worker-host';

import fixture from './fixtures/home.v1.json' with { type: 'json' };

type Entry =
  | { readonly kind: 'directory'; readonly mode: string }
  | { readonly kind: 'text'; readonly mode: string; readonly text: string }
  | { readonly kind: 'bytes'; readonly mode: string; readonly base64: string };

/** The call the frozen home was killed over: the second its engine was asked for. */
export const interruptedOperation = 'async-act:v1:question-2:0:1';

const databaseIn = (home: string) => join(home, 'enrollment.sqlite');

/** Changes the closed database at `home`, and leaves one file as a clean close does. */
export function changeDatabase(home: string, change: (database: Database) => void): void {
  const path = databaseIn(home);
  const database = new Database(path, { readwrite: true, create: false });
  try {
    change(database);
    database.run('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    database.close();
  }
  for (const suffix of ['-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
}

/** Writes one row's text, leaving its write time as it is. */
export function putRow(database: Database, key: string, text: string): void {
  database.run(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    [key, new TextEncoder().encode(text)],
  );
}

/** The pairing a home holds, with the secret that proves it. */
export type FrozenPairing = { readonly enrollment: EnrollmentRecord; readonly secret: string };

/**
 * Writes the frozen home to `home`, replacing what is there. It changes two values: where the home
 * is, and the controller's address, which differs for each test.
 */
export function writeFrozenHome(home: string, controller: string): FrozenPairing {
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { mode: 0o700 });
  for (const [name, entry] of Object.entries(fixture.entries as Record<string, Entry>)) {
    const path = join(home, name);
    const mode = Number.parseInt(entry.mode, 8);
    if (entry.kind === 'directory') mkdirSync(path, { mode });
    else
      writeFileSync(
        path,
        entry.kind === 'text' ? entry.text : Buffer.from(entry.base64, 'base64'),
        {
          mode,
        },
      );
  }
  const installationPath = join(home, 'installation.json');
  const text = readFileSync(installationPath, 'utf8');
  const recorded = (JSON.parse(text) as { home: string }).home;
  writeFileSync(installationPath, text.replace(JSON.stringify(recorded), JSON.stringify(home)));

  let enrollment: EnrollmentRecord | undefined;
  changeDatabase(home, (database) => {
    const row = database
      .query<{ value: Uint8Array }, [string]>('SELECT value FROM kv WHERE key = ?')
      .get(ENROLLMENT_STORAGE_KEY);
    const decoded = decodeEnrollmentRecord(new Uint8Array(row!.value));
    if (!decoded.ok) throw new Error(decoded.code);
    const { controlPlane } = decoded.record;
    enrollment = { ...decoded.record, controlPlane: { ...controlPlane, origin: controller } };
    putRow(
      database,
      ENROLLMENT_STORAGE_KEY,
      new TextDecoder().decode(encodeEnrollmentRecord(enrollment)),
    );
  });
  const { binding } = enrollment!;
  if (binding.state !== 'active') throw new Error(binding.state);
  const secret = readFileSync(
    join(home, 'secrets', binding.secretReference.split('/')[1]!),
    'utf8',
  );
  return { enrollment: enrollment!, secret };
}

/** Rewrites one JSON file in place. */
export function rewriteJson(path: string, change: (value: Record<string, unknown>) => object) {
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify(change(value)));
}

/** The sealed records of a home, by the provider and name each envelope carries outside its seal. */
const sealedRecords = {
  state: ['personal-worker', 'state'],
  list: ['connection-registry', 'registry'],
  eligibility: ['chatgpt-sign-in', 'eligibility'],
  apiKey: ['openai', 'api-key'],
  host: ['chatgpt-sign-in', 'host'],
  pointer: ['chatgpt-sign-in', 'pointer'],
  account: ['chatgpt-sign-in', 'account-'],
} as const;

/** One of a home's sealed records. */
export type SealedRecordName = keyof typeof sealedRecords;

const secretsIn = (home: string) => join(home, 'model-connections', 'secrets');

function findSealed(home: string, name: SealedRecordName) {
  const [provider, connection] = sealedRecords[name];
  for (const file of readdirSync(secretsIn(home))) {
    if (!file.startsWith('sealed-credential-')) continue;
    const path = join(secretsIn(home), file);
    const text = readFileSync(path, 'utf8');
    const { binding } = JSON.parse(text) as { binding: CredentialBinding };
    if (binding.provider === provider && binding.connectionId.startsWith(connection))
      return { path, text, binding };
  }
  throw new Error(`The home holds no ${name} record.`);
}

/** Makes one sealed record a newer version of itself, inside an envelope of today's version. */
export async function makeRecordNewer(home: string, name: SealedRecordName): Promise<void> {
  const { path, text, binding } = findSealed(home, name);
  const { key } = JSON.parse(
    readFileSync(join(secretsIn(home), 'worker-connection-key'), 'utf8'),
  ) as { key: string };
  const keys = { current: await importEncryptionKey(key) };
  const opened = await openRecord(text, binding, keys);
  if (opened === undefined) throw new Error(`The ${name} record cannot be opened.`);
  const newer = { ...(opened.value as object), version: 2 };
  writeFileSync(path, await sealRecord(binding, JSON.stringify(newer), keys));
}

/** Makes the envelope of one sealed record a newer version, which no key is needed to see. */
export function makeEnvelopeNewer(home: string, name: SealedRecordName): void {
  rewriteJson(findSealed(home, name).path, (value) => ({
    ...value,
    version: SEALED_CREDENTIAL_VERSION + 1,
  }));
}
