/**
 * Catching what a webhook never said. Every account with a Stripe customer has one `attempt` key,
 * named for when it was last tried, so the oldest keys are the accounts to read next.
 */

import type { BatchOperation } from '@lostgradient/storage';
import type { BillingContext } from './billing.ts';
import { BillingError } from './errors.ts';
import { encodeRecord, parseAccount, WRITE_ATTEMPTS } from './records.ts';

/** What one call of `refreshStale` did. */
export interface RefreshStaleResult {
  /** Accounts read from Stripe and saved. */
  refreshed: number;
  /** Accounts that could not be, each reported to `onError` and moved to the back. */
  failed: number;
  /** Whether an account that has not been tried since the call began remains. */
  more: boolean;
}

/**
 * Puts an account that failed behind the others, and says whether this call did. A record that
 * cannot be read is left as it is, and only its key moves.
 *
 * Only that move needs the visited key to be there still, because the record cannot say which key
 * is current. A key that is gone was taken by another call, so there is nothing to retry or report.
 * It does not count as moved by this one: that call may have dropped it as spare, and dropping the
 * account's other key here would leave none. A write that saves a record never needs the old key.
 */
async function moveToBack(
  context: BillingContext,
  accountId: string,
  visited: string,
): Promise<boolean> {
  const { now, store } = context;
  const { keys, storage, write } = store;
  const account = keys.account(accountId);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const bytes = await storage.get(account);
    const record = bytes === null ? undefined : parseAccount(bytes);
    // An account with no customer has no place in the queue: the next call removes its key.
    if (bytes === null || record?.customers.length === 0) return false;
    const conditions = [{ key: account, expectedValue: bytes }];
    if (record === undefined) {
      const held = await storage.get(visited);
      if (held === null) return false;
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
    if (await write(conditions, operations)) return true;
    // Lost to the call that took the key: nothing to retry, and nothing to report.
    if (record === undefined && (await storage.get(visited)) === null) return false;
  }
  store.conflict(accountId);
  return false;
}

/**
 * Removes a visited key that does not answer to its account's record, putting the record's own in
 * the same write. Returns the key the account is queued under, or `undefined` if it has no account
 * to refresh.
 */
async function sweep(
  context: BillingContext,
  visited: string,
  time: number,
  accountId: string,
): Promise<string | undefined> {
  const { store } = context;
  const { keys, storage, write } = store;
  const account = keys.account(accountId);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const bytes = await storage.get(account);
    const record = bytes === null ? undefined : parseAccount(bytes);
    // An unreadable record fails in `refresh`, which says so.
    if (bytes !== null && record === undefined) return visited;
    const operations: BatchOperation[] = [{ type: 'delete', key: visited }];
    let queued: string | undefined;
    if (record !== undefined && record.customers.length > 0) {
      const { attemptedAt } = record;
      if (attemptedAt === null || attemptedAt === time) return visited;
      queued = keys.attempt(attemptedAt, accountId);
      operations.push(...store.moveAttempt(accountId, null, attemptedAt));
    }
    if (await write([{ key: account, expectedValue: bytes }], operations)) return queued;
  }
  throw store.conflict(accountId);
}

/** Reads again the accounts whose last attempt is oldest. */
export async function refreshStale(
  context: BillingContext,
  refresh: (accountId: string) => Promise<unknown>,
  options: { limit: number },
): Promise<RefreshStaleResult> {
  const { limit } = (options ?? {}) as Partial<typeof options>;
  if (limit === undefined || !Number.isSafeInteger(limit) || limit < 1) {
    throw new BillingError('invalid-input', 'limit is a whole number of at least 1.');
  }
  const { now, report, store } = context;
  const { keys, storage } = store;
  const notYetTried = { lt: keys.attemptsBefore(now()) };

  const found = await Array.fromAsync(storage.scan(keys.attempts, { ...notYetTried, limit }));
  const tried = new Set<string>();
  /** Accounts this call has given a place further back, so another key of theirs is spare. */
  const moved = new Set<string>();
  let refreshed = 0;
  let failed = 0;

  for (const [key] of found) {
    const { time, accountId } = keys.readAttempt(key);
    if (accountId === null) {
      await storage.delete(key);
      continue;
    }
    let queued = key;
    try {
      const swept = await sweep(context, key, time, accountId);
      if (swept === undefined) continue;
      queued = swept;
      if (tried.has(accountId)) {
        // Only an unreadable record lets a second key through to here.
        if (queued === key && moved.has(accountId)) await storage.delete(key);
        continue;
      }
      tried.add(accountId);
      await refresh(accountId);
      moved.add(accountId);
      refreshed += 1;
    } catch {
      tried.add(accountId);
      failed += 1;
      report(
        'refresh-failed',
        'The account could not be refreshed, so it was moved to the back of the queue.',
        accountId,
      );
      // A store that fails here too leaves the key where it is, for the next call.
      if (await moveToBack(context, accountId, queued).catch(() => false)) moved.add(accountId);
    }
  }

  const remaining = await Array.fromAsync(
    storage.scan(keys.attempts, { ...notYetTried, limit: 1 }),
  );
  return { refreshed, failed, more: remaining.length > 0 };
}
