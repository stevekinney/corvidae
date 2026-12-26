/**
 * What billing keeps in storage: the keys, the records, the parsing of them and the one way they
 * are written. A published application holds these, so their shape is a one-way door.
 *
 * Every key starts with `billing:v1:<application>:<mode>:`. A record is parsed in place, so a
 * field written by a later version of this package is kept when the record is written again.
 */

import type { BatchOperation, Storage } from '@lostgradient/storage';
import { BillingError, type Report } from './errors.ts';

/** How many times a write that lost to another is tried, in all. */
export const WRITE_ATTEMPTS = 5;

/** A Stripe customer made for the account. */
interface CustomerEntry {
  id: string;
  deleted: boolean;
}

/** A customer that is being made, saved before Stripe is asked for it. */
export interface CustomerRequest {
  idempotencyKey: string;
  email: string | null;
  startedAt: number;
}

/** What Stripe last said of one subscription. */
export interface SubscriptionFact {
  id: string;
  customer: string;
  product: string;
  amount: number;
  currency: string;
  interval: 'monthly' | 'yearly';
  status: string;
  createdAt: number;
  periodEndsAt: number;
  endsAt: number | null;
  endedAt: number | null;
  /**
   * The plan's part of the next invoice, less its discounts and before tax, or `null` when it was
   * not asked for or is not known. A read that cannot preview it keeps it while the subscription's
   * product, price and period are unchanged.
   */
  nextAmount?: number | null;
}

/** A dispute on a charge. */
export interface DisputeFact {
  id: string;
  status: string;
}

/** What Stripe last said of the charge that paid, or is paying, a one-time purchase. */
export interface ChargeFact {
  id: string;
  status: string;
  refunded: boolean;
  disputes: DisputeFact[];
}

/** Whether the application has been told of a purchase. */
export type HookState = 'not-due' | 'waiting' | 'done';

/** What Stripe last said of one completed Checkout Session. */
export interface SessionFact {
  id: string;
  customer: string;
  price: string;
  createdAt: number;
  subscription: string | null;
  firstInvoice: { id: string; paid: boolean } | null;
  charge: ChargeFact | null;
  hook: HookState;
  /** Stripe's `amount_total`. A record without it is never taken as free. */
  total?: number | null;
}

/** The account's newest checkout, saved before Stripe is asked for its session. */
export interface CheckoutState {
  /** The price's name in the catalog, such as `pro.monthly`. */
  price: string;
  stripePrice: string;
  customer: string;
  idempotencyKey: string;
  startedAt: number;
  returnTo: string;
  /** `null` until Stripe has made it. */
  session: string | null;
}

/** The last read of Stripe that was saved. */
interface Facts {
  readNumber: number;
  readStartedAt: number;
  subscriptions: SubscriptionFact[];
  sessions: SessionFact[];
}

/** A feature given without a purchase. */
export interface Grant {
  id: string;
  feature: string;
  reason: string;
  expiresAt: number | null;
}

/** Everything billing knows about one account. */
export interface AccountRecord {
  version: 1;
  customers: CustomerEntry[];
  customerRequest: CustomerRequest | null;
  attemptedAt: number | null;
  facts: Facts | null;
  grants: Grant[];
  /** Stays after its session ends, so that the way back can find `returnTo`. */
  checkout?: CheckoutState | null;
  /** When the account was closed, which nothing undoes. */
  closedAt?: number | null;
}

/** A record that points at an account: a `customer:` or an `attempt:` key. */
export interface PointerRecord {
  version: 1;
  account: string;
}

/** @internal The record of an account nothing has been saved for. */
export const emptyRecord = (): AccountRecord => ({
  version: 1,
  customers: [],
  customerRequest: null,
  attemptedAt: null,
  facts: null,
  grants: [],
});

const MAXIMUM_ACCOUNT_BYTES = 256;

