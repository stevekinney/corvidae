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
    if (raw === null) return 0n;
    const stored = balance.parse(JSON.parse(raw));
    if (JSON.stringify(stored.scope) !== JSON.stringify(scope)) {
      throw new Error('Mediated budget scope, unit or limit conflicts with the stored budget.');
    }
    return BigInt(stored.allocated);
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
      if (
        command.override !== undefined &&
        !(await authorizeOverride?.(request.parse(command), budgetScope.parse(scope)))
      ) {
        return { outcome: 'refused', reason: 'override' };
      }
      const after = allocated + BigInt(command.amount);
      if (after > BigInt(scope.limit) && command.override === undefined) {
        return { outcome: 'refused', reason: 'capacity' };
      }
      if (signal?.aborted) return { outcome: 'refused', reason: 'canceled' };
      const committed = makeReceipt(command, 1, 'reserved');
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
              value: JSON.stringify({ version: 1, scope, allocated: after.toString() }),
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
      const latest = saved.receipts.at(-1)!.receipt;
      if (
        latest.revision !== command.expectedRevision ||
        latest.state === 'settled' ||
        latest.state === 'released' ||
        (latest.state === 'uncertain' && command.action === 'mark-uncertain')
      ) {
        throw new Error(
          'Mediated transition conflicts with the current reservation revision or state.',
        );
      }
      const revision = latest.revision + 1;
      const held = BigInt(saved.request.amount);
      let after = allocated;
      let committed: MediatedReservationReceipt;
      if (command.action === 'mark-uncertain') {
        committed = makeReceipt(command, revision, 'uncertain');
      } else {
        if (
          !(await verifyReceipt(
            structuredClone(command),
            request.parse(saved.request),
            budgetScope.parse(scope),
          ))
        ) {
          throw new Error('Mediated transition has no authorized receipt for this reservation.');
        }
        const debit = command.action === 'settle' ? BigInt(command.debit) : 0n;
        after = allocated - held + debit;
        committed = {
          ...makeReceipt(command, revision, command.action === 'settle' ? 'settled' : 'released'),
          debit: debit.toString(),
          released: (debit >= held ? 0n : held - debit).toString(),
        };
      }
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
              value: JSON.stringify({ version: 1, scope, allocated: after.toString() }),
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
