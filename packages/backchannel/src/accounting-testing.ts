/**
 * @lostgradient/backchannel/accounting-testing
 *
 * The public conformance vectors of `@lostgradient/backchannel/accounting` and a helper that
 * replays one through the function with an in-memory ledger. It imports no test runner: compare
 * the replay with `expectedAccountingSteps` using whatever runner you have.
 *
 * Every amount is synthetic. The vectors that need a fact only a host holds take it from the step:
 * the receipt a step offers and the override's actor become the caller's evidence verdict, the
 * reservation found by identifier stands for the host's uniqueness index, and a canceled repeat
 * is a plain repeat.
 *
 * @module accounting-testing
 */
import { z } from 'zod';

import extensionVectors from './__fixtures__/accounting-extension-vectors-v1.json' with { type: 'json' };
import budgetVectors from './__fixtures__/budget-transition-vectors-v1.json' with { type: 'json' };
import { unitSchema } from './accounting-schemas.ts';
import {
  applyReservationTransition,
  type AccountingBalance,
  type AccountingEvidence,
  type AccountingInput,
  type AccountingPolicy,
  type AccountingReceipt,
  type AccountingReservation,
  type AccountingResult,
  type AccountingUnit,
} from './accounting.ts';

const stepSchema = z.strictObject({
  do: z.strictObject({
    action: z.string(),
    call: z.string(),
    // Left unchecked so a vector can state a malformed amount.
    amount: z.unknown().optional(),
    debit: z.unknown().optional(),
    transition: z.string().optional(),
    expectedRevision: z.int().optional(),
    evidence: z.string().optional(),
    override: z.string().optional(),
    reservation: z.string().optional(),
    run: z.string().optional(),
    canceled: z.boolean().optional(),
    unit: unitSchema.optional(),
  }),
  expect: z.record(z.string(), z.unknown()),
});

const vectorSchema = z.object({
  id: z.string(),
  policy: z.enum(['terminal-release', 'late-settlement']),
  unit: unitSchema,
  limit: z.string(),
  steps: z.array(stepSchema).min(1),
});

/** One conformance vector: a budget and the steps applied to it in order. */
export type AccountingVector = Readonly<{
  /** Stable name. */
  id: string;
  /** Which file states it, and so which words its expectations use. */
  source: 'budget-transition-vectors-v1' | 'accounting-extension-vectors-v1';
  /** The policy to apply it under. */
  policy: AccountingPolicy;
  /** The budget's unit. */
  unit: AccountingUnit;
  /** The budget's limit. */
  limit: string;
  /** Each command and what it must produce. */
  steps: readonly z.infer<typeof stepSchema>[];
}>;

/** What one step produced, in the words of the vector's source file. */
export type AccountingStepResult = Readonly<Record<string, unknown>>;

function load(
  source: AccountingVector['source'],
  document: { version: number; vectors: readonly object[] },
): AccountingVector[] {
  z.literal(1).parse(document.version);
  return document.vectors.map((entry) => ({
    ...vectorSchema.parse({ policy: 'terminal-release', ...entry }),
    source,
  }));
}

/** Every public vector. The budget vectors run under `terminal-release`. */
export const accountingVectors: readonly AccountingVector[] = [
  ...load('budget-transition-vectors-v1', budgetVectors),
  ...load('accounting-extension-vectors-v1', extensionVectors),
];

type Step = AccountingVector['steps'][number]['do'];
type Ledger = {
  balance: AccountingBalance;
  reservations: Map<string, AccountingReservation>;
  owners: Map<string, string>;
  receipts: Map<string, AccountingReceipt>;
};

/** The fields a command takes from a step, beside its identity. */
function commandFields(vector: AccountingVector, step: Step): Record<string, unknown> {
  const unit = step.unit ?? vector.unit;
  if (step.action === 'reserve') {
    const override =
      step.override === undefined
        ? {}
        : { override: { actor: step.override, reason: 'launch', evidenceRef: 'approval' } };
    return { amount: step.amount, unit, binding: { run: step.run ?? 'run-a' }, ...override };
  }
  const fields: Record<string, unknown> = { expectedRevision: step.expectedRevision };
  if (step.action === 'mark-uncertain') fields['reconciliationRef'] = 'pending';
  if (step.action === 'release') fields['noChargeReceiptRef'] = step.evidence;
  if (step.action === 'settle') {
    Object.assign(fields, { unit, authorityReceiptRef: step.evidence });
    if (step.debit !== undefined) fields['debit'] = step.debit;
  }
  return fields;
}

