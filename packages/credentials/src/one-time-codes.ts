/**
 * Invite and recovery codes: four groups of four characters from Crockford's base 32 alphabet, 80
 * random bits. Only the SHA-256 of the sixteen characters is stored. That format outlives a
 * release, because people keep their codes on paper.
 */
import { hashText, randomToken } from './encoding.ts';
import { runBatch, statement } from './passkey-tables.ts';
import { guard, type SqlDatabase, type SqlStatement } from './sql/index.ts';

/** Without `I`, `L`, `O` and `U`. */
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** How long a use of a recovery code holds it, if the use never finishes. */
const recoveryHold = 60_000;

/** A new code, as a person reads it. */
export function createCode(): string {
  // 256 is a multiple of 32, so the remainder favors no character.
  const characters = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (byte) => alphabet[byte % 32]!,
  ).join('');
  return characters.match(/.{4}/g)!.join('-');
}

/**
 * The hash a typed code is stored under, or `null` when it can't be a code. Case, spaces and
 * hyphens don't matter, and neither does `O` for `0` or `I` or `L` for `1`. Any Unicode dash is a
 * hyphen, because editors and mail programs turn hyphens into other dashes.
 */
export async function hashCode(typed: string): Promise<string | null> {
  const characters = typed
    .replace(/[\s\p{Dash_Punctuation}]/gu, '')
    .toUpperCase()
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(characters) ? hashText(characters) : null;
}

// Invites

/** Stores a new invite and returns its id with its code, which nothing can read again. */
export async function createInvite(
  database: SqlDatabase,
  expiresAt: number,
  now: number,
): Promise<{ id: string; code: string }> {
  const id = randomToken(16);
  const code = createCode();
  await runBatch(database, [
    statement(
      database.dialect,
      'INSERT INTO credentials_invites (id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)',
      id,
      await hashCode(code),
      now,
      expiresAt,
    ),
  ]);
  return { id, code };
}

/** Deletes an invite nobody has used. Its code is then unknown. */
export async function revokeInvite(database: SqlDatabase, id: string): Promise<void> {
  await runBatch(database, [
    statement(
      database.dialect,
      'DELETE FROM credentials_invites WHERE id = ? AND used_at IS NULL',
      id,
    ),
  ]);
}

/** Why an invite can't be used at `now`, or `null` when it can. */
export async function inviteRefusal(
  database: SqlDatabase,
  hash: string,
  now: number,
): Promise<'invalid-code' | 'expired' | null> {
  const [found] = await runBatch(database, [
    statement(
      database.dialect,
      'SELECT expires_at, used_at FROM credentials_invites WHERE code_hash = ?',
      hash,
    ),
  ]);
  const invite = found?.rows[0];
  if (!invite || invite['used_at'] !== null) return 'invalid-code';
  return (invite['expires_at'] as number) <= now ? 'expired' : null;
}

/** Stops its batch unless the invite can be used at `now`, then marks it used by `personId`. */
export const useInvite = (
  dialect: SqlDatabase['dialect'],
  hash: string,
  personId: string,
  now: number,
): SqlStatement[] => [
  guard(
    dialect,
    statement(
      dialect,
      'EXISTS (SELECT 1 FROM credentials_invites WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?)',
      hash,
      now,
    ),
  ),
  statement(
    dialect,
    'UPDATE credentials_invites SET used_at = ?, person_id = ? WHERE code_hash = ?',
    now,
    personId,
    hash,
  ),
];

// Recovery codes

/** Gives a person a new recovery code in place of any old one, used or not. */
export const putRecoveryCode = (
  dialect: SqlDatabase['dialect'],
  personId: string,
  hash: string,
  now: number,
): SqlStatement =>
  statement(
    dialect,
    `INSERT INTO credentials_recovery_codes (person_id, code_hash, created_at) VALUES (?, ?, ?)
     ON CONFLICT (person_id) DO UPDATE SET code_hash = excluded.code_hash,
       created_at = excluded.created_at, claimed_at = NULL, used_at = NULL`,
    personId,
    hash,
    now,
  );

/** Deletes a person's recovery code if it is still this one, and leaves any that replaced it. */
export async function deleteRecoveryCode(
  database: SqlDatabase,
  personId: string,
  hash: string,
): Promise<void> {
  await runBatch(database, [
    statement(
      database.dialect,
      'DELETE FROM credentials_recovery_codes WHERE person_id = ? AND code_hash = ?',
      personId,
      hash,
    ),
  ]);
}

/** When a person's recovery code was made and used, in epoch milliseconds. */
export async function readRecoveryCode(
  database: SqlDatabase,
  personId: string,
): Promise<{ createdAt: number; usedAt: number | null } | null> {
  const [found] = await runBatch(database, [
    statement(
      database.dialect,
      'SELECT created_at, used_at FROM credentials_recovery_codes WHERE person_id = ?',
      personId,
    ),
  ]);
  const row = found?.rows[0];
  return row
    ? { createdAt: row['created_at'] as number, usedAt: row['used_at'] as number | null }
    : null;
}

/**
 * A recovery code held by one use. The time of the claim tells it from any other: a later claim
 * comes at least a minute after it, or after a release that ended it.
 */
export type RecoveryClaim = { hash: string; claimedAt: number; personId: string };

/**
 * Holds an unused code for one use. `held` when another use holds it, which says nothing against
 * the code, and `unknown` when it is used or no longer anyone's.
 */
export async function claimRecoveryCode(
  database: SqlDatabase,
  hash: string,
  now: number,
): Promise<RecoveryClaim | 'held' | 'unknown'> {
  const { dialect } = database;
  const [claimed, left] = await runBatch(database, [
    statement(
      dialect,
      `UPDATE credentials_recovery_codes SET claimed_at = ?
       WHERE code_hash = ? AND used_at IS NULL AND (claimed_at IS NULL OR claimed_at <= ?)
       RETURNING person_id`,
      now,
      hash,
      now - recoveryHold,
    ),
    statement(dialect, 'SELECT used_at FROM credentials_recovery_codes WHERE code_hash = ?', hash),
  ]);
  const owner = claimed?.rows[0];
  if (owner) return { hash, claimedAt: now, personId: owner['person_id'] as string };
  return left?.rows[0]?.['used_at'] === null ? 'held' : 'unknown';
}

/** Ends a hold without using the code. */
export async function releaseRecoveryCode(
  database: SqlDatabase,
  { hash, claimedAt }: RecoveryClaim,
): Promise<void> {
  await runBatch(database, [
    statement(
      database.dialect,
      'UPDATE credentials_recovery_codes SET claimed_at = NULL WHERE code_hash = ? AND claimed_at = ? AND used_at IS NULL',
      hash,
      claimedAt,
    ),
  ]);
}

/**
 * Marks a held code used. `false` when the hold lapsed and another use took the code, or when the
 * code was replaced or deleted. Running it again after a lost reply gives the same answer.
 */
export async function spendRecoveryCode(
  database: SqlDatabase,
  { hash, claimedAt }: RecoveryClaim,
  now: number,
): Promise<boolean> {
  const [changed] = await runBatch(database, [
    statement(
      database.dialect,
      'UPDATE credentials_recovery_codes SET used_at = ? WHERE code_hash = ? AND claimed_at = ?',
      now,
      hash,
      claimedAt,
    ),
  ]);
  return changed?.changedRows === 1;
}
