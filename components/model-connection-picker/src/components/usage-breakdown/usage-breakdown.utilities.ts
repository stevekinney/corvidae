/**
 * Turns a usage record into the lines, rows and bars to draw. No value passes through `Number`:
 * digits are checked as text, compared as `bigint` and formatted from the string, so none is lost.
 * Anything that is not what its type says reads as unknown, and a contradiction reads the safer way.
 */

import type { DescriptionListItem, StatusDotStatus } from '@lostgradient/cinder';

import { instant, plainText, present } from '../../utilities/display-values.ts';
import type {
  UsageAllowance,
  UsageBilling,
  UsageBreakdownCopy,
  UsageBudget,
  UsageQuality,
  UsageQuantity,
  UsageQuota,
  UsageRecord,
  UsageStatus,
} from './usage-breakdown.types.ts';

const locale = 'en-US';

export const defaultUsageBreakdownCopy: UsageBreakdownCopy = {
  tokensHeading: 'Tokens',
  costHeading: 'Cost',
  quotaHeading: 'Provider quota',
  budgetHeading: 'Budget',
  figuresNote: 'Figures are as reported unless marked estimated.',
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
        return 'Unknown';
    }
  },
  reportedLocation: 'Reported location',
  runtimeLabel: (runtime) => {
    switch (runtime) {
      case 'local':
        return 'Local Worker';
      case 'customer-managed':
        return 'Customer-managed Worker';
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
  modeledRetailValue: 'Retail estimate, not a charge',
  coveredByPlan: 'Covered by your plan',
  unpriced: 'Price unknown',
  unknown: 'Unknown',
  estimated: (value) => `${value} (estimated)`,
  quantity: (value, unit, one) => `${value} ${one ? unit.slice(0, -1) : unit}`,
  usedOf: (used, limit) => `${used} of ${limit} used`,
  leftOf: (remaining, limit) => `${remaining} of ${limit} left`,
  shareLeft: (percent) => `${percent} left`,
  used: 'Used',
  remaining: 'Remaining',
  limit: 'Limit',
  window: 'Window',
  observedAt: 'As of',
  resets: 'Resets',
  enforcement: 'Reported enforcement',
  enforcementLabel: (enforcement) => {
    switch (enforcement) {
      case 'enforced':
        return 'Enforced';
      case 'observed':
        return 'Observed only, not enforced';
      default:
        return 'Unknown';
    }
  },
  limitReached: 'Limit reached',
  partialCovers: 'Partial usage. Covers',
  partial: 'Partial usage.',
  partialMissing: 'The rest is missing.',
  corrected: 'Corrected since first reported',
  statusLabel: (status, keptFigures) => {
    switch (status) {
      case 'loading':
        return 'Loading usage';
      case 'delayed':
        return keptFigures
          ? 'Newer usage has not arrived yet. These figures are from earlier.'
          : 'Usage has not arrived yet';
      case 'failed':
        return keptFigures
          ? 'Usage could not be updated. These figures are from earlier.'
          : 'Usage could not be loaded';
      default:
        return 'No usage recorded';
    }
  },
  statusUnknown: 'Usage status unknown',
};

// At most 100 digits on either side of the point. `Intl` writes ∞ past 309 integer digits.
const whole = /^(?:0|[1-9]\d{0,99})$/;
const decimal = /^(?:0|[1-9]\d{0,99})(?:\.\d{1,100})?$/;
const currencyCode = /^[A-Z]{3}$/;

/** Whether `value` is text `Intl` can read exactly: every decimal the grammar above allows is. */
function isNumericText(value: string): value is Intl.StringNumericLiteral {
  return decimal.test(value);
}

function isQuality(value: unknown): value is UsageQuality {
  return value === 'provider-reported' || value === 'estimated';
}

/** The digits of a whole count, or `undefined` when `value` is not one. */
function countDigits(value: unknown): string | undefined {
  const text = typeof value === 'bigint' ? String(value) : value;
  return typeof text === 'string' && whole.test(text) ? text : undefined;
}

function decimalDigits(value: unknown): string | undefined {
  const text = typeof value === 'bigint' ? String(value) : value;
  return typeof text === 'string' && decimal.test(text) ? text : undefined;
}

const fractionLength = (digits: string) => digits.split('.')[1]?.length ?? 0;

/**
 * `digits` in groups, with every stated decimal place and at least `places` of them. `Intl` reads
 * the string itself, so no digit is rounded away.
 */
function grouped(digits: string, options: Intl.NumberFormatOptions = {}, places = 0): string {
  const shown = Math.max(places, fractionLength(digits));
  const formatter = new Intl.NumberFormat(locale, {
    ...options,
    minimumFractionDigits: shown,
    maximumFractionDigits: shown,
  });
  // Every caller has checked the grammar; the guard says so to the compiler.
  return isNumericText(digits) ? formatter.format(digits) : digits;
}

/** An amount in its currency, with at least the currency's usual places. */
function money(value: unknown, currency: unknown): string | undefined {
  const digits = typeof value === 'string' ? decimalDigits(value) : undefined;
  if (digits === undefined || typeof currency !== 'string' || !currencyCode.test(currency)) {
    return undefined;
  }
  const style = { style: 'currency', currency } as const;
  const usual = new Intl.NumberFormat(locale, style).resolvedOptions().minimumFractionDigits ?? 2;
  return grouped(digits, style, usual);
}

type Value = {
  readonly quality?: unknown;
  readonly value?: unknown;
  readonly currency?: unknown;
  readonly unit?: unknown;
};

/** What one drawing is made from, and whether any provider-reported figure was written. */
type Drawing = { readonly copy: UsageBreakdownCopy; readonly timeZone: string; reported: boolean };

/** `text` marked when it is an estimate. */
const marked = (drawing: Drawing, text: string, estimated: boolean) =>
  estimated ? drawing.copy.estimated(text) : text;

/** A value of one of the `qualities`, or the word for unknown. */
function stated(
  drawing: Drawing,
  entry: unknown,
  format: (value: Value) => string | undefined,
  qualities: (quality: unknown) => quality is UsageQuality = isQuality,
): string {
  const value = (entry ?? {}) as Value;
  const quality = value.quality;
  if (!qualities(quality)) return drawing.copy.unknown;
  const text = format(value);
  if (text === undefined) return drawing.copy.unknown;
  if (quality === 'provider-reported') drawing.reported = true;
  return marked(drawing, text, quality === 'estimated');
}

const row = (
  id: string,
  term: string,
  definition: DescriptionListItem['definition'],
): DescriptionListItem => ({ id, term, definition });

/** One quantity of an allowance, read. */
type Read = {
  /** The number alone, when its unit can be left to the limit beside it. */
  readonly amount: string;
  readonly full: string;
  /** The unit, and the currency of money: only equal ones share a bar. */
  readonly unit: string;
  readonly digits: string;
  readonly estimated: boolean;
};

function read(drawing: Drawing, quantity: UsageQuantity | undefined): Read | undefined {
  const entry = (quantity ?? {}) as Value;
  if (!isQuality(entry.quality)) return undefined;
  const { unit, value, currency } = entry;
  const estimated = entry.quality === 'estimated';
  if (unit === 'currency') {
    const text = money(value, currency);
    const digits = decimalDigits(value);
    if (text === undefined || digits === undefined) return undefined;
    if (!estimated) drawing.reported = true;
    return { amount: text, full: text, unit: `currency:${String(currency)}`, digits, estimated };
  }
  if (unit !== 'tokens' && unit !== 'requests' && unit !== 'credits') return undefined;
  const digits = unit === 'credits' ? decimalDigits(value) : countDigits(value);
  if (digits === undefined) return undefined;
  if (!estimated) drawing.reported = true;
  const amount = grouped(digits);
  const full = drawing.copy.quantity(amount, unit, digits === '1');
  return { amount, full, unit, digits, estimated };
}

/** Reads any of `all` as an integer at one scale, so they compare and add exactly. */
function scaleOf(...all: string[]): (digits: string) => bigint {
  const places = Math.max(...all.map(fractionLength));
  return (digits) => BigInt(digits.replace('.', '') + '0'.repeat(places - fractionLength(digits)));
}

const isZero = (digits: string) => scaleOf(digits)(digits) === 0n;

/**
 * `part` of `limit` as a percentage for a bar, rounded down, and never empty when there is
 * something. A limit of zero has nothing to draw.
 */
function filled(part: string, limit: string): number | undefined {
  const scale = scaleOf(part, limit);
  const amount = scale(part);
  const full = scale(limit);
  if (full === 0n) return undefined;
  // An overrun fills the bar; the caption keeps the figures.
  if (amount >= full) return 100;
  if (amount === 0n) return 0;
  return Math.max(0.01, Number((amount * 10_000n) / full) / 100);
}

/** A bar, and the line above it, which is also what the meter says. */
type UsageBar = { readonly percent: number; readonly caption: string };

type Allowance = {
  readonly items: DescriptionListItem[];
  /** Left out when there is nothing to measure against: then the rows stand alone. */
  readonly bar?: UsageBar | undefined;
  /** The words for a reached limit, when it is reached. */
  readonly reached?: string | undefined;
};

const reachedWords = (drawing: Drawing, estimated: boolean) =>
  marked(drawing, drawing.copy.limitReached, estimated);

function shareOf(share: unknown): { percent: string; estimated: boolean } | undefined {
  const entry = (share ?? {}) as { readonly quality?: unknown; readonly percent?: unknown };
  // A share is stated as text. A `bigint` is not one.
  if (!isQuality(entry.quality) || typeof entry.percent !== 'string') return undefined;
  const percent = decimalDigits(entry.percent);
  if (percent === undefined) return undefined;
  const scale = scaleOf(percent, '100');
  return scale(percent) > scale('100')
    ? undefined
    : { percent, estimated: entry.quality === 'estimated' };
}

function sharedAllowance(drawing: Drawing, share: unknown): Allowance {
  const { copy } = drawing;
  const known = shareOf(share);
  const percent = known === undefined ? undefined : filled(known.percent, '100');
  if (known === undefined || percent === undefined) {
    return { items: [row('remaining', copy.remaining, copy.unknown)] };
  }
  if (!known.estimated) drawing.reported = true;
  const caption = copy.shareLeft(marked(drawing, `${grouped(known.percent)}%`, known.estimated));
  return {
    items: [],
    bar: { percent, caption },
    reached: percent === 0 ? reachedWords(drawing, known.estimated) : undefined,
  };
}

/** The amounts of an allowance: what is left over, and a bar no stated figure contradicts. */
function amounts(drawing: Drawing, allowance: UsageAllowance): Allowance {
  // A host that writes `null` for what it leaves out means the same thing.
  if (typeof allowance.remainingShare === 'object' && allowance.remainingShare !== null) {
    return sharedAllowance(drawing, allowance.remainingShare);
  }

  const { copy } = drawing;
  const used = read(drawing, allowance.used);
  const remaining = read(drawing, allowance.remaining);
  const limit = read(drawing, allowance.limit);
  const comparable = (quantity: Read | undefined) =>
    quantity !== undefined && quantity.unit === limit?.unit ? quantity : undefined;
  const spent = comparable(used);
  const left = comparable(remaining);

  // A zero remainder in another unit than the limit's says nothing about this limit.
  const nothingLeft =
    remaining !== undefined &&
    isZero(remaining.digits) &&
    (limit === undefined || left === remaining);
  const unplaced =
    remaining !== undefined &&
    isZero(remaining.digits) &&
    limit !== undefined &&
    left === undefined;
  const someLeft = left !== undefined && !isZero(left.digits);
  let overspent = false;
  let agree = true;
  // The reported figure of a pair that does not add up because the other is an estimate.
  let reportedOne: Read | undefined;
  if (limit !== undefined && spent !== undefined) {
    const scale = scaleOf(spent.digits, limit.digits, left?.digits ?? '0');
    const consumed = scale(spent.digits);
    const cap = scale(limit.digits);
    overspent = consumed >= cap;
    if (left !== undefined) {
      const rest = scale(left.digits);
      // Past the limit with nothing left is an overrun, not a disagreement.
      if (consumed + rest !== cap && !(rest === 0n && overspent)) {
        agree = spent.estimated !== left.estimated;
        if (agree) reportedOne = spent.estimated ? left : spent;
      }
    }
  }

  // What remains decides while some does; otherwise what was used says more.
  const basis = reportedOne ?? (someLeft ? left : (spent ?? left));
  // A bar full of use cannot stand beside a remainder above zero.
  const contradicted = basis === spent && overspent && someLeft;
  const percent =
    agree && !unplaced && !contradicted && basis !== undefined && limit !== undefined
      ? filled(basis.digits, limit.digits)
      : undefined;
  const bar =
    percent === undefined || basis === undefined || limit === undefined
      ? undefined
      : {
          percent,
          caption: (basis === left ? copy.leftOf : copy.usedOf)(
            marked(drawing, basis.amount, basis.estimated),
            marked(drawing, limit.full, limit.estimated),
          ),
        };

  const text = (quantity: Read | undefined) =>
    quantity === undefined ? copy.unknown : marked(drawing, quantity.full, quantity.estimated);
  // The line above a bar already says the figure it draws and the limit.
  const drawn = bar === undefined ? undefined : basis;
  const items: DescriptionListItem[] = [];
  if (allowance.used !== undefined && (drawn === undefined || drawn !== used)) {
    items.push(row('used', copy.used, text(used)));
  }
  if (
    (allowance.remaining !== undefined || allowance.used === undefined) &&
    (drawn === undefined || drawn !== remaining)
  ) {
    items.push(row('remaining', copy.remaining, text(remaining)));
  }
  const consumed = allowance.used !== undefined || allowance.remaining !== undefined;
  if (bar === undefined && (allowance.limit !== undefined || consumed)) {
    items.push(row('limit', copy.limit, text(limit)));
  }

  // Beside a bar, the words say what the bar shows.
  const exhausted =
    bar === undefined || basis === undefined
      ? undefined
      : basis === left
        ? isZero(basis.digits)
        : overspent;
  // A reported use at a reported limit proves it, whatever an estimate adds. Short of the limit,
  // the reported use decides the bar, and nothing is said below.
  const proven = spent?.estimated === false && limit?.estimated === false;
  let reached: string | undefined;
  if (exhausted === false) reached = undefined;
  else if (nothingLeft) reached = reachedWords(drawing, remaining.estimated && !proven);
  else if (overspent && !someLeft) {
    reached = reachedWords(drawing, spent?.estimated === true || limit?.estimated === true);
  }
  return { items, bar, reached };
}

export type UsageLimitEntry = Allowance & {
  /** The host's label, or nothing when it has no words to show. */
  readonly label: string | undefined;
  /** The accessible name of the entry's meter. */
  readonly meterName: string;
  readonly reachedTone: StatusDotStatus;
};

function limitEntry(
  drawing: Drawing,
  limit: UsageQuota | UsageBudget,
  heading: string,
  alwaysSayEnforcement: boolean,
): UsageLimitEntry {
  const { copy, timeZone } = drawing;
  const { items, bar, reached } = amounts(drawing, limit);
  const window = plainText(limit.window);
  if (window !== '') items.push(row('window', copy.window, window));
  const time = (id: string, term: string, value: unknown) => {
    const at = instant(value);
    if (at !== undefined) items.push(row(id, term, { type: 'timestamp', value: at, timeZone }));
  };
  time('observed', copy.observedAt, 'observedAt' in limit ? limit.observedAt : undefined);
  time('resets', copy.resets, limit.resetsAt);
  if (alwaysSayEnforcement || limit.enforcement !== undefined) {
    items.push(
      row('enforcement', copy.enforcement, copy.enforcementLabel(limit.enforcement ?? 'unknown')),
    );
  }
  const name = plainText(limit.label);
  return {
    items,
    bar,
    reached,
    label: name === '' ? undefined : limit.label,
    meterName: [heading, name].filter(Boolean).join(', '),
    reachedTone: limit.enforcement === 'enforced' ? 'danger' : 'warning',
  };
}

function detailItems(usage: UsageRecord, copy: UsageBreakdownCopy): DescriptionListItem[] {
  const model = plainText(usage.model);
  return [
    ...(model === '' ? [] : [row('model', copy.model, model)]),
    row('billing', copy.billingSource, copy.billingLabel(usage.billing)),
    row('location', copy.reportedLocation, copy.runtimeLabel(usage.runtime)),
  ];
}

/** Rows that stand together; a `part` is drawn in under the rows before it. */
type UsageTokenGroup = { readonly part: boolean; readonly items: DescriptionListItem[] };

const tokenOrder = [
  ['input', false, true],
  ['cachedInput', true, false],
  ['output', false, true],
  ['reasoning', true, false],
  ['total', false, false],
] as const;

function tokenGroups(drawing: Drawing, usage: UsageRecord): UsageTokenGroup[] {
  const tokens = usage.tokens;
  if (typeof tokens !== 'object' || tokens === null) return [];
  const count = (entry: unknown) =>
    stated(drawing, entry, ({ value }) => {
      const digits = countDigits(value);
      return digits === undefined ? undefined : grouped(digits);
    });
  return tokenOrder
    .filter(([id, , required]) => required || tokens[id] !== undefined)
    .map(([id, part]) => ({ part, items: [row(id, drawing.copy[id], count(tokens[id]))] }));
}

const isReported = (quality: unknown): quality is UsageQuality => quality === 'provider-reported';

function costItems(drawing: Drawing, usage: UsageRecord): DescriptionListItem[] {
  const { copy } = drawing;
  const amount = ({ value, currency }: Value) => money(value, currency);
  const charges = (): string[] => {
    const charge = usage.charge;
    // Read apart from `charge`, so plain JavaScript’s contradiction can still be seen.
    const billing: UsageBilling = usage.billing;
    if (typeof charge !== 'object' || charge === null) return [];
    // A local model is charged nothing, so a charge beside it is not to be believed or dropped.
    if (billing === 'none') return [copy.unknown];
    if (charge.kind === 'unpriced') return [copy.unpriced];
    if (charge.kind === 'covered-by-plan') {
      return [usage.billing === 'plan' ? copy.coveredByPlan : copy.unknown];
    }
    const listed = charge.kind === 'charged' ? present(charge.amounts) : [];
    if (listed.length === 0) return [copy.unknown];
    return listed.map((entry) => stated(drawing, entry, amount, isReported));
  };
  return [
    ...charges().map((definition, index) => row(`charge-${index}`, copy.charge, definition)),
    // A modeled price is an estimate however the host labels it.
    ...present(usage.modeledRetailValues).map((entry, index) =>
      row(
        `estimate-${index}`,
        copy.modeledRetailValue,
        stated(
          drawing,
          entry.quality === 'unknown' ? entry : { ...entry, quality: 'estimated' },
          amount,
        ),
      ),
    ),
  ];
}

export type UsageView = {
  readonly details: DescriptionListItem[];
  readonly tokens: UsageTokenGroup[];
  readonly cost: DescriptionListItem[];
  readonly quotas: UsageLimitEntry[];
  readonly budgets: UsageLimitEntry[];
  /** Whether any provider-reported figure is on screen. */
  readonly reported: boolean;
};

export function usageView(
  usage: UsageRecord,
  copy: UsageBreakdownCopy,
  timeZone: string,
): UsageView {
  const drawing: Drawing = { copy, timeZone, reported: false };
  const quotas = present(usage.quotas).map((quota) =>
    limitEntry(drawing, quota, copy.quotaHeading, false),
  );
  const budgets = present(usage.budgets).map((budget) =>
    limitEntry(drawing, budget, copy.budgetHeading, true),
  );
  const details = detailItems(usage, copy);
  const tokens = tokenGroups(drawing, usage);
  const cost = costItems(drawing, usage);
  return { details, tokens, cost, quotas, budgets, reported: drawing.reported };
}

/** A host that writes `null` for a record it does not have means it has none. */
const isRecord = (usage: unknown): usage is UsageRecord =>
  typeof usage === 'object' && usage !== null;

/** The figures to draw: none while there are none to have, whatever the host passes. */
export function shownRecord(status: unknown, usage: unknown): UsageRecord | undefined {
  if (status === 'loading' || status === 'empty') return undefined;
  return isRecord(usage) ? usage : undefined;
}

export type UsageStatusLine = {
  readonly kind: UsageStatus | 'unknown';
  readonly label: string;
  /** Left out, the line is plain text. */
  readonly tone?: StatusDotStatus | undefined;
};

export function statusLine(
  status: unknown,
  record: UsageRecord | undefined,
  copy: UsageBreakdownCopy,
): UsageStatusLine | undefined {
  if (status === undefined || status === null) {
    return record === undefined ? { kind: 'empty', label: copy.statusLabel('empty') } : undefined;
  }
  if (status === 'loading' || status === 'empty') {
    return { kind: status, label: copy.statusLabel(status) };
  }
  if (status === 'delayed' || status === 'failed') {
    return {
      kind: status,
      label: copy.statusLabel(status, record !== undefined),
      tone: status === 'failed' ? 'danger' : 'warning',
    };
  }
  return { kind: 'unknown', label: copy.statusUnknown };
}

/** Whether the figures say they were replaced. Only `true` does. */
export const isCorrected = (record: UsageRecord) => record.corrected === true;

/** What part a partial record covers, or nothing when the record is whole. */
export function partialOf(record: UsageRecord): { readonly covered: string } | undefined {
  const partial = record.partial;
  return typeof partial === 'object' && partial !== null
    ? { covered: plainText(partial.covered) }
    : undefined;
}

const sectionTags = { 2: 'h2', 3: 'h3', 4: 'h4', 5: 'h5' } as const;
const entryTags = { 2: 'h3', 3: 'h4', 4: 'h5', 5: 'h6' } as const;

export function headingTags(level: 2 | 3 | 4 | 5) {
  return { section: sectionTags[level], entry: entryTags[level] };
}

function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value === '') return false;
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: value }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

/**
 * The zone times are written in: the one asked for, else the viewer's. Before the page is mounted
 * it is UTC, so server output and the first client render agree.
 */
export function shownTimeZone(requested: unknown, mounted: boolean): string {
  if (isTimeZone(requested)) return requested;
  return mounted ? new Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
}
