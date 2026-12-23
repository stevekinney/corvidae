/**
 * @lostgradient/backchannel/accounting
 *
 * One pure reservation transition that any ledger can call: it takes the prior state and a command
 * and returns the next state and the signed balance changes, or a refusal. It reads no clock,
 * random source, storage, network, credential or provider, and mutates no argument.
 *
 * The caller keeps every duty that needs one of those: it authenticates the request and its
 * receipts, scopes the reservation to its tenant and budget, serializes or conditionally commits
 * the new state, and stores the returned receipt under the transition identity
 * (`requestId`, `transitionId`) so a repeat can be recognized.
 *
 * @module accounting
 */
import { copyAccountingData } from './accounting-copy.ts';
import {
  ACCOUNTING_VERSION,
  type AccountingCommand,
  type AccountingDecision,
  type AccountingEvidence,
  type AccountingInput,
  type AccountingReceipt,
  type AccountingReservation,
  type AccountingReservationState,
  type AccountingUnit,
  evidenceSchema,
  inputAmountProblem,
  inputSchema,
  isOnlyOversized,
  MAXIMUM_ACCOUNTING_AMOUNT,
} from './accounting-schemas.ts';

export {
  ACCOUNTING_VERSION,
  MAXIMUM_ACCOUNTING_AMOUNT,
  type AccountingCommand,
  type AccountingDecision,
  type AccountingEvidence,
  type AccountingInput,
  type AccountingReceipt,
  type AccountingReservation,
  type AccountingReservationState,
  type AccountingUnit,
};

/** How a released reservation treats measured usage that arrives after it. */
export type AccountingPolicy = AccountingInput['policy'];
/** The evidence a command needs before it can be applied. */
export type AccountingRequiredReceipt =
  'none' | 'override-authorization' | 'authority-receipt' | 'no-charge-receipt';

/** Why a command was refused. A refusal carries no new state, so nothing is to be written. */
export type AccountingRefusalReason =
  | 'invalid-input'
  | 'invalid-amount'
  /** Well formed, but past a size limit of this entry. */
  | 'size-limit-exceeded'
  | 'unit-mismatch'
  | 'capacity'
  | 'override-not-authorized'
  | 'identity-conflict'
  | 'unknown-reservation'
  | 'stale-revision'
  | 'invalid-state'
  | 'unverified-evidence'
  | 'inconsistent-state';

/** Signed decimal changes of a budget's two totals. */
export type AccountingChange = Readonly<{
  /** Change of the amount held by reservations that are reserved or uncertain. */
  held: string;
  /** Change of the amount charged. */
  debited: string;
}>;

/** A budget's two totals. */
export type AccountingBalance = AccountingInput['balance'];

/** The outcome of one call. */
export type AccountingResult =
  | Readonly<{
      /** Shape version. */
      version: typeof ACCOUNTING_VERSION;
      /** The command changes state. Commit `reservation`, `balance` and `receipt` together. */
      outcome: 'applied';
      /** The evidence this command needed. */
      requiredReceipt: AccountingRequiredReceipt;
      /** Signed changes of the budget totals. */
      change: AccountingChange;
      /** What was decided. */
      decision: AccountingDecision;
      /** The budget totals after the change. */
      balance: AccountingBalance;
      /** The reservation after the change. */
      reservation: AccountingReservation;
      /** The record to store under the transition identity. */
      receipt: AccountingReceipt;
    }>
  | Readonly<{
      /** Shape version. */
      version: typeof ACCOUNTING_VERSION;
      /** The transition was applied before. Write nothing. */
      outcome: 'replayed';
      /** The evidence the original command needed. */
      requiredReceipt: AccountingRequiredReceipt;
      /** Always zero. */
      change: AccountingChange;
      /** The original decision. */
      decision: AccountingDecision;
      /** The budget totals as supplied. */
      balance: AccountingBalance;
    }>
  | Readonly<{
      /** Shape version. */
      version: typeof ACCOUNTING_VERSION;
      /** Nothing may change. */
      outcome: 'refused';
      /** The evidence the command needed, or `none` when it could not be read. */
      requiredReceipt: AccountingRequiredReceipt;
      /** Always zero. */
      change: AccountingChange;
      /** Why. */
      reason: AccountingRefusalReason;
    }>;

type Commit = Readonly<{
  held: bigint;
  debited: bigint;
  reservation: AccountingReservation;
  decision: AccountingDecision;
}>;
type Verdict = Commit | AccountingRefusalReason;
type Judged = AccountingInput & Readonly<{ evidence: AccountingEvidence }>;
type Transition = Exclude<AccountingCommand, { action: 'reserve' }>;
type Reserve = Extract<AccountingCommand, { action: 'reserve' }>;

