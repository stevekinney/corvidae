/**
 * The passkey, invite and recovery code tables, and how this package runs statements on them. Their
 * names, columns and stored values outlive a release: a change is a new migration that only adds.
 */
import type { SqlDatabase, SqlMigration, SqlStatement, SqlStatementResult } from './sql/index.ts';

type Dialect = SqlDatabase['dialect'];
type Parameters = SqlStatement['parameters'];

/** A statement written with `?`, in the placeholders of its dialect. */
export function statement(dialect: Dialect, sql: string, ...parameters: Parameters): SqlStatement {
  let index = 0;
  return {
    sql: dialect === 'sqlite' ? sql : sql.replaceAll('?', () => `$${(index += 1)}`),
    parameters,
  };
}

/**
 * The migrations of the passkey tables, for `migrate` from `@lostgradient/credentials/sql`. Both
 * dialects get the same tables and columns.
 */
export function migrations(dialect: Dialect): SqlMigration[] {
  if (dialect !== 'sqlite' && dialect !== 'postgres')
    throw new TypeError('The dialect is `sqlite` or `postgres`.');
  // SQLite's `integer` already holds 64 bits.
  const whole = dialect === 'sqlite' ? 'integer' : 'bigint';
  return [
    {
      id: 'passkeys-001',
      statements: [
        `CREATE TABLE credentials_passkeys (
          credential_id text PRIMARY KEY NOT NULL,
          person_id text NOT NULL,
          user_handle text NOT NULL,
          public_key text NOT NULL,
          sign_count ${whole} NOT NULL,
          transports text NOT NULL,
          synced integer NOT NULL,
          authenticator_id text NOT NULL,
          created_at ${whole} NOT NULL,
          last_used_at ${whole} NOT NULL
        )`,
        'CREATE INDEX credentials_passkeys_person ON credentials_passkeys (person_id)',
        // No index on `person_id`: a join sets it, and on Postgres an update of an indexed column
        // also writes to the index the next join's guard reads, which rolls one of them back.
        `CREATE TABLE credentials_invites (
          id text PRIMARY KEY NOT NULL,
          code_hash text NOT NULL UNIQUE,
          person_id text,
          created_at ${whole} NOT NULL,
          expires_at ${whole} NOT NULL,
          used_at ${whole}
        )`,
        `CREATE TABLE credentials_recovery_codes (
          person_id text PRIMARY KEY NOT NULL,
          code_hash text NOT NULL UNIQUE,
          created_at ${whole} NOT NULL,
          claimed_at ${whole},
          used_at ${whole}
        )`,
      ].map((sql) => statement(dialect, sql)),
    },
  ];
}

/**
 * Runs this package's statements as one batch, then the application's in the same batch, and
 * returns the results of this package's.
 *
 * Postgres reads a small table in full whatever its indexes, and a serializable transaction then
 * conflicts with every write to that table, so people using different codes at one moment would
 * roll each other back. Turning full reads off for these statements keeps each to its own rows.
 */
export async function runBatch(
  database: SqlDatabase,
  own: readonly SqlStatement[],
  application: readonly SqlStatement[] = [],
): Promise<SqlStatementResult[]> {
  if (database.dialect === 'sqlite') {
    const results = await database.batch([...own, ...application]);
    return results.slice(0, own.length);
  }
  const results = await database.batch(
    application.length === 0
      ? [statement('postgres', 'SET LOCAL enable_seqscan = off'), ...own]
      : [
          statement('postgres', fullReadsOff),
          ...own,
          statement('postgres', fullReadsAsBefore),
          ...application,
        ],
  );
  return results.slice(1, own.length + 1);
}

/**
 * Turns full reads off for a transaction and keeps the value the session had, in a setting of this
 * package's that ends with the transaction. `CASE` makes Postgres keep the value first.
 */
const fullReadsOff = `SELECT set_config('enable_seqscan',
  CASE WHEN set_config('credentials.enable_seqscan', current_setting('enable_seqscan'), true) IS NOT NULL
    THEN 'off' END, true)`;
const fullReadsAsBefore =
  "SELECT set_config('enable_seqscan', current_setting('credentials.enable_seqscan'), true)";

