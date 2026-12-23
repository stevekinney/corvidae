/**
 * Turns a usage record into the rows and bars to draw. No value passes through `Number`: digits are
 * checked as text, compared as `bigint` and formatted from the string, so none is lost. Anything
 * that is not what its type says reads as unknown.
 */

import type { DescriptionListItem } from '@lostgradient/cinder';

import { instant, plainText, present } from '../../utilities/display-values.ts';
import type {
  UsageAllowance,
  UsageBreakdownCopy,
  UsageBudget,
  UsageQuality,
  UsageQuantity,
  UsageQuota,
  UsageRecord,
} from './usage-breakdown.types.ts';

const locale = 'en-US';

export const defaultUsageBreakdownCopy: UsageBreakdownCopy = {
  detailsHeading: 'Details',
  tokensHeading: 'Tokens',
  costHeading: 'Cost',
  quotaHeading: 'Provider quota',
  budgetHeading: 'Budget',
  model: 'Model',
  billingSource: 'Billing source',
  billingLabel: (billing) => {
    switch (billing) {
      case 'plan':
        return 'Subscription plan';
      case 'api-key':
        return 'Your API key';
      case 'platform':
        return 'Platform billing';
      case 'none':
        return 'Local model, nothing billed';
      default:
        return 'Billing source unknown';
    }
  },
  reportedLocation: 'Reported location',
  locationLabel: (location) => {
    switch (location) {
      case 'worker':
        return 'Worker';
      case 'hosted':
        return 'Hosted service';
      default:
        return 'Unknown';
    }
  },
  input: 'Input',
  cachedInput: 'Of which cached input',
  output: 'Output',
  reasoning: 'Of which reasoning',
  total: 'Total, as reported',
  charge: 'Charge',
  retailEstimate: 'Retail estimate, not a charge',
  coveredByPlan: 'Covered by your plan',
  unpriced: 'Price unknown',
  unknown: 'Unknown',
  stated: (value, quality) => `${value} (${quality})`,
  quantity: (value, unit, one) => `${value} ${one ? unit.slice(0, -1) : unit}`,
  used: 'Used',
  remaining: 'Remaining',
  limit: 'Limit',
  window: 'Window',
  resets: 'Resets',
  enforcement: 'Enforcement',
  enforcementLabel: (enforcement) => {
    switch (enforcement) {
      case 'enforced':
        return 'Enforced';
      case 'observed':
        return 'Observed only, not enforced';
      default:
        return 'Enforcement unknown';
    }
  },
  standing: 'Status',
  limitReached: 'Limit reached',
  partialCovers: 'Partial usage. Covers',
  partial: 'Partial usage.',
  partialMissing: 'The rest is missing.',
  corrected: 'Corrected since first reported',
  statusLabel: (status) => {
    switch (status) {
      case 'delayed':
        return 'Usage has not arrived yet';
      case 'failed':
        return 'Usage could not be loaded';
      default:
        return 'No usage recorded';
    }
  },
};

const whole = /^(?:0|[1-9]\d*)$/;
const decimal = /^(?:0|[1-9]\d*)(?:\.\d{1,100})?$/;
const currencyCode = /^[A-Z]{3}$/;

/** Whether `value` is text `Intl` can read exactly: every decimal the grammar above allows is. */
function isNumericText(value: string): value is Intl.StringNumericLiteral {
  return decimal.test(value);
}

function isQuality(value: unknown): value is UsageQuality {
  return value === 'measured' || value === 'estimated';
}

/** The digits of a whole count, or `undefined` when `value` is not one. */
function countDigits(value: unknown): string | undefined {
  if (typeof value === 'bigint') return value < 0n ? undefined : String(value);
  return typeof value === 'string' && whole.test(value) ? value : undefined;
}

function decimalDigits(value: unknown): string | undefined {
  if (typeof value === 'bigint') return countDigits(value);
  return typeof value === 'string' && decimal.test(value) ? value : undefined;
}

const fractionLength = (digits: string) => digits.split('.')[1]?.length ?? 0;

/** `digits` in groups. Intl reads the string itself, so no digit is rounded away. */
function grouped(digits: string, options: Intl.NumberFormatOptions = {}): string {
  const formatter = new Intl.NumberFormat(locale, {
    ...options,
    maximumFractionDigits: Math.max(options.maximumFractionDigits ?? 0, fractionLength(digits)),
  });
  // Every caller has checked the grammar; the guard says so to the compiler.
  return isNumericText(digits) ? formatter.format(digits) : digits;
}

/** An amount in its currency, with at least the currency's usual places and every stated one. */
function money(value: unknown, currency: unknown): string | undefined {
  const digits = typeof value === 'string' ? decimalDigits(value) : undefined;
  if (digits === undefined || typeof currency !== 'string' || !currencyCode.test(currency)) {
    return undefined;
  }
  const style = { style: 'currency', currency } as const;
  const usual = new Intl.NumberFormat(locale, style).resolvedOptions().minimumFractionDigits ?? 2;
  return grouped(digits, {
    ...style,
    minimumFractionDigits: usual,
    maximumFractionDigits: usual,
  });
}

