/**
 * Closing an account, which stops everything it pays for and cannot be undone. The mark is saved
 * first, so that whatever stops partway is finished by closing again, and every other caller
 * reads it before it sells, saves an address or tells the application of a purchase.
 */

import { Stripe } from 'stripe';
import type { BillingContext } from './billing.ts';
import { createSettlement } from './checkout.ts';
import { createCustomers } from './customers.ts';
import { BillingError } from './errors.ts';
import type { Reading } from './facts.ts';
import { assertAccountId } from './records.ts';

const ENDED = ['canceled', 'incomplete_expired'];

/** A subscription's status now, canceling it if it has not ended. */
async function cancel(stripe: Stripe, id: string) {
  try {
    // With no last invoice and no refund of what is left of the period.
    return await stripe.subscriptions.cancel(id, { invoice_now: false, prorate: false });
  } catch (error) {
    // Another caller may have canceled it first, which its own status shows.
    const found = await stripe.subscriptions.retrieve(id);
    if (ENDED.includes(found.status)) return found;
    throw error;
  }
}

/**
 * Cancels every subscription a read of a closed account found running on its customers, whatever
 * its metadata says, and notes it in the read. One Stripe refuses to cancel does not stop the
 * others, and its failure is thrown once all have been tried.
 */
export async function cancelSubscriptions(stripe: Stripe, reading: Reading): Promise<void> {
  const failures: unknown[] = [];
  for (const held of reading.held) {
    if (ENDED.includes(held.status)) continue;
    try {
      const { status, ended_at: endedAt } = await cancel(stripe, held.id);
      const index = reading.subscriptions.findIndex(({ id }) => id === held.id);
      if (index === -1) continue;
      reading.subscriptions[index] = {
        ...reading.subscriptions[index]!,
        status,
        endedAt: endedAt === null ? null : endedAt * 1000,
        nextAmount: null,
      };
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

export function createClosing(
  context: BillingContext,
  refresh: (accountId: string, onSaved: (reading: Reading) => void) => Promise<unknown>,
) {
  const { now, store } = context;
  const { recover } = createCustomers(context);
  const { settle, expireOpen } = createSettlement(context);

  async function closeAccount(accountId: string): Promise<void> {
    assertAccountId(accountId);
    await store.update(accountId, (record) => {
      const { customerRequest: request, checkout } = record;
      return {
        record: {
          ...record,
          // Where the account was, which nothing sends it back to now.
          ...(checkout ? { checkout: { ...checkout, returnTo: '/' } } : {}),
          closedAt: record.closedAt ?? now(),
          grants: [],
          customerRequest: request === null ? null : { ...request, email: null },
        },
        result: undefined,
      };
    });
    await recover(accountId);
    // No checkout is saved after the mark, so this one is the last.
    const { record } = await store.load(accountId);
    if (record.checkout) await settle(accountId, record.checkout);
    for (const customer of record.customers) {
      if (!customer.deleted) await expireOpen(customer.id, accountId);
    }
    // Reading a closed account cancels what it subscribes to.
    let foreign: readonly string[] = [];
    await refresh(accountId, (reading) => {
      foreign = reading.foreign;
    });
    // Its subscriptions were left alone, since the customer may now be someone else's.
    if (foreign.length > 0) {
      throw new BillingError(
        'foreign-object',
        `The account is closed, but Stripe's ${foreign.join(', ')} does not name it, so nothing ` +
          'that customer subscribes to was canceled. Check it in Stripe.',
        accountId,
      );
    }
  }

  return { closeAccount };
}