const REQUIRED_RECEIPTS = {
  'mark-uncertain': 'none',
  settle: 'authority-receipt',
  release: 'no-charge-receipt',
} as const satisfies Record<Transition['action'], AccountingRequiredReceipt>;

/** The states each action applies to under each policy. */
const APPLIES_TO: Record<
  AccountingPolicy,
  Record<Transition['action'], readonly AccountingReservationState[]>
> = {
  'terminal-release': {
    'mark-uncertain': ['reserved'],
    settle: ['reserved', 'uncertain'],
    release: ['reserved', 'uncertain'],
  },
  'late-settlement': {
    'mark-uncertain': ['reserved'],
    settle: ['reserved', 'uncertain', 'released'],
    release: ['reserved', 'uncertain'],
  },
};

const unchanged = (): AccountingChange => ({ held: '0', debited: '0' });

function requiredReceipt(command: AccountingCommand): AccountingRequiredReceipt {
  if (command.action !== 'reserve') return REQUIRED_RECEIPTS[command.action];
  return command.override === undefined ? 'none' : 'override-authorization';
}

function refused(
  reason: AccountingRefusalReason,
  required: AccountingRequiredReceipt,
): AccountingResult {
  return {
    version: ACCOUNTING_VERSION,
    outcome: 'refused',
    requiredReceipt: required,
    change: unchanged(),
    reason,
  };
}

/** Compares two parsed values field by field, whatever order their keys arrived in. */
function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  const other = new Map(Object.entries(right));
  return Object.entries(left).every(([key, value]) => sameContent(value, other.get(key)));
}

/** Settles a repeat of a transition identity before the revision or state is judged. */
function replay(input: AccountingInput, prior: AccountingReceipt): AccountingResult {
  const { command } = input;
  const required = requiredReceipt(command);
  if (
    prior.command.requestId !== command.requestId ||
    prior.command.transitionId !== command.transitionId
  ) {
    return refused('invalid-input', required);
  }
  if (!sameContent(prior.command, command)) return refused('identity-conflict', required);
  return {
    version: ACCOUNTING_VERSION,
    outcome: 'replayed',
    requiredReceipt: required,
    change: unchanged(),
    decision: prior.decision,
    balance: input.balance,
  };
}

/** Why a new reservation may not be made, apart from the limit. */
function reserveRefusal(input: Judged, command: Reserve): AccountingRefusalReason | undefined {
  if (input.reservation !== null) return 'identity-conflict';
  if (!sameContent(command.unit, input.unit)) return 'unit-mismatch';
  const unauthorized = command.override !== undefined && input.evidence !== 'verified-by-authority';
  return unauthorized ? 'override-not-authorized' : undefined;
}

function reserve(input: Judged, command: Reserve): Verdict {
  const reason = reserveRefusal(input, command);
  if (reason !== undefined) return reason;
  const hold = BigInt(command.amount);
  const after = BigInt(input.balance.held) + BigInt(input.balance.debited) + hold;
  if (after > BigInt(MAXIMUM_ACCOUNTING_AMOUNT)) return 'size-limit-exceeded';
  if (after > BigInt(input.limit) && command.override === undefined) return 'capacity';
  return {
    held: hold,
    debited: 0n,
    reservation: {
      version: ACCOUNTING_VERSION,
      reservationId: command.reservationId,
      requestId: command.requestId,
      unit: command.unit,
      amount: command.amount,
      state: 'reserved',
      revision: 1,
      debit: '0',
    },
    decision: {
      state: 'reserved',
      revision: 1,
      debit: '0',
      released: '0',
      reservationOverrun: null,
      late: false,
    },
  };
}

/** Why a transition does not apply to the reservation the caller supplied. */
function transitionRefusal(
  input: Judged,
  command: Transition,
  reservation: AccountingReservation,
): AccountingRefusalReason | undefined {
  if (
    reservation.reservationId !== command.reservationId ||
    reservation.requestId !== command.requestId
  ) {
    return 'unknown-reservation';
  }
  if (command.action === 'settle' && !sameContent(command.unit, reservation.unit)) {
    return 'unit-mismatch';
  }
  if (command.expectedRevision !== reservation.revision) return 'stale-revision';
  if (!APPLIES_TO[input.policy][command.action].includes(reservation.state)) return 'invalid-state';
  const needsProof = REQUIRED_RECEIPTS[command.action] !== 'none';
  return needsProof && input.evidence !== 'verified-by-authority'
    ? 'unverified-evidence'
    : undefined;
}

/** The hold still counted against the budget, which a released reservation no longer has. */
function outstanding(reservation: AccountingReservation): bigint {
  return reservation.state === 'released' ? 0n : BigInt(reservation.amount);
}