type Value = { readonly quality?: unknown; readonly value?: unknown; readonly currency?: unknown };

/** A value with its quality, or the word for unknown. `format` returns nothing for a bad value. */
function stated(
  entry: unknown,
  format: (value: Value) => string | undefined,
  copy: UsageBreakdownCopy,
): string {
  const value = (entry ?? {}) as Value;
  const quality = value.quality;
  if (!isQuality(quality)) return copy.unknown;
  const text = format(value);
  return text === undefined ? copy.unknown : copy.stated(text, quality);
}

const statedCount = (entry: unknown, copy: UsageBreakdownCopy) =>
  stated(
    entry,
    ({ value }) => {
      const digits = countDigits(value);
      return digits === undefined ? undefined : grouped(digits);
    },
    copy,
  );

/** One quantity of an allowance, read: its words, and what a bar needs to compare it. */
type Read = {
  readonly text: string;
  /** The unit, and the currency of money: only equal ones share a bar. */
  readonly unit: string;
  readonly digits: string;
};

function read(quantity: UsageQuantity | undefined, copy: UsageBreakdownCopy): Read | undefined {
  const entry = (quantity ?? {}) as Value & { readonly unit?: unknown };
  if (!isQuality(entry.quality)) return undefined;
  const { unit, value, currency } = entry;
  let text: string | undefined;
  let digits: string | undefined;
  if (unit === 'currency') {
    text = money(value, currency);
    digits = decimalDigits(value);
  } else if (unit === 'tokens' || unit === 'requests' || unit === 'credits') {
    digits = unit === 'credits' ? decimalDigits(value) : countDigits(value);
    if (digits !== undefined) {
      text = copy.quantity(grouped(digits), unit, digits === '1');
    }
  }
  if (text === undefined || digits === undefined) return undefined;
  return {
    text: copy.stated(text, entry.quality),
    unit: unit === 'currency' ? `currency:${String(currency)}` : String(unit),
    digits,
  };
}

/** Two decimals as integers at one scale, so they compare exactly. */
function aligned(first: string, second: string): [bigint, bigint] {
  const places = Math.max(fractionLength(first), fractionLength(second));
  const scaled = (digits: string) =>
    BigInt(digits.replace('.', '') + '0'.repeat(places - fractionLength(digits)));
  return [scaled(first), scaled(second)];
}

/**
 * `part` of `limit` as a percentage for a bar. Only exactly nothing draws empty and only the whole
 * limit or more draws full.
 */
function filled(part: string, limit: string): number | undefined {
  const [amount, full] = aligned(part, limit);
  if (full === 0n) return undefined;
  if (amount >= full) return 100;
  if (amount === 0n) return 0;
  return Math.min(99.99, Math.max(0.01, Number((amount * 10_000n) / full) / 100));
}

export type UsageEntry = {
  readonly items: DescriptionListItem[];
  /** Left out when there is nothing to measure against: then the words stand alone. */
  readonly bar?: { readonly percent: number; readonly text: string } | undefined;
};

const row = (id: string, term: string, definition: string): DescriptionListItem => ({
  id,
  term,
  definition,
});

/** The words of `items`, which is what a bar says of itself. Its rows are all plain text. */
const said = (items: DescriptionListItem[]) =>
  items
    .map(({ term, definition }) => `${term}: ${typeof definition === 'string' ? definition : ''}`)
    .join('. ');

function shareOf(share: unknown): string | undefined {
  const entry = (share ?? {}) as { readonly quality?: unknown; readonly percent?: unknown };
  const digits = decimalDigits(entry.percent);
  if (!isQuality(entry.quality) || typeof entry.percent !== 'string' || digits === undefined) {
    return undefined;
  }
  const [percent, hundred] = aligned(digits, '100');
  return percent > hundred ? undefined : digits;
}

