import {
  applyReservationTransition,
  MAXIMUM_ACCOUNTING_AMOUNT,
  type AccountingCommand,
  type AccountingEvidence,
  type AccountingRefusalReason,
  type AccountingReservation,
} from '@lostgradient/backchannel/accounting';
import { sha256HexSync } from '@lostgradient/cryptography';
import { encodeStorageKeyComponent, textValueStore, type Storage } from '@lostgradient/storage';
import { z } from 'zod';

const identifier = z.string().min(1);
const quantity = z.string().regex(/^(?:0|[1-9][0-9]*)$/);
const unit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tokens') }),
  z.strictObject({
    kind: z.literal('currency'),
    code: z.string().regex(/^[A-Z]{3}$/),
    scale: z.int().nonnegative(),
  }),
]);
const budgetScope = z.strictObject({
  authority: identifier,
  budgetScope: identifier,
  unit,
  limit: quantity,
});
const override = z.strictObject({ actor: identifier, reason: identifier, evidenceRef: identifier });
const request = z.strictObject({
  reservationId: identifier,
  mediatorRequestId: identifier,
  transitionId: identifier,
  runRef: identifier,
  provider: identifier,
  model: identifier,
  actionDigest: z.string().regex(/^[a-f0-9]{64}$/),
  amount: quantity,
  override: override.optional(),
});
const transitionIdentity = {
  reservationId: identifier,
  mediatorRequestId: identifier,
  transitionId: identifier,
  expectedRevision: z.int().positive(),
};
const transition = z.discriminatedUnion('action', [
  z.strictObject({
    ...transitionIdentity,
    action: z.literal('mark-uncertain'),
    reconciliationRef: identifier,
  }),
  z.strictObject({
    ...transitionIdentity,
    action: z.literal('settle'),
    debit: quantity,
    authorityReceiptRef: identifier,
  }),
  z.strictObject({
    ...transitionIdentity,
    action: z.literal('release'),
    noChargeReceiptRef: identifier,
  }),
]);
const reservationState = z.enum(['reserved', 'uncertain', 'settled', 'released']);
const receipt = z.strictObject({
  version: z.literal(1),
  authority: identifier,
  budgetScope: identifier,
  reservationId: identifier,
  mediatorRequestId: identifier,
  transitionId: identifier,
  revision: z.int().positive(),
  state: reservationState,
  debit: quantity.optional(),
  released: quantity.optional(),
  override: override.optional(),
});
const reservation = z.strictObject({
  version: z.literal(1),
  request,
  dispatchClaimed: z.boolean(),
  receipts: z.array(z.strictObject({ command: z.union([request, transition]), receipt })).min(1),
});
const balance = z.strictObject({ version: z.literal(1), scope: budgetScope, allocated: quantity });

/** One authority's fixed capacity in a single exact unit. */
export type MediatedBudgetScope = z.infer<typeof budgetScope>;
/** A stable request for one budgeted dispatch, including an optional audited override. */
export type MediatedReservationRequest = z.infer<typeof request>;
/** Reconciliation work addressed to an exact reservation and expected revision. */
export type MediatedReservationTransition = z.infer<typeof transition>;
/** The committed outcome for a single reservation transition. */
export type MediatedReservationReceipt = z.infer<typeof receipt>;

/** The host owns policy and authenticates external receipts against the bound request and scope. */
export type MediatedBudgetOptions = {
  /** Storage used for atomic reservations. */
  storage: Storage;
  /** Authority and budget scope for reservations. */
  scope: MediatedBudgetScope;
  /** Authorizes a request to override the configured limit. */
  authorizeOverride?: (
    request: MediatedReservationRequest,
    scope: MediatedBudgetScope,
  ) => Promise<boolean>;
  /** Authenticate the reported result. No-charge evidence must also rule out a later dispatch. */
  verifyReceipt: (
    transition: Exclude<MediatedReservationTransition, { action: 'mark-uncertain' }>,
    request: MediatedReservationRequest,
    scope: MediatedBudgetScope,
  ) => Promise<boolean>;
};

type ReserveResult =
  | { outcome: 'committed' | 'replayed'; receipt: MediatedReservationReceipt }
  | { outcome: 'refused'; reason: 'capacity' | 'override' | 'canceled' };

const attempts = 12;

/*
 * The shared accounting rules of `@lostgradient/backchannel/accounting` judge every state and amount
 * here. The budget's own storage, identity, replay and host evidence checks stay in this file, so
 * the rules are never given a prior receipt, and see only what they can judge:
 *
 * - They bound an identifier's length and only compare it, so each is replaced by its digest.
 * - Operative compares units with the stored scope itself, and a stored currency scale may pass the
 *   rules' own bound, so every amount is presented in one placeholder unit.
 */