function decisionFor(command: Transition, reservation: AccountingReservation): AccountingDecision {
  const next = { revision: reservation.revision + 1, reservationOverrun: null, late: false };
  if (command.action === 'mark-uncertain') {
    return { ...next, state: 'uncertain', debit: '0', released: '0' };
  }
  const held = outstanding(reservation);
  if (command.action === 'release') {
    return { ...next, state: 'released', debit: '0', released: held.toString() };
  }
  const debit = BigInt(command.debit);
  const reserved = BigInt(reservation.amount);
  return {
    ...next,
    state: 'settled',
    debit: command.debit,
    released: (debit >= held ? 0n : held - debit).toString(),
    // Measured against what was reserved, so usage after a release is judged the same way. It says
    // nothing about the budget's limit, which the caller compares with the returned balance.
    reservationOverrun: debit > reserved ? (debit - reserved).toString() : null,
    late: reservation.state === 'released',
  };
}

function transition(input: Judged, command: Transition): Verdict {
  const { reservation, balance } = input;
  if (reservation === null) return 'unknown-reservation';
  const reason = transitionRefusal(input, command, reservation);
  if (reason !== undefined) return reason;
  const hold = outstanding(reservation);
  if (hold > BigInt(balance.held)) return 'inconsistent-state';
  const decision = decisionFor(command, reservation);
  const held = command.action === 'mark-uncertain' ? 0n : -hold;
  const debited = BigInt(decision.debit);
  const total = BigInt(balance.held) + held + BigInt(balance.debited) + debited;
  if (total > BigInt(MAXIMUM_ACCOUNTING_AMOUNT)) return 'size-limit-exceeded';
  return {
    held,
    debited,
    decision,
    reservation: {
      ...reservation,
      state: decision.state,
      revision: decision.revision,
      debit: decision.debit,
    },
  };
}

function applied(input: AccountingInput, commit: Commit): AccountingResult {
  const { held, debited, reservation, decision } = commit;
  return {
    version: ACCOUNTING_VERSION,
    outcome: 'applied',
    requiredReceipt: requiredReceipt(input.command),
    change: { held: held.toString(), debited: debited.toString() },
    decision,
    balance: {
      held: (BigInt(input.balance.held) + held).toString(),
      debited: (BigInt(input.balance.debited) + debited).toString(),
    },
    reservation,
    receipt: { version: ACCOUNTING_VERSION, command: input.command, decision: { ...decision } },
  };
}

function decide(input: Judged): AccountingResult {
  const { command, reservation, priorReceipt } = input;
  // The budget's unit is checked first: a stored amount in another unit means nothing here.
  if (reservation !== null && !sameContent(reservation.unit, input.unit)) {
    return refused('unit-mismatch', requiredReceipt(command));
  }
  if (priorReceipt !== null) return replay(input, priorReceipt);
  const verdict =
    command.action === 'reserve' ? reserve(input, command) : transition(input, command);
  return typeof verdict === 'string'
    ? refused(verdict, requiredReceipt(command))
    : applied(input, verdict);
}

/**
 * Decides one command against the prior state the caller supplies.
 *
 * `reservation` is the stored reservation the command names, found by its request or reservation
 * identifier, or `null`. `priorReceipt` is the receipt stored under the command's
 * (`requestId`, `transitionId`), or `null`; it is not the reservation's latest receipt. The
 * input is copied before it is read, so it may be untrusted, but `policy`, `limit` and the stored
 * values must come from the caller, never from the request.
 *
 * `evidence` is the caller's verdict on the receipt or override the command carries.
 * `verified-by-authority` must mean the receipt attests this reservation, this unit and this exact
 * amount, not only that its reference is genuine: a host that authenticates the reference alone can
 * accept a request's `debit: "0"`, which returns the hold and charges nothing.
 */
export function applyReservationTransition(
  input: AccountingInput,
  evidence: AccountingEvidence,
): AccountingResult {
  const verdict = evidenceSchema.safeParse(evidence);
  const copy = copyAccountingData(input);
  if (!verdict.success || copy === undefined) return refused('invalid-input', 'none');
  const parsed = inputSchema.safeParse(copy.value);
  if (!parsed.success) {
    if (!isOnlyOversized(parsed.error)) return refused('invalid-input', 'none');
    // Every value has its declared type here, so a malformed amount can still be named first.
    const oversized = copy.value as AccountingInput;
    const reason = inputAmountProblem(oversized) ?? 'size-limit-exceeded';
    return refused(reason, requiredReceipt(oversized.command));
  }
  const problem = inputAmountProblem(parsed.data);
  return problem === undefined
    ? decide({ ...parsed.data, evidence: verdict.data })
    : refused(problem, requiredReceipt(parsed.data.command));
}