/** The host's trust decision: only its own receipt, or its approver's override, is verified. */
function verdict(step: Step): AccountingEvidence {
  const verified = step.evidence === 'receipt' || step.override === 'approver';
  return verified ? 'verified-by-authority' : 'claimed-by-request';
}

/** The input of one step. The evidence verdict travels beside it. */
function inputFor(vector: AccountingVector, ledger: Ledger, step: Step): AccountingInput {
  const reservationId = step.reservation ?? step.call;
  const transitionId = step.transition ?? 'reserve';
  const owner = ledger.owners.get(reservationId) ?? step.call;
  // A vector may state a malformed command; refusing it is the function's job.
  const command = {
    action: step.action,
    reservationId,
    requestId: step.call,
    transitionId,
    ...commandFields(vector, step),
  } as AccountingInput['command'];
  return {
    policy: vector.policy,
    limit: vector.limit,
    unit: vector.unit,
    balance: ledger.balance,
    reservation: ledger.reservations.get(step.call) ?? ledger.reservations.get(owner) ?? null,
    priorReceipt: ledger.receipts.get(JSON.stringify([step.call, transitionId])) ?? null,
    command,
  };
}

function commit(ledger: Ledger, result: AccountingResult): void {
  if (result.outcome !== 'applied') return;
  const { reservation, receipt } = result;
  ledger.balance = result.balance;
  ledger.reservations.set(reservation.requestId, reservation);
  ledger.owners.set(reservation.reservationId, reservation.requestId);
  ledger.receipts.set(
    JSON.stringify([reservation.requestId, receipt.command.transitionId]),
    receipt,
  );
}

/** The budget vectors group some refusals that this entry keeps apart. */
const BUDGET_VECTOR_REASONS = new Map([
  ['capacity', 'capacity'],
  ['override-not-authorized', 'override'],
  ['identity-conflict', 'identity'],
  ['stale-revision', 'revision-or-state'],
  ['invalid-state', 'revision-or-state'],
  ['unverified-evidence', 'receipt'],
  ['invalid-input', 'input'],
  ['unit-mismatch', 'budget'],
]);

/** A result in the words of the budget vectors: those of the ledger they were written from. */
function budgetVectorResult(step: Step, result: AccountingResult) {
  if (result.outcome === 'refused') {
    const admission = result.reason === 'capacity' || result.reason === 'override-not-authorized';
    return {
      outcome: admission ? 'refused' : 'rejected',
      // A reason the budget vectors have no word for keeps its own, so it cannot match by accident.
      reason: BUDGET_VECTOR_REASONS.get(result.reason) ?? result.reason,
    };
  }
  const { state, revision, debit, released } = result.decision;
  const reserving = step.action === 'reserve';
  const committed = result.outcome === 'applied' ? 'committed' : 'replayed';
  const amounts = state === 'settled' || state === 'released' ? { debit, released } : {};
  return {
    outcome: reserving ? committed : 'accepted',
    state,
    revision,
    ...(reserving ? {} : amounts),
  };
}

function extensionVectorResult(result: AccountingResult) {
  const { outcome, change } = result;
  if (result.outcome === 'refused') return { outcome, reason: result.reason, change };
  return { outcome, ...result.decision, change };
}

/** Applies a vector's steps in order to an empty in-memory budget and returns what each did. */
export function replayAccountingVector(vector: AccountingVector): AccountingStepResult[] {
  const ledger: Ledger = {
    balance: { held: '0', debited: '0' },
    reservations: new Map(),
    owners: new Map(),
    receipts: new Map(),
  };
  return vector.steps.map(({ do: step }) => {
    const result = applyReservationTransition(inputFor(vector, ledger, step), verdict(step));
    commit(ledger, result);
    const observed =
      vector.source === 'budget-transition-vectors-v1'
        ? { ...budgetVectorResult(step, result), changed: result.outcome === 'applied' }
        : extensionVectorResult(result);
    return { ...observed, balance: { ...ledger.balance } };
  });
}

/** What a conforming replay of the vector returns. */
export function expectedAccountingSteps(vector: AccountingVector): AccountingStepResult[] {
  return vector.steps.map((step) => structuredClone(step.expect));
}
