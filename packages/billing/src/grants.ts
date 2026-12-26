/**
 * Features given without a purchase. A grant is the application's own, so it needs no Stripe
 * customer, and nothing Stripe says removes it.
 */

import type { BillingContext } from './billing.ts';
import { BillingError } from './errors.ts';
import { assertAccountId, isClosed, type Grant } from './records.ts';
import { grantState, type GrantState } from './summary.ts';

/** What to give an account. */
export interface GrantRequest<Feature extends string = string> {
  /** A feature of the catalog. */
  feature: Feature;
  /** Why it is given, for whoever reads it later. */
  reason: string;
  /**
   * When it stops, as an ISO 8601 date and time with its time zone, such as
   * `2027-02-01T00:00:00Z`. Left out for a grant that does not expire.
   */
  expiresAt?: string;
}

const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** The time a string names, or `undefined` if it does not name a real one. */
function timeOf(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parts = DATE_TIME.exec(value);
  if (parts === null) return undefined;
  const [, year, month, day] = parts.map(Number);
  // `Date.parse` rolls 30 February over into March rather than refusing it.
  const date = new Date(Date.UTC(year!, month! - 1, day));
  if (date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

export function createGrants<Feature extends string>(context: BillingContext<Feature>) {
  const { catalog, now, store } = context;

  async function grant(accountId: string, request: GrantRequest<Feature>): Promise<GrantState> {
    const given = (request ?? {}) as Partial<GrantRequest<Feature>>;
    const { feature, reason, expiresAt } = given;
    assertAccountId(accountId);
    if (feature === undefined || !catalog.features.includes(feature)) {
      throw new BillingError('invalid-input', 'The catalog has no feature of that name.');
    }
    if (typeof reason !== 'string') {
      throw new BillingError('invalid-input', 'A grant says why, as a string.');
    }
    const expires = expiresAt === undefined ? null : timeOf(expiresAt);
    if (expires === undefined || (expires !== null && expires <= now())) {
      throw new BillingError(
        'invalid-input',
        'expiresAt is an ISO 8601 date and time, with its time zone, that has not passed.',
      );
    }
    // Made once, so a write that is tried again adds the same grant.
    const entry: Grant = { id: crypto.randomUUID(), feature, reason, expiresAt: expires };
    await store.update(accountId, (record) => {
      if (isClosed(record)) {
        throw new BillingError('account-closed', 'The account is closed.', accountId);
      }
      return { record: { ...record, grants: [...record.grants, entry] }, result: undefined };
    });
    return grantState(entry);
  }

  async function removeGrant(accountId: string, grantId: string): Promise<boolean> {
    assertAccountId(accountId);
    return store.update(accountId, (record) => {
      const grants = record.grants.filter(({ id }) => id !== grantId);
      if (grants.length === record.grants.length) return { result: false };
      return { record: { ...record, grants }, result: true };
    });
  }

  return { grant, removeGrant };
}