/** Whether an account id is one billing accepts: not empty, at most 256 bytes, valid Unicode. */
function isAccountId(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || !value.isWellFormed()) return false;
  return new TextEncoder().encode(value).byteLength <= MAXIMUM_ACCOUNT_BYTES;
}

/** Refuses an account id before anything is read or written for it. */
export function assertAccountId(accountId: unknown): asserts accountId is string {
  if (!isAccountId(accountId)) {
    throw new BillingError(
      'invalid-input',
      'An account id is valid Unicode of 1 to 256 bytes in UTF-8.',
    );
  }
}

const TIME_DIGITS = 15;

/** The keys of one application, in test or live mode. */
export function recordKeys(application: string, mode: 'test' | 'live') {
  const prefix = `billing:v1:${application}:${mode}:`;
  const attempts = `${prefix}attempt:`;
  const at = (time: number) => `${attempts}${String(time).padStart(TIME_DIGITS, '0')}`;
  return {
    account: (accountId: string) => `${prefix}account:${encodeURIComponent(accountId)}`,
    customer: (customerId: string) => `${prefix}customer:${customerId}`,
    attempts,
    /** Every attempt key before this one was last tried before `time`. */
    attemptsBefore: at,
    attempt: (time: number, accountId: string) => `${at(time)}:${encodeURIComponent(accountId)}`,
    /** The time and account an attempt key names. */
    readAttempt(key: string): { time: number; accountId: string | null } {
      const rest = key.slice(attempts.length);
      const time = Number(rest.slice(0, TIME_DIGITS));
      try {
        const accountId = decodeURIComponent(rest.slice(TIME_DIGITS + 1));
        return { time, accountId: isAccountId(accountId) ? accountId : null };
      } catch {
        return { time, accountId: null };
      }
    },
  };
}

export type RecordKeys = ReturnType<typeof recordKeys>;

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const string: Check = (value) => typeof value === 'string';
const boolean: Check = (value) => typeof value === 'boolean';
const number: Check = (value) => Number.isFinite(value);
/** Milliseconds a `Date` can hold. */
export const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Math.abs(value) <= 8.64e15;
const time: Check = isTime;
const nullable =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const oneOf =
  (...values: unknown[]): Check =>
  (value) =>
    values.includes(value);
const listOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);
/**
 * An object with at least these fields, and any of `added` that it has passing theirs: a field
 * added since the first records is missing from them. It may have others.
 */
const shape = (fields: Record<string, Check>, added: Record<string, Check> = {}): Check => {
  const entries = Object.entries(fields);
  const later = Object.entries(added);
  return (value) =>
    isObject(value) &&
    entries.every(([name, check]) => Object.hasOwn(value, name) && check(value[name])) &&
    later.every(([name, check]) => !Object.hasOwn(value, name) || check(value[name]));
};

const CHARGE = shape({
  id: string,
  status: string,
  refunded: boolean,
  disputes: listOf(shape({ id: string, status: string })),
});

const SESSION = shape(
  {
    id: string,
    customer: string,
    price: string,
    createdAt: time,
    subscription: nullable(string),
    firstInvoice: nullable(shape({ id: string, paid: boolean })),
    charge: nullable(CHARGE),
    hook: oneOf('not-due', 'waiting', 'done'),
  },
  { total: nullable(number) },
);

const SUBSCRIPTION = shape(
  {
    id: string,
    customer: string,
    product: string,
    amount: number,
    currency: string,
    interval: oneOf('monthly', 'yearly'),
    status: string,
    createdAt: time,
    periodEndsAt: time,
    endsAt: nullable(time),
    endedAt: nullable(time),
  },
  { nextAmount: nullable(number) },
);

const CHECKOUT = shape({
  price: string,
  stripePrice: string,
  customer: string,
  idempotencyKey: string,
  startedAt: time,
  returnTo: string,
  session: nullable(string),
});