/** The amounts of an allowance in words, and the bar they allow. */
function amounts(allowance: UsageAllowance, copy: UsageBreakdownCopy): UsageEntry {
  // A host that writes `null` for what it leaves out means the same thing.
  if (typeof allowance.remainingShare === 'object' && allowance.remainingShare !== null) {
    const share = allowance.remainingShare;
    const percent = shareOf(share);
    const items = [
      row(
        'remaining',
        copy.remaining,
        percent === undefined || share.quality === 'unknown'
          ? copy.unknown
          : copy.stated(`${grouped(percent)}%`, share.quality),
      ),
    ];
    const bar = percent === undefined ? undefined : filled(percent, '100');
    if (bar === 0) items.push(row('standing', copy.standing, copy.limitReached));
    return { items, bar: bar === undefined ? undefined : { percent: bar, text: said(items) } };
  }

  const used = read(allowance.used, copy);
  const remaining = read(allowance.remaining, copy);
  const limit = read(allowance.limit, copy);
  const items: DescriptionListItem[] = [];
  if (allowance.used !== undefined) {
    items.push(row('used', copy.used, used?.text ?? copy.unknown));
  }
  if (allowance.remaining !== undefined || allowance.used === undefined) {
    items.push(row('remaining', copy.remaining, remaining?.text ?? copy.unknown));
  }
  const consumed = allowance.used !== undefined || allowance.remaining !== undefined;
  if (allowance.limit !== undefined || consumed) {
    items.push(row('limit', copy.limit, limit?.text ?? copy.unknown));
  }

  const none = remaining !== undefined && aligned(remaining.digits, '0')[0] === 0n;
  const comparable = (quantity: Read | undefined) =>
    quantity !== undefined && quantity.unit === limit?.unit ? quantity : undefined;
  // Nothing left outranks what was used, so the bar never disagrees with the words.
  const basis = none ? comparable(remaining) : (comparable(used) ?? comparable(remaining));
  const share = basis && limit ? filled(basis.digits, limit.digits) : undefined;
  const reached = none || (share === 100 && basis === comparable(used));
  if (reached) items.push(row('standing', copy.standing, copy.limitReached));
  return {
    items,
    bar: share === undefined ? undefined : { percent: share, text: said(items) },
  };
}

export type UsageLimitEntry = UsageEntry & { readonly label: string };

function limitEntry(
  limit: UsageQuota | UsageBudget,
  copy: UsageBreakdownCopy,
  alwaysSayEnforcement: boolean,
): UsageLimitEntry {
  const { items, bar } = amounts(limit, copy);
  const window = plainText(limit.window);
  if (window !== '') items.push(row('window', copy.window, window));
  const resetsAt = instant(limit.resetsAt);
  if (resetsAt !== undefined) {
    items.push({
      id: 'resets',
      term: copy.resets,
      definition: { type: 'timestamp', value: resetsAt },
    });
  }
  if (alwaysSayEnforcement || limit.enforcement !== undefined) {
    items.push(
      row('enforcement', copy.enforcement, copy.enforcementLabel(limit.enforcement ?? 'unknown')),
    );
  }
  return { label: typeof limit.label === 'string' ? limit.label : '', items, bar };
}

export function detailItems(usage: UsageRecord, copy: UsageBreakdownCopy): DescriptionListItem[] {
  const model = plainText(usage.model);
  return [
    ...(model === '' ? [] : [row('model', copy.model, model)]),
    row('billing', copy.billingSource, copy.billingLabel(usage.billing)),
    row('location', copy.reportedLocation, copy.locationLabel(usage.ranOn)),
  ];
}

export function tokenItems(usage: UsageRecord, copy: UsageBreakdownCopy): DescriptionListItem[] {
  const tokens = usage.tokens;
  if (typeof tokens !== 'object' || tokens === null) return [];
  const part = (id: keyof typeof tokens, required = false) =>
    required || tokens[id] !== undefined ? [row(id, copy[id], statedCount(tokens[id], copy))] : [];
  return [
    ...part('input', true),
    ...part('cachedInput'),
    ...part('output', true),
    ...part('reasoning'),
    ...part('total'),
  ];
}

export function costItems(usage: UsageRecord, copy: UsageBreakdownCopy): DescriptionListItem[] {
  const amount = (entry: unknown) =>
    stated(entry, ({ value, currency }) => money(value, currency), copy);
  const charges = (): string[] => {
    const charge = usage.charge;
    if (typeof charge !== 'object' || charge === null) return [];
    if (charge.kind === 'covered-by-plan') return [copy.coveredByPlan];
    if (charge.kind === 'unpriced') return [copy.unpriced];
    const listed = charge.kind === 'charged' ? present(charge.amounts) : [];
    return listed.length === 0 ? [copy.unknown] : listed.map(amount);
  };
  return [
    ...charges().map((definition, index) => row(`charge-${index}`, copy.charge, definition)),
    // A modeled price is an estimate however the host labels it.
    ...present(usage.retailEstimate).map((entry, index) =>
      row(
        `estimate-${index}`,
        copy.retailEstimate,
        amount(entry.quality === 'unknown' ? entry : { ...entry, quality: 'estimated' }),
      ),
    ),
  ];
}

export function quotaEntries(usage: UsageRecord, copy: UsageBreakdownCopy): UsageLimitEntry[] {
  return present(usage.quota).map((quota) => limitEntry(quota, copy, false));
}

export function budgetEntries(usage: UsageRecord, copy: UsageBreakdownCopy): UsageLimitEntry[] {
  return present(usage.budget).map((budget) => limitEntry(budget, copy, true));
}