/**
 * Whether Postgres gave up on a batch because of others at the same moment. Nothing was kept and
 * the same request can succeed, so nobody may be told that their code or passkey is wrong.
 */
export function isConflict(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return code === '40001' || code === '40P01';
}

/** A stored passkey. */
export type PasskeyRow = {
  credentialId: string;
  personId: string;
  userHandle: string;
  /** The COSE key as base64url. */
  publicKey: string;
  signCount: number;
  transports: string[];
  synced: boolean;
  authenticatorId: string;
  createdAt: number;
  lastUsedAt: number;
};

const passkeyColumns =
  'credential_id, person_id, user_handle, public_key, sign_count, transports, synced, authenticator_id, created_at, last_used_at';

function passkeyRow(row: Record<string, unknown>): PasskeyRow {
  return {
    credentialId: row['credential_id'] as string,
    personId: row['person_id'] as string,
    userHandle: row['user_handle'] as string,
    publicKey: row['public_key'] as string,
    signCount: row['sign_count'] as number,
    transports: JSON.parse(row['transports'] as string) as string[],
    synced: row['synced'] === 1,
    authenticatorId: row['authenticator_id'] as string,
    createdAt: row['created_at'] as number,
    lastUsedAt: row['last_used_at'] as number,
  };
}

/** Stores a new passkey. The batch fails when its credential id is already stored. */
export const insertPasskey = (dialect: Dialect, row: PasskeyRow): SqlStatement =>
  statement(
    dialect,
    `INSERT INTO credentials_passkeys (${passkeyColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.credentialId,
    row.personId,
    row.userHandle,
    row.publicKey,
    row.signCount,
    JSON.stringify(row.transports),
    row.synced ? 1 : 0,
    row.authenticatorId,
    row.createdAt,
    row.lastUsedAt,
  );

/** One passkey, whoever owns it. */
export async function readPasskey(
  database: SqlDatabase,
  credentialId: string,
): Promise<PasskeyRow | null> {
  const [found] = await runBatch(database, [
    statement(
      database.dialect,
      `SELECT ${passkeyColumns} FROM credentials_passkeys WHERE credential_id = ?`,
      credentialId,
    ),
  ]);
  const row = found?.rows[0];
  return row ? passkeyRow(row) : null;
}

/** One person's passkeys, oldest first. */
export async function readPasskeys(database: SqlDatabase, personId: string): Promise<PasskeyRow[]> {
  const [found] = await runBatch(database, [
    statement(
      database.dialect,
      `SELECT ${passkeyColumns} FROM credentials_passkeys WHERE person_id = ? ORDER BY created_at, credential_id`,
      personId,
    ),
  ]);
  return (found?.rows ?? []).map(passkeyRow);
}

/**
 * Records a sign-in. `false`, writing nothing, when the passkey is gone or a sign-in with this
 * count or a higher one was recorded since it was read. A passkey that doesn't count stays at 0.
 */
export async function recordUse(
  database: SqlDatabase,
  credentialId: string,
  use: { signCount: number; synced: boolean; at: number },
): Promise<boolean> {
  const [changed] = await runBatch(database, [
    statement(
      database.dialect,
      `UPDATE credentials_passkeys SET sign_count = ?, synced = ?, last_used_at = ?
       WHERE credential_id = ? AND (sign_count < ? OR (sign_count = 0 AND sign_count = ?))`,
      use.signCount,
      use.synced ? 1 : 0,
      use.at,
      credentialId,
      use.signCount,
      use.signCount,
    ),
  ]);
  return changed?.changedRows === 1;
}

/** Deletes one passkey of a person. */
export async function deletePasskey(
  database: SqlDatabase,
  personId: string,
  credentialId: string,
): Promise<void> {
  await runBatch(database, [
    statement(
      database.dialect,
      'DELETE FROM credentials_passkeys WHERE credential_id = ? AND person_id = ?',
      credentialId,
      personId,
    ),
  ]);
}

/** Deletes every row that names a person. */
export async function deletePersonRows(database: SqlDatabase, personId: string): Promise<void> {
  await runBatch(
    database,
    ['credentials_passkeys', 'credentials_recovery_codes', 'credentials_invites'].map((table) =>
      statement(database.dialect, `DELETE FROM ${table} WHERE person_id = ?`, personId),
    ),
  );
}
