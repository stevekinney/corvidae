/**
 * The version 1 shapes of the accounting entry and the check of every amount in them.
 *
 * @module accounting-schemas
 */
import { z } from 'zod';

/** The version of the reservation, receipt and result shapes. */
export const ACCOUNTING_VERSION = 1;

/** The largest amount, limit or held-plus-debited total: 38 nines. */
export const MAXIMUM_ACCOUNTING_AMOUNT = '9'.repeat(38);

const MAXIMUM_TEXT = 1024;
const MAXIMUM_BINDINGS = 16;
const CANONICAL_AMOUNT = /^(?:0|[1-9][0-9]*)$/;
const PAST_LIMIT = 'past-limit';

// Counted in UTF-16 code units, where `z.string().max` counts code points.
const fitsText = (value: string): boolean => value.length <= MAXIMUM_TEXT;
const identifier = z.string().min(1).refine(fitsText, { message: PAST_LIMIT });
// An amount is any string here. `amountProblem` judges it, so a bad one has its own reason.
const amount = z.string();
const revision = z
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1);

export const unitSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tokens') }),
  z.strictObject({
    kind: z.literal('currency'),
    code: z.string().regex(/^[A-Z]{3}$/),
    scale: z.int().min(0).max(38),
  }),
]);

const stateSchema = z.enum(['reserved', 'uncertain', 'settled', 'released']);

const identity = { reservationId: identifier, requestId: identifier, transitionId: identifier };

const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...identity,
    action: z.literal('reserve'),
    amount,
    unit: unitSchema,
    binding: z
      // A key's length is judged on the record: a refused key hides its value from the check.
      .record(z.string().min(1), identifier)
      .refine(
        (value) => {
          const keys = Object.keys(value);
          return keys.length <= MAXIMUM_BINDINGS && keys.every(fitsText);
        },
        { message: PAST_LIMIT },
      )
      .optional(),
    override: z
      .strictObject({ actor: identifier, reason: identifier, evidenceRef: identifier })
      .optional(),
  }),
  z.strictObject({
    ...identity,
    action: z.literal('mark-uncertain'),
    expectedRevision: revision,
    reconciliationRef: identifier,
  }),
  z.strictObject({
    ...identity,
    action: z.literal('settle'),
    expectedRevision: revision,
    debit: amount,
    unit: unitSchema,
    authorityReceiptRef: identifier,
  }),
  z.strictObject({
    ...identity,
    action: z.literal('release'),
    expectedRevision: revision,
    noChargeReceiptRef: identifier,
  }),
]);

const reservationSchema = z.strictObject({
  version: z.literal(ACCOUNTING_VERSION),
  reservationId: identifier,
  requestId: identifier,
  unit: unitSchema,
  amount,
  state: stateSchema,
  revision,
  debit: amount,
});

const decisionSchema = z.strictObject({
  state: stateSchema,
  revision: z.int().positive(),
  debit: amount,
  released: amount,
  reservationOverrun: amount.nullable(),
  late: z.boolean(),
});

const receiptSchema = z.strictObject({
  version: z.literal(ACCOUNTING_VERSION),
  command: commandSchema,
  decision: decisionSchema,
});

export const inputSchema = z.strictObject({
  policy: z.enum(['terminal-release', 'late-settlement']),
  limit: amount,
  unit: unitSchema,
  balance: z.strictObject({ held: amount, debited: amount }),
  reservation: reservationSchema.nullable(),
  priorReceipt: receiptSchema.nullable(),
  command: commandSchema,
});

// Not part of the input object, so no spread of a request body can set it.
export const evidenceSchema = z.enum(['verified-by-authority', 'claimed-by-request']);

/** The unit an amount counts. Two units are the same only when every field matches. */
export type AccountingUnit = z.infer<typeof unitSchema>;
/** Where a reservation stands. */
export type AccountingReservationState = z.infer<typeof stateSchema>;
/** What one request asks of one reservation. Its whole content is the transition's identity. */
export type AccountingCommand = z.infer<typeof commandSchema>;
/** One reservation as the host stores it. */
export type AccountingReservation = z.infer<typeof reservationSchema>;
/**
 * What one applied transition decided. `reservationOverrun` is how far the charge passes this
 * reservation's own amount, or `null`. It is not about the budget's limit: a charge can take the
 * totals past the limit with no overrun, so compare the returned balance with the limit.
 */
export type AccountingDecision = z.infer<typeof decisionSchema>;
/** The record the host stores under a transition identity and hands back on a repeat. */
export type AccountingReceipt = z.infer<typeof receiptSchema>;
/** Everything one decision reads. The function reads nothing else. */
export type AccountingInput = z.infer<typeof inputSchema>;
/**
 * The caller's own verdict on the receipt or override a command carries. `verified-by-authority`
 * says the caller checked that the receipt attests this reservation, this unit and this exact
 * amount. It is a separate argument so nothing in a request can claim it.
 */
export type AccountingEvidence = z.infer<typeof evidenceSchema>;

/** Whether every value has its declared type and some are only past a size limit. */
export function isOnlyOversized(error: z.ZodError): boolean {
  return error.issues.every(
    (issue) =>
      issue.code === 'too_big' || (issue.code === 'custom' && issue.message === PAST_LIMIT),
  );
}

function commandAmounts(command: AccountingCommand): string[] {
  if (command.action === 'reserve') return [command.amount];
  return command.action === 'settle' ? [command.debit] : [];
}

/** A stored receipt is echoed to the caller on a repeat, so its amounts are judged too. */
function receiptAmounts(receipt: AccountingReceipt | null): string[] {
  if (receipt === null) return [];
  const { debit, released, reservationOverrun } = receipt.decision;
  const decided = [debit, released, ...(reservationOverrun === null ? [] : [reservationOverrun])];
  return [...decided, ...commandAmounts(receipt.command)];
}

/**
 * Why the amounts the input states cannot be used, judged before any of them reaches `BigInt`. A
 * malformed one is named ahead of an oversized one. The balance's total is judged last.
 */
export function inputAmountProblem(
  input: AccountingInput,
): 'invalid-amount' | 'size-limit-exceeded' | undefined {
  const { balance, reservation } = input;
  const stored = reservation === null ? [] : [reservation.amount, reservation.debit];
  const values = [
    input.limit,
    balance.held,
    balance.debited,
    ...stored,
    ...commandAmounts(input.command),
    ...receiptAmounts(input.priorReceipt),
  ];
  if (!values.every((value) => CANONICAL_AMOUNT.test(value))) return 'invalid-amount';
  if (values.some((value) => value.length > MAXIMUM_ACCOUNTING_AMOUNT.length)) {
    return 'size-limit-exceeded';
  }
  const total = BigInt(balance.held) + BigInt(balance.debited);
  return total > BigInt(MAXIMUM_ACCOUNTING_AMOUNT) ? 'size-limit-exceeded' : undefined;
}
