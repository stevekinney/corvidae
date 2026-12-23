/**
 * The hosted consumer's own conversion from a month of its organization's ledger to `UsageRecord`.
 * It imports types only: no server, provider or wire package. It adds nothing up and prices
 * nothing; the ledger states each figure. Everything is made up.
 */
import type { UsageQuota, UsageRecord } from '@lostgradient/model-connection-picker/usage';

export type LedgerMonth = {
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly totalTokens?: string;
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
  readonly requestLimit?: {
    readonly used: string;
    readonly perMinute: string;
    readonly observedAt: number;
  };
  readonly credits?: { readonly left: string; readonly granted: string };
  /** Present when some calls have not been billed into the month yet. */
  readonly callsCounted?: string;
};

function quotasOf({ requestLimit, credits }: LedgerMonth): UsageQuota[] {
  const reported = (value: string, unit: 'requests' | 'credits') =>
    ({ quality: 'provider-reported', value, unit }) as const;
  return [
    ...(requestLimit === undefined
      ? []
      : [
          {
            label: 'Requests per minute',
            observedAt: requestLimit.observedAt,
            used: reported(requestLimit.used, 'requests'),
            limit: reported(requestLimit.perMinute, 'requests'),
          },
        ]),
    ...(credits === undefined
      ? []
      : [
          {
            label: 'Provider credits',
            remaining: reported(credits.left, 'credits'),
            limit: reported(credits.granted, 'credits'),
          },
        ]),
  ];
}

export function fromLedgerMonth(month: LedgerMonth): UsageRecord {
  const { budget } = month;
  const reported = (value: string) => ({ quality: 'provider-reported', value }) as const;
  const money = (value: string) =>
    ({
      quality: 'provider-reported',
      value,
      unit: 'currency',
      currency: budget.currency,
    }) as const;
  const quotas = quotasOf(month);
  return {
    billing: 'platform',
    runtime: 'hosted',
    tokens: {
      input: reported(month.inputTokens),
      output: reported(month.outputTokens),
      ...(month.totalTokens === undefined ? {} : { total: reported(month.totalTokens) }),
    },
    charge: {
      kind: 'charged',
      amounts: month.charges.map(({ currency, amount }) => ({ ...reported(amount), currency })),
    },
    ...(month.listPrice === undefined
      ? {}
      : {
          modeledRetailValues: [
            {
              quality: 'estimated',
              value: month.listPrice.amount,
              currency: month.listPrice.currency,
            },
          ],
        }),
    budgets: [
      {
        label: budget.name,
        window: 'Calendar month',
        enforcement: budget.mode === 'block' ? 'enforced' : 'observed',
        used: money(budget.spent),
        limit: money(budget.cap),
      },
    ],
    ...(quotas.length === 0 ? {} : { quotas }),
    ...(month.callsCounted === undefined ? {} : { partial: { covered: month.callsCounted } }),
  };
}