const digest = sha256HexSync;
const sharedUnit = { kind: 'tokens' } as const;

/** A saved reservation's request and the receipt that says where it stands. */
type Standing = {
  saved: MediatedReservationRequest;
  latest: MediatedReservationReceipt;
};

function sharedCommand(
  command: MediatedReservationRequest | MediatedReservationTransition,
): AccountingCommand {
  const identity = {
    reservationId: digest(command.reservationId),
    requestId: digest(command.mediatorRequestId),
    transitionId: digest(command.transitionId),
  };
  if (!('action' in command)) {
    const audit = command.override;
    return {
      ...identity,
      action: 'reserve',
      amount: command.amount,
      unit: sharedUnit,
      ...(audit === undefined
        ? {}
        : {
            override: {
              actor: digest(audit.actor),
              reason: digest(audit.reason),
              evidenceRef: digest(audit.evidenceRef),
            },
          }),
    };
  }
  // The rules stop one revision short of the last safe integer. No stored revision is near either,
  // so the largest expected revision stays what it is today: one that does not match.
  const expectedRevision = Math.min(command.expectedRevision, Number.MAX_SAFE_INTEGER - 1);
  if (command.action === 'mark-uncertain') {
    const reconciliationRef = digest(command.reconciliationRef);
    return { ...identity, action: command.action, expectedRevision, reconciliationRef };
  }
  if (command.action === 'release') {
    const noChargeReceiptRef = digest(command.noChargeReceiptRef);
    return { ...identity, action: command.action, expectedRevision, noChargeReceiptRef };
  }
  return {
    ...identity,
    action: command.action,
    expectedRevision,
    debit: command.debit,
    unit: sharedUnit,
    authorityReceiptRef: digest(command.authorityReceiptRef),
  };
}

function sharedReservation({ saved, latest }: Standing): AccountingReservation {
  return {
    version: 1,
    reservationId: digest(saved.reservationId),
    requestId: digest(saved.mediatorRequestId),
    unit: sharedUnit,
    amount: saved.amount,
    state: latest.state,
    revision: latest.revision,
    debit: latest.debit ?? '0',
  };
}

/**
 * Judge one command under the `terminal-release` policy. Operative stores one total, what is held
 * plus what was charged. No rule under that policy tells the two apart beyond their sum and the
 * hold being inside it, so the total is passed as held and the two returned totals are added again.
 */
function judge(
  command: MediatedReservationRequest | MediatedReservationTransition,
  standing: Standing | null,
  limit: string,
  allocated: string,
  evidence: AccountingEvidence,
) {
  const result = applyReservationTransition(
    {
      policy: 'terminal-release',
      // No total passes the rules' largest amount, so a greater limit admits the same requests.
      limit: limit.length > MAXIMUM_ACCOUNTING_AMOUNT.length ? MAXIMUM_ACCOUNTING_AMOUNT : limit,
      unit: sharedUnit,
      balance: { held: allocated, debited: '0' },
      reservation: standing === null ? null : sharedReservation(standing),
      priorReceipt: null,
      command: sharedCommand(command),
    },
    evidence,
  );
  if (result.outcome === 'applied') {
    const { held, debited } = result.balance;
    return { decision: result.decision, allocated: (BigInt(held) + BigInt(debited)).toString() };
  }
  // Without a prior receipt nothing is reported as replayed, so anything else is a refusal.
  return result.outcome === 'refused' ? result.reason : 'identity-conflict';
}

function refusal(reason: AccountingRefusalReason): Error {
  if (reason === 'stale-revision' || reason === 'invalid-state') {
    return new Error(
      'Mediated transition conflicts with the current reservation revision or state.',
    );
  }
  if (reason === 'size-limit-exceeded') {
    return new Error('Mediated budget amounts and totals are limited to 38 digits.');
  }
  if (reason === 'inconsistent-state') {
    return new Error(
      'Mediated budget storage is inconsistent: its stored total is smaller than a live hold. ' +
        'Nothing was written. Restore the budget from a consistent copy before reconciling.',
    );
  }
  return new Error(`Mediated budget accounting refused the command: ${reason}.`);
}