const ACCOUNT = shape(
  {
    version: oneOf(1),
    customers: listOf(shape({ id: string, deleted: boolean })),
    customerRequest: nullable(
      shape({ idempotencyKey: string, email: nullable(string), startedAt: time }),
    ),
    attemptedAt: nullable(time),
    facts: nullable(
      shape({
        readNumber: number,
        readStartedAt: time,
        subscriptions: listOf(SUBSCRIPTION),
        sessions: listOf(SESSION),
      }),
    ),
    grants: listOf(
      shape({ id: string, feature: string, reason: string, expiresAt: nullable(time) }),
    ),
  },
  { checkout: nullable(CHECKOUT), closedAt: nullable(time) },
);

/** Whether the account was closed. */
export const isClosed = (record: { closedAt?: number | null }): boolean =>
  typeof record.closedAt === 'number';

const POINTER = shape({ version: oneOf(1), account: isAccountId });

/** The UTF-8 JSON of a record. */
export const encodeRecord = (record: AccountRecord | PointerRecord): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(record));

/** The value of a stored key, or `undefined` if it is not the record it should be. */
function parse(bytes: Uint8Array, check: Check): unknown {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return check(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export const parseAccount = (bytes: Uint8Array): AccountRecord | undefined =>
  parse(bytes, ACCOUNT) as AccountRecord | undefined;

export const parsePointer = (bytes: Uint8Array): PointerRecord | undefined =>
  parse(bytes, POINTER) as PointerRecord | undefined;

/** An account record and the bytes it was read from, which a write is conditional on. */
export interface Loaded {
  bytes: Uint8Array | null;
  record: AccountRecord;
}

/** What a change to an account record wants written. */
export interface Change<Result> {
  /** The new record. Left out when there is nothing to write. */
  record?: AccountRecord;
  /** Other keys to write in the same batch. */
  operations?: BatchOperation[];
  result: Result;
}

export function createStore(storage: Storage, keys: RecordKeys, report: Report) {
  const write = storage.conditionalBatch!.bind(storage);

  const invalid = (accountId?: string) =>
    report('invalid-record', 'A stored billing record cannot be read.', accountId);

  async function load(accountId: string): Promise<Loaded> {
    const bytes = await storage.get(keys.account(accountId));
    if (bytes === null) return { bytes: null, record: emptyRecord() };
    const record = parseAccount(bytes);
    if (record === undefined) throw invalid(accountId);
    return { bytes, record };
  }

  /** Writes only if the account record is still what was loaded. */
  function save(
    accountId: string,
    loaded: Loaded,
    record: AccountRecord,
    operations: BatchOperation[] = [],
  ): Promise<boolean> {
    const key = keys.account(accountId);
    return write(
      [{ key, expectedValue: loaded.bytes }],
      [{ type: 'put', key, value: encodeRecord(record) }, ...operations],
    );
  }

  /**
   * The writes that move an account's one attempt key to `to`. No write requires the old key to
   * be there.
   */
  function moveAttempt(accountId: string, from: number | null, to: number): BatchOperation[] {
    const value = encodeRecord({ version: 1, account: accountId });
    const put: BatchOperation = { type: 'put', key: keys.attempt(to, accountId), value };
    if (from === null || from === to) return [put];
    return [{ type: 'delete', key: keys.attempt(from, accountId) }, put];
  }

  const conflict = (accountId: string) =>
    report(
      'write-conflict',
      'The billing record kept changing, so nothing was written.',
      accountId,
    );

  /** Applies `change` to the latest record, reading again after a write that loses. */
  async function update<Result>(
    accountId: string,
    change: (record: AccountRecord) => Change<Result>,
  ): Promise<Result> {
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
      const loaded = await load(accountId);
      const { record, operations, result } = change(loaded.record);
      if (record === undefined || (await save(accountId, loaded, record, operations))) {
        return result;
      }
    }
    throw conflict(accountId);
  }

  return { storage, keys, load, save, update, moveAttempt, conflict, invalid, write };
}
