/**
 * Catching what a webhook never said. Every account with a Stripe customer has one `attempt` key,
 * named for when it was last tried, so the oldest keys are the accounts to read next.
 */

import type { BatchOperation } from '@lostgradient/storage';
import type { BillingContext } from './billing.ts';
import { BillingError } from './errors.ts';
import { encodeRecord, isTime, parseAccount, WRITE_ATTEMPTS } from './records.ts';

/** What one call of `refreshStale` did. */
export interface RefreshStaleResult {
  /** Accounts read from Stripe and saved. */
  refreshed: number;
  /** Accounts that could not be, each reported to `onError` and moved to the back. */
  failed: number;
  /** Whether an account last tried before `before` remains. */
  more: boolean;
}

/**
 * Puts an account that failed behind the others. A record that cannot be read is left as it is,
 * and only its key moves.
 *
 * Only that move needs the visited key to be there still, because the record cannot say which key
 * is current. A key that is gone was taken by another call, so there is nothing to retry or report.
 * A write that saves a record never needs the old key.
 */
async function moveToBack(
  context: BillingContext,
  accountId: string,
  visited: string,
): Promise<void> {
  const { now, store } = context;
  const { keys, storage, write } = store;
  const account = keys.account(accountId);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const bytes = await storage.get(account);
    const record = bytes === null ? undefined : parseAccount(bytes);
    // An account with no customer has no place in the queue: the next call removes its key.
    if (bytes === null || record?.customers.length === 0) return;
    const conditions = [{ key: account, expectedValue: bytes }];
    if (record === undefined) {
      const held = await storage.get(visited);
      if (held === null) return;
      conditions.push({ key: visited, expectedValue: held });
    }
    const at = now();
    const next = keys.attempt(at, accountId);
    const old = new Set([visited]);
    if (record !== undefined && record.attemptedAt !== null) {
      old.add(keys.attempt(record.attemptedAt, accountId));
    }
    old.delete(next);
    const operations: BatchOperation[] = [...old].map((key) => ({ type: 'delete', key }));
    operations.push({
      type: 'put',
      key: next,
      value: encodeRecord({ version: 1, account: accountId }),
    });
    if (record !== undefined) {
      const value = encodeRecord({ ...record, attemptedAt: at });
      operations.push({ type: 'put', key: account, value });
    }
    if (await write(conditions, operations)) return;
    // Lost to the call that took the key: nothing to retry, and nothing to report.
    if (record === undefined && (await storage.get(visited)) === null) return;
  }
  store.conflict(accountId);
}

/** Whether an account has an attempt key at or after a time. */
async function hasKeySince(
  context: BillingContext,
  accountId: string,
  since: number,
): Promise<boolean> {
  const { keys, storage } = context.store;
  const later = storage.scan(keys.attempts, { gte: keys.attemptsBefore(since) });
  for await (const [key] of later) {
    if (keys.readAttempt(key).accountId === accountId) return true;
  }
  return false;
}

/**
 * Removes a visited key that does not answer to its account's record, putting the record's own in
 * the same write. Returns the key the account is queued under, or `undefined` if it has no account
 * due, which is one last tried before `before`.
 */
async function sweep(
  context: BillingContext,
  visited: string,
  accountId: string,
  before: number,
): Promise<string | undefined> {
  const { store } = context;
  const { keys, storage, write } = store;
  const { time } = keys.readAttempt(visited);
  const account = keys.account(accountId);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const bytes = await storage.get(account);
    const record = bytes === null ? undefined : parseAccount(bytes);
    // Keys alone say when an unreadable account was tried. A due one fails in `refresh`.
    const unreadable = bytes !== null && record === undefined;
    if (unreadable && !(await hasKeySince(context, accountId, before))) return visited;
    const operations: BatchOperation[] = [{ type: 'delete', key: visited }];
    let queued: string | undefined;
    if (record !== undefined && record.customers.length > 0) {
      const { attemptedAt } = record;
      if (attemptedAt === null || attemptedAt === time) return visited;
      if (attemptedAt < before) queued = keys.attempt(attemptedAt, accountId);
      operations.push(...store.moveAttempt(accountId, null, attemptedAt));
    }
    if (await write([{ key: account, expectedValue: bytes }], operations)) return queued;
  }
  throw store.conflict(accountId);
}

/**
 * Reads again the accounts whose last attempt is oldest. When the store fails to move a key, it
 * finishes with the other accounts and then rejects: that key would be found by every later call,
 * and a caller looping on `more` would not end.
 */
export async function refreshStale(
  context: BillingContext,
  refresh: (accountId: string) => Promise<unknown>,
  options: { limit: number; before?: number },
): Promise<RefreshStaleResult> {
  const { limit, before } = (options ?? {}) as Partial<typeof options>;
  if (limit === undefined || !Number.isSafeInteger(limit) || limit < 1) {
    throw new BillingError('invalid-input', 'limit is a whole number of at least 1.');
  }
  const { now, report, store } = context;
  const { keys, storage } = store;
  const began = now();
  // `now` is read in whole milliseconds, so `before` is compared to it in them too.
  if (before !== undefined && (!isTime(before) || Math.floor(before) > began)) {
    throw new BillingError('invalid-input', 'before is a time in milliseconds, no later than now.');
  }
  // Whole and not negative, because keys compare as text. A key this call writes is never due.
  const cutoff = Math.max(0, Math.min(Math.ceil(before ?? began), began));
  const due = { lt: keys.attemptsBefore(cutoff) };

  let unmoved = false;
  const noteUnmoved = () => {
    unmoved = true;
  };
  // A write that lost to another writer answers `false`: only a store that failed throws.
  const write: typeof store.write = async (conditions, operations) => {
    try {
      return await store.write(conditions, operations);
    } catch (error) {
      noteUnmoved();
      throw error;
    }
  };
  /** What moves the keys of the queue, noting a write the store fails. */
  const mover: BillingContext = { ...context, store: { ...store, write } };

  const found = await Array.fromAsync(storage.scan(keys.attempts, { ...due, limit }));
  const tried = new Set<string>();
  let refreshed = 0;
  let failed = 0;

  for (const [key] of found) {
    const { accountId } = keys.readAttempt(key);
    if (accountId === null) {
      await storage.delete(key).catch(noteUnmoved);
      continue;
    }
    // A later key of an account already counted is only swept, and what fails then waits.
    const again = tried.has(accountId);
    let queued = key;
    try {
      const swept = await sweep(mover, key, accountId, cutoff);
      if (swept === undefined || again) continue;
      queued = swept;
      tried.add(accountId);
      await refresh(accountId);
      refreshed += 1;
    } catch {
      if (again) continue;
      tried.add(accountId);
      failed += 1;
      report(
        'refresh-failed',
        'The account could not be refreshed, so it was moved to the back of the queue.',
        accountId,
      );
      await moveToBack(mover, accountId, queued).catch(noteUnmoved);
    }
  }

  // Says nothing of the store's own error, which can hold a key.
  if (unmoved) {
    throw new BillingError(
      'refresh-failed',
      'The store failed to move a key, so a later call would find the same one again.',
    );
  }
  const remaining = await Array.fromAsync(storage.scan(keys.attempts, { ...due, limit: 1 }));
  return { refreshed, failed, more: remaining.length > 0 };
}