/** Create a budget whose reservations, balance changes and receipts commit atomically. */
export function createMediatedBudget(options: MediatedBudgetOptions) {
  const capabilities = options.storage.capabilities();
  if (
    (capabilities.persistence !== 'local' && capabilities.persistence !== 'remote') ||
    !capabilities.atomicBatch ||
    !capabilities.conditionalBatch ||
    capabilities.readAfterWrite !== 'linearizable' ||
    !options.storage.conditionalBatch
  ) {
    throw new TypeError(
      'Mediated budgets require persistent atomic conditional storage with linearizable reads.',
    );
  }
  const { authorizeOverride, verifyReceipt } = options;
  const store = textValueStore(options.storage, { disposeUnderlyingStorage: false });
  const scope = budgetScope.parse(options.scope);
  const prefix =
    'operative:mediated-budget:v1:' +
    [scope.authority, scope.budgetScope].map(encodeStorageKeyComponent).join(':');
  const balanceKey = prefix + ':balance';

  const requestKey = (id: string) => prefix + ':request:' + encodeStorageKeyComponent(id);

  function readBalance(raw: string | null) {
    if (raw === null) return '0';
    const stored = balance.parse(JSON.parse(raw));
    if (JSON.stringify(stored.scope) !== JSON.stringify(scope)) {
      throw new Error('Mediated budget scope, unit or limit conflicts with the stored budget.');
    }
    return stored.allocated;
  }

  function makeReceipt(
    command: Pick<
      MediatedReservationRequest,
      'reservationId' | 'mediatorRequestId' | 'transitionId'
    >,
    revision: number,
    state: z.infer<typeof reservationState>,
  ): MediatedReservationReceipt {
    return {
      version: 1,
      authority: scope.authority,
      budgetScope: scope.budgetScope,
      reservationId: command.reservationId,
      mediatorRequestId: command.mediatorRequestId,
      transitionId: command.transitionId,
      revision,
      state,
    };
  }

  /**
   * Whether the store still holds the total and the row a transition was judged from. A refusal
   * that depends on both may come from a commit between their two reads.
   */
  async function readsTheSame(key: string, raw: string | null, rawBalance: string | null) {
    // The order matters: the total first, and only then the row. A row is never removed and never
    // returns to an earlier value, so a row that still reads the same held that value when the total
    // was read, and the pair is a state the store really held. Row first, or both at once, lets the
    // row commit after it is read and the total return to its earlier value (a reservation made and
    // then released), which passes a torn pair.
    const totalAgain = await store.get(balanceKey);
    const rowAgain = await store.get(key);
    return totalAgain === rawBalance && rowAgain === raw;
  }

  async function reserve(
    input: MediatedReservationRequest,
    signal?: AbortSignal,
  ): Promise<ReserveResult> {
    const command = request.parse(input);
    const key = requestKey(command.mediatorRequestId);
    const reservationKey =
      prefix + ':reservation:' + encodeStorageKeyComponent(command.reservationId);
    for (let attempt = 0; attempt < attempts; attempt++) {
      const [raw, rawBalance, owner] = await Promise.all([
        store.get(key),
        store.get(balanceKey),
        store.get(reservationKey),
      ]);
      const allocated = readBalance(rawBalance);
      if (raw !== null) {
        if (rawBalance === null) continue;
        const saved = reservation.parse(JSON.parse(raw));
        if (JSON.stringify(saved.request) !== JSON.stringify(command)) {
          throw new Error('Mediated request identity conflicts with the stored reservation.');
        }
        return { outcome: 'replayed', receipt: saved.receipts[0]!.receipt };
      }
      if (owner === command.mediatorRequestId) continue;
      if (owner !== null) throw new Error('Mediated reservation identity is already in use.');
      if (signal?.aborted) return { outcome: 'refused', reason: 'canceled' };
      let verdict = judge(command, null, scope.limit, allocated, 'claimed-by-request');
      if (verdict === 'override-not-authorized') {
        if (!(await authorizeOverride?.(request.parse(command), budgetScope.parse(scope)))) {
          return { outcome: 'refused', reason: 'override' };
        }
        verdict = judge(command, null, scope.limit, allocated, 'verified-by-authority');
      }
      // A twin of this request, or another request under the same reservation id, may have committed
      // between the reads above. A row, its owner and its amount in the total commit together and are
      // never removed, so both still absent now means the total held neither. A twin that has appeared
      // is replayed by the next attempt, and another owner is refused by it.
      if (verdict === 'capacity' || verdict === 'size-limit-exceeded') {
        const [twin, holder] = await Promise.all([store.get(key), store.get(reservationKey)]);
        if (twin !== null || holder !== null) continue;
      }
      if (verdict === 'capacity') return { outcome: 'refused', reason: 'capacity' };
      if (typeof verdict === 'string') throw refusal(verdict);
      if (signal?.aborted) return { outcome: 'refused', reason: 'canceled' };
      const committed = makeReceipt(command, verdict.decision.revision, verdict.decision.state);
      if (command.override !== undefined) committed.override = command.override;
      const row = {
        version: 1,
        request: command,
        dispatchClaimed: false,
        receipts: [{ command, receipt: committed }],
      };
      if (
        await store.conditionalBatch(
          [
            { key, expectedValue: null },
            { key: reservationKey, expectedValue: null },
            { key: balanceKey, expectedValue: rawBalance },
          ],
          [
            { type: 'set', key, value: JSON.stringify(row) },
            { type: 'set', key: reservationKey, value: command.mediatorRequestId },
            {
              type: 'set',
              key: balanceKey,
              value: JSON.stringify({ version: 1, scope, allocated: verdict.allocated }),
            },
          ],
        )
      )
        return { outcome: 'committed', receipt: committed };
    }
    throw new Error('Mediated budget could not reserve capacity under contention.');
  }

  async function claimDispatch(input: MediatedReservationReceipt): Promise<boolean> {
    const committed = receipt.parse(input);
    if (
      committed.authority !== scope.authority ||
      committed.budgetScope !== scope.budgetScope ||
      committed.state !== 'reserved' ||
      committed.revision !== 1
    ) {
      return false;
    }
    const key = requestKey(committed.mediatorRequestId);
    const raw = await store.get(key);
    if (raw === null) return false;
    const saved = reservation.parse(JSON.parse(raw));
    if (
      saved.dispatchClaimed ||
      saved.receipts.length !== 1 ||
      saved.request.reservationId !== committed.reservationId ||
      saved.request.transitionId !== committed.transitionId
    )
      return false;
    saved.dispatchClaimed = true;
    return store.conditionalBatch(
      [{ key, expectedValue: raw }],
      [{ type: 'set', key, value: JSON.stringify(saved) }],
    );
  }

  async function reconcile(
    input: MediatedReservationTransition,
  ): Promise<MediatedReservationReceipt> {
    const command = transition.parse(input);
    const key = requestKey(command.mediatorRequestId);
    for (let attempt = 0; attempt < attempts; attempt++) {
      const [raw, rawBalance] = await Promise.all([store.get(key), store.get(balanceKey)]);
      const allocated = readBalance(rawBalance);
      if (raw === null) throw new Error('Mediated reservation is unavailable.');
      if (rawBalance === null) continue;
      const saved = reservation.parse(JSON.parse(raw));
      if (saved.request.reservationId !== command.reservationId)
        throw new Error('Mediated reservation is unavailable.');
      const prior = saved.receipts.find(
        (entry) => entry.receipt.transitionId === command.transitionId,
      );
      if (prior) {
        if (JSON.stringify(prior.command) !== JSON.stringify(command)) {
          throw new Error('Mediated transition identity conflicts with its committed receipt.');
        }
        return prior.receipt;
      }
      const standing = { saved: saved.request, latest: saved.receipts.at(-1)!.receipt };
      let verdict = judge(command, standing, scope.limit, allocated, 'claimed-by-request');
      if (verdict === 'unverified-evidence' && command.action !== 'mark-uncertain') {
        if (
          !(await verifyReceipt(
            structuredClone(command),
            request.parse(saved.request),
            budgetScope.parse(scope),
          ))
        ) {
          throw new Error('Mediated transition has no authorized receipt for this reservation.');
        }
        verdict = judge(command, standing, scope.limit, allocated, 'verified-by-authority');
      }
      // Both depend on the row and the total together, which were read apart.
      if (
        (verdict === 'inconsistent-state' || verdict === 'size-limit-exceeded') &&
        !(await readsTheSame(key, raw, rawBalance))
      )
        continue;
      if (typeof verdict === 'string') throw refusal(verdict);
      const { state, revision, debit, released } = verdict.decision;
      const committed = makeReceipt(command, revision, state);
      if (command.action !== 'mark-uncertain') Object.assign(committed, { debit, released });
      saved.receipts.push({ command, receipt: committed });
      if (
        await store.conditionalBatch(
          [
            { key, expectedValue: raw },
            { key: balanceKey, expectedValue: rawBalance },
          ],
          [
            { type: 'set', key, value: JSON.stringify(saved) },
            {
              type: 'set',
              key: balanceKey,
              value: JSON.stringify({ version: 1, scope, allocated: verdict.allocated }),
            },
          ],
        )
      )
        return committed;
    }
    throw new Error('Mediated budget could not reconcile under contention.');
  }

  return { reserve, claimDispatch, reconcile };
}

/** A shared budget that acquires capacity before dispatch and accepts authoritative reconciliation. */
export type MediatedBudget = ReturnType<typeof createMediatedBudget>;
