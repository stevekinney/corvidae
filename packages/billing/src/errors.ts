/**
 * The one error billing raises itself. Its message is written here and never copied from Stripe,
 * whose messages can repeat an email address or the ends of a key.
 */

/** What went wrong. */
export type BillingErrorCode =
  | 'invalid-input'
  | 'invalid-record'
  | 'unknown-product'
  | 'foreign-object'
  | 'unknown-status'
  | 'charge-unavailable'
  | 'multiple-subscriptions'
  | 'write-conflict'
  | 'refresh-failed'
  | 'purchase-hook-failed'
  | 'catalog-not-pushed'
  | 'checkout-failed'
  | 'portal-failed'
  | 'stripe-failed'
  | 'account-closed'
  | 'paid-after-closing'
  | 'webhook-misconfigured';

/** An error billing reports to `onError`, rejects with, or both. */
export class BillingError extends Error {
  /** Always `BillingError`. */
  override readonly name = 'BillingError';
  /** What went wrong. */
  readonly code: BillingErrorCode;
  /** The account it went wrong for, when there is one. */
  readonly accountId?: string;

  constructor(code: BillingErrorCode, message: string, accountId?: string) {
    super(message);
    this.code = code;
    if (accountId !== undefined) this.accountId = accountId;
  }
}

/** Tells the application about an error and returns it, so a caller can throw it too. */
export type Report = (code: BillingErrorCode, message: string, accountId?: string) => BillingError;

/** A reporter over the application's `onError`, which can never change what a call does. */
export function reporterFor(onError: ((error: BillingError) => void) | undefined): Report {
  return (code, message, accountId) => {
    const error = new BillingError(code, message, accountId);
    try {
      // An `async` handler is allowed, and its rejection is the application's to see, not ours.
      const returned = onError?.(error) as unknown;
      if (returned instanceof Promise) returned.catch(() => {});
    } catch {
      // A handler that throws changes no result.
    }
    return error;
  };
}
