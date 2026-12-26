/**
 * The Stripe customer of an account. The request that makes one is saved first, so that a caller
 * that stops partway is finished by the next one without making a second customer.
 *
 * The package does not export this: the checkout route calls it.
 */

import { Stripe } from 'stripe';
import type { BillingContext } from './billing.ts';
import { BillingError } from './errors.ts';
import { namesAccount } from './facts.ts';
import {
  assertAccountId,
  encodeRecord,
  isClosed,
  parsePointer,
  type AccountRecord,
  type CustomerRequest,
} from './records.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Stripe can forget an idempotency key after 24 hours, so one is sent again for fewer. */
export const RESEND_FOR = 23 * HOUR;

const liveCustomer = (record: AccountRecord): string | undefined =>
  record.customers.find((customer) => !customer.deleted)?.id;

/** Either the account already has a customer, or this is the request that will make one. */
type Pending = { customer: string } | { request: CustomerRequest };

export function createCustomers(context: BillingContext) {
  const { catalog, now, store, stripe } = context;
  const { application } = catalog;

  /**
   * The saved request, or a new one saved now. A new one also replaces the request with the key
   * `replacing`, which Stripe has no customer for.
   */
  function request(accountId: string, email: string | null, replacing?: string) {
    return store.update<Pending>(accountId, (record) => {
      const customer = liveCustomer(record);
      if (customer !== undefined) return { result: { customer } };
      // Nothing that holds an email address is saved for a closed account.
      if (isClosed(record)) {
        throw new BillingError('account-closed', 'The account is closed.', accountId);
      }
      const saved = record.customerRequest;
      if (saved !== null && saved.idempotencyKey !== replacing) {
        return { result: { request: saved } };
      }
      const made = {
        idempotencyKey: crypto.randomUUID(),
        email: email ?? saved?.email ?? null,
        startedAt: now(),
      };
      return { record: { ...record, customerRequest: made }, result: { request: made } };
    });
  }

  /** Records the customer, unless another caller recorded one first. */
  function keep(accountId: string, customer: string) {
    return store.update<string>(accountId, (record) => {
      const existing = liveCustomer(record);
      if (existing !== undefined) return { result: existing };
      const attemptedAt = record.attemptedAt ?? now();
      return {
        record: {
          ...record,
          customers: [...record.customers, { id: customer, deleted: false }],
          customerRequest: null,
          attemptedAt,
        },
        operations: [
          {
            type: 'put',
            key: store.keys.customer(customer),
            value: encodeRecord({ version: 1, account: accountId }),
          },
          ...store.moveAttempt(accountId, null, attemptedAt),
        ],
        result: customer,
      };
    });
  }

  /** The oldest customer Stripe made for this request, if it made one. */
  async function listed(accountId: string, startedAt: number): Promise<string | undefined> {
    const created = {
      gte: Math.floor((startedAt - 5 * MINUTE) / 1000),
      lte: Math.floor((startedAt + 24 * HOUR) / 1000),
    };
    let oldest: Stripe.Customer | undefined;
    for await (const customer of stripe.customers.list({ created, limit: 100 })) {
      if (!namesAccount(customer.metadata, application, accountId)) continue;
      // Stripe lists the newest first, so of two made in one second the later listed is older.
      if (oldest === undefined || customer.created <= oldest.created) oldest = customer;
    }
    return oldest?.id;
  }

  /**
   * Asks Stripe for the customer a saved request describes. `given` is the address this call
   * came with, for a request that has to replace it.
   */
  async function create(
    accountId: string,
    saved: CustomerRequest,
    given: string | null,
  ): Promise<string> {
    const { email, idempotencyKey, startedAt } = saved;
    try {
      const customer = await stripe.customers.create(
        {
          metadata: { application, account: accountId },
          ...(email === null ? {} : { email }),
        },
        { idempotencyKey },
      );
      return customer.id;
    } catch (error) {
      const status = error instanceof Stripe.errors.StripeError ? error.statusCode : undefined;
      // Refused as written, so it would be refused again: the next call starts over.
      if (status === 400) {
        await store.update(accountId, (record) =>
          record.customerRequest?.idempotencyKey === idempotencyKey
            ? { record: { ...record, customerRequest: null }, result: undefined }
            : { result: undefined },
        );
      }
      // Stripe saves a 500 against its key and sends it again, so the key is spent. It may have
      // made the customer first, so only a list that has none makes way for a new key. Any other
      // server error keeps the request, as a failed network does: the create may still be running.
      if (status === 500) {
        const found = await listed(accountId, startedAt);
        if (found !== undefined) return found;
        await request(accountId, given, idempotencyKey);
      }
      throw error;
    }
  }

  /** Records a customer that a saved request made and no caller lived to record. */
  async function recover(accountId: string): Promise<void> {
    const { record } = await store.load(accountId);
    const { customerRequest: saved } = record;
    if (saved === null || liveCustomer(record) !== undefined) return;
    const found = await listed(accountId, saved.startedAt);
    if (found !== undefined) await keep(accountId, found);
  }

  /** The account's Stripe customer, made if there is none. */
  async function ensureCustomer(input: { id: string; email?: string }): Promise<string> {
    const { id: accountId, email = null } = input;
    assertAccountId(accountId);
    if (email !== null && typeof email !== 'string') {
      throw new BillingError('invalid-input', 'An email address is a string.');
    }
    let pending = await request(accountId, email);
    if ('customer' in pending) return pending.customer;
    const { idempotencyKey, startedAt } = pending.request;
    if (now() - startedAt >= RESEND_FOR) {
      const found = await listed(accountId, startedAt);
      if (found !== undefined) return keep(accountId, found);
      pending = await request(accountId, email, idempotencyKey);
      if ('customer' in pending) return pending.customer;
    }
    return keep(accountId, await create(accountId, pending.request, email));
  }

  /** The account a customer was made for, deleted or not, or `null` for one billing did not make. */
  async function accountForCustomer(customerId: string): Promise<string | null> {
    if (typeof customerId !== 'string' || customerId === '') {
      throw new BillingError('invalid-input', 'A customer id is a string that is not empty.');
    }
    const bytes = await store.storage.get(store.keys.customer(customerId));
    if (bytes === null) return null;
    const pointer = parsePointer(bytes);
    if (pointer === undefined) throw store.invalid();
    return pointer.account;
  }

  return { ensureCustomer, accountForCustomer, recover };
}
