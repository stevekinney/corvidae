/**
 * The hosted consumer's own conversion from a month of its organization's ledger to `UsageRecord`.
 * It imports types only: no server, provider or wire package. It adds nothing up and prices
 * nothing; the ledger states each figure. Everything is made up.
 */
import type { UsageRecord } from '@lostgradient/model-connection-picker/usage';

export type LedgerMonth = {
  readonly inputTokens: string;
  readonly outputTokens: string;
  /** What was charged, one line for each currency. */
  readonly charges: readonly { readonly currency: string; readonly amount: string }[];
  /** What the same calls would have cost at list price. Never a charge. */
  readonly listPrice?: { readonly currency: string; readonly amount: string };
  readonly budget: {
    readonly name: string;
    readonly currency: string;
    readonly spent: string;
    readonly cap: string;
    /** `block` stops a call at the cap; `warn` only reports it. */
    readonly mode: 'block' | 'warn';
  };
  readonly requestLimit?: { readonly used: string; readonly perMinute: string };
  /** Present when some calls have not been billed into the month yet. */
  readonly callsCounted?: string;
};

export function fromLedgerMonth(month: LedgerMonth): UsageRecord {
  const { budget, requestLimit } = month;
  const money = (value: string) =>
    ({ quality: 'measured', value, unit: 'currency', currency: budget.currency }) as const;
  return {
    billing: 'platform',
    ranOn: 'hosted',
    tokens: {
      input: { quality: 'measured', value: month.inputTokens },
      output: { quality: 'measured', value: month.outputTokens },
    },
    charge: {
      kind: 'charged',
      amounts: month.charges.map(({ currency, amount }) => ({
        quality: 'measured',
        value: amount,
        currency,
      })),
    },
    ...(month.listPrice === undefined
      ? {}
      : {
          retailEstimate: [
            {
              quality: 'estimated',
              value: month.listPrice.amount,
              currency: month.listPrice.currency,
            },
          ],
        }),
    budget: [
      {
        id: 'monthly',
        label: budget.name,
        window: 'Calendar month',
        enforcement: budget.mode === 'block' ? 'enforced' : 'observed',
        used: money(budget.spent),
        limit: money(budget.cap),
      },
    ],
    ...(requestLimit === undefined
      ? {}
      : {
          quota: [
            {
              id: 'requests',
              label: 'Requests per minute',
              used: { quality: 'measured', value: requestLimit.used, unit: 'requests' },
              limit: { quality: 'measured', value: requestLimit.perMinute, unit: 'requests' },
            },
          ],
        }),
    ...(month.callsCounted === undefined ? {} : { partial: { covered: month.callsCounted } }),
  };
}
