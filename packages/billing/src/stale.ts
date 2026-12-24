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
 * Puts an account that failed behind the others. A record that cannot be read is left as it is,
 * and only its key moves.
 */
async function moveToBack(context: BillingContext, accountId: string, visited: string) {
  const { now, store } = context;
  const { keys, storage, write } = store;
  const account = keys.account(accountId);
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const bytes = await storage.get(account);
    const record = bytes === null ? undefined : parseAccount(bytes);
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
    if (await write([{ key: account, expectedValue: bytes }], operations)) return;
  }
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
  const { keys, storage, write } = store;
  const notYetTried = { lt: keys.attemptsBefore(now()) };

  const found = await Array.fromAsync(storage.scan(keys.attempts, { ...notYetTried, limit }));
  const tried = new Set<string>();
  let refreshed = 0;
  let failed = 0;

  /**
   * Removes a key that does not answer to its account's record, and says whether the account is one
   * to refresh.
   */
  async function sweep(key: string, time: number, accountId: string): Promise<boolean> {
    const bytes = await storage.get(keys.account(accountId));
    // An unreadable record fails in `refresh`, which says so.
    const record = bytes === null ? undefined : parseAccount(bytes);
    if (bytes !== null && record === undefined) return true;
    const known = record !== undefined && record.customers.length > 0;
    if (known && record.attemptedAt === time) return true;
    await write(
      [{ key: keys.account(accountId), expectedValue: bytes }],
      [{ type: 'delete', key }],
    );
    return known;
  }

  for (const [key] of found) {
    const { time, accountId } = keys.readAttempt(key);
    if (accountId === null) {
      await storage.delete(key);
      continue;
    }
    try {
      if (!(await sweep(key, time, accountId)) || tried.has(accountId)) continue;
      tried.add(accountId);
      await refresh(accountId);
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
      await moveToBack(context, accountId, key).catch(() => {});
    }
  }

  const remaining = await Array.fromAsync(
    storage.scan(keys.attempts, { ...notYetTried, limit: 1 }),
  );
  return { refreshed, failed, more: remaining.length > 0 };
}
