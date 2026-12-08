import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { APPROVAL_BINDING_VERSION, createProcessLocalApprovalStateStore } from 'armorer';
import { expect, test } from 'bun:test';

import { createMediatedBudget, type MediatedBudgetOptions } from './mediated-budget';
import {
  createMediatedOperation,
  digestMediatedAction,
  type MediatedAction,
} from './mediated-operation';

const scope = {
  authority: 'provider-accounting',
  budgetScope: 'workspace',
  unit: { kind: 'tokens' },
  limit: '5',
} as const;

function database() {
  const path = createTemporaryPath('mediated-budget', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

test('fails early when the store would lose held capacity on a restart', () => {
  using storage = new MemoryStorage();
  expect(() => budgetFor(storage)).toThrow('persistent atomic conditional storage');
});

function action(operationId: string): MediatedAction {
  return {
    operationId,
    target: 'project/one',
    parameters: '{"quantity":2}',
    actionVersion: '1',
    provider: 'provider',
    model: 'model',
    approvalId: 'approval-' + operationId,
    context: {
      principalId: 'principal',
      tenantId: 'workspace',
      ownerId: 'owner',
      authorizationRevision: 'grants/1',
      capabilitiesRevision: 'capabilities/1',
      audience: 'tenant',
      agentId: 'agent',
      runId: 'run',
      toolboxRevision: 'tools/1',
      toolDefinitionRevision: 'tool/1',
      policyRevision: 'policy/1',
      approvalRevision: 'review/2',
    },
  };
}

function approval(bound: MediatedAction, expiresAt = 50) {
  return {
    approvalId: bound.approvalId,
    actionDigest: digestMediatedAction(bound),
    binding: {
      ...bound.context,
      version: APPROVAL_BINDING_VERSION,
      issuedAt: 0,
      expiresAt,
      nonce: bound.approvalId,
      replayScope: bound.context.tenantId,
    },
  };
}

function approvalAuthority() {
  const approvalState = createProcessLocalApprovalStateStore(() => 10);
  const issued = new Map<string, Promise<void>>();
  return {
    approvalState,
    async resolveApproval(proposed: MediatedAction) {
      const resolved = approval(proposed);
      const key = proposed.approvalId;
      let write = issued.get(key);
      if (!write) {
        write = approvalState.issue(resolved.binding);
        issued.set(key, write);
      }
      await write;
      return resolved;
    },
  };
}

function budgetFor(storage: Storage, options?: Partial<MediatedBudgetOptions>) {
  return createMediatedBudget({
    storage,
    scope,
    verifyReceipt: async (transition, request, budget) => {
      const ref =
        transition.action === 'settle'
          ? transition.authorityReceiptRef
          : transition.noChargeReceiptRef;
      return ref === [budget.authority, transition.action, request.reservationId].join('/');
    },
    ...options,
  });
}

function reservation(reservationId: string, amount = '5') {
  return { reservationId, transitionId: 'reserve', provider: 'provider', model: 'model', amount };
}

test('validates the exact approved action and the current authenticated authority before invoking the effect', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const bound = action('populate');
  const permitted = approval(bound);
  const effects: MediatedAction[] = [];
  let now = 10;
  const approvalState = createProcessLocalApprovalStateStore(() => now);
  await approvalState.issue(permitted.binding);
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => now,
    resolveApproval: async () => permitted,
    approvalState,
    dispatch: async (request) => effects.push(request),
  });
  for (const changed of [
    { ...bound, target: 'project/two' },
    { ...bound, parameters: '{"quantity":9}' },
    { ...bound, actionVersion: '2' },
    { ...bound, provider: 'another-provider' },
    { ...bound, operationId: 'another-effect' },
    { ...bound, context: { ...bound.context, approvalRevision: 'review/3' } },
    { ...bound, context: { ...bound.context, authorizationRevision: 'grants/2' } },
  ]) {
    expect(await operate(changed, reservation('r1'))).toEqual({
      outcome: 'refused',
      reason: 'approval',
    });
  }
  now = 50;
  expect(await operate(bound, reservation('r1'))).toEqual({
    outcome: 'refused',
    reason: 'approval',
  });
  expect(effects).toEqual([]);
  now = 11;
  expect(await operate(bound, reservation('r1'))).toMatchObject({
    outcome: 'dispatched',
    result: 1,
  });
  expect(effects).toEqual([bound]);
});

test('two hosts contend for one capacity and replay cannot dispatch or change the recorded request', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const effects: string[] = [];
  const authority = approvalAuthority();
  const host = () =>
    createMediatedOperation({
      budget: budgetFor(storage),
      now: () => 10,
      ...authority,
      dispatch: async (proposed) => effects.push(proposed.operationId),
    });
  const [left, right] = await Promise.all([
    host()(action('left'), reservation('l')),
    host()(action('right'), reservation('r')),
  ]);
  expect([left.outcome, right.outcome].toSorted()).toEqual(['dispatched', 'refused']);
  expect(effects).toHaveLength(1);
  const winning = left.outcome === 'dispatched' ? left : right;
  if (winning.outcome !== 'dispatched') throw new Error('Expected one admitted dispatch.');
  const same = action(winning.receipt.mediatorRequestId);
  const original = reservation(winning.receipt.reservationId);
  expect(await host()(same, original)).toEqual({ outcome: 'replayed', receipt: winning.receipt });
  expect(await throwingRejectionOf(host()(same, { ...original, amount: '4' }))).toThrow(
    'identity conflicts',
  );
  expect(
    await throwingRejectionOf(host()(same, { ...original, reservationId: 'replacement' })),
  ).toThrow('identity conflicts');
  expect(effects).toEqual([same.operationId]);
});

test('cancellation before dispatch leaves a hold until authoritative no-charge release', async () => {
  const committed = Promise.withResolvers<void>();
  const acknowledge = Promise.withResolvers<void>();
  class PausedCommit extends BunSQLiteStorage {
    override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
      const result = await super.conditionalBatch(...args);
      committed.resolve();
      await acknowledge.promise;
      return result;
    }
  }
  using fixture = database();
  using storage = new PausedCommit(fixture.path);
  const effects: string[] = [];
  const operate = createMediatedOperation({
    budget: budgetFor(storage),
    now: () => 10,
    ...approvalAuthority(),
    dispatch: async (proposed) => effects.push(proposed.operationId),
  });
  const abort = new AbortController();
  const attempt = operate(action('payment'), reservation('p'), abort.signal);
  await committed.promise;
  abort.abort('transport canceled');
  acknowledge.resolve();
  expect(await attempt).toMatchObject({ outcome: 'held', receipt: { revision: 1 } });
  expect(effects).toEqual([]);
  const resumed = budgetFor(storage);
  const identity = { reservationId: 'p', mediatorRequestId: 'payment' };
  expect(
    await resumed.reconcile({
      ...identity,
      expectedRevision: 1,
      transitionId: 'uncertain',
      action: 'mark-uncertain',
      reconciliationRef: 'pending-provider',
    }),
  ).toMatchObject({ state: 'uncertain', revision: 2 });
  expect(await operate(action('waiting'), reservation('w'))).toEqual({
    outcome: 'refused',
    reason: 'capacity',
  });
  expect(
    await throwingRejectionOf(
      resumed.reconcile({
        ...identity,
        action: 'release',
        expectedRevision: 2,
        transitionId: 'not-authorized',
        noChargeReceiptRef: 'transport canceled',
      }),
    ),
  ).toThrow('no authorized receipt');
  const release = {
    ...identity,
    expectedRevision: 2,
    transitionId: 'released',
    action: 'release',
    noChargeReceiptRef: 'provider-accounting/release/p',
  } as const;
  expect(await resumed.reconcile(release)).toMatchObject({
    debit: '0',
    released: '5',
    state: 'released',
  });
  expect(await operate(action('waiting'), reservation('w'))).toMatchObject({
    outcome: 'dispatched',
  });
  expect(effects).toEqual(['waiting']);
});

test('a committed release fences a dispatch waiting on its claim to commit', async () => {
  const claiming = Promise.withResolvers<void>();
  const resumeClaim = Promise.withResolvers<void>();
  class DelayedClaim extends BunSQLiteStorage {
    #writes = 0;

    override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
      if (++this.#writes === 2) {
        claiming.resolve();
        await resumeClaim.promise;
      }
      return super.conditionalBatch(...args);
    }
  }
  using fixture = database();
  using storage = new DelayedClaim(fixture.path);
  const budget = budgetFor(storage);
  let effects = 0;
  const operate = createMediatedOperation({
    budget,
    now: () => 10,
    ...approvalAuthority(),
    dispatch: async () => ++effects,
  });
  const pending = operate(action('payment'), reservation('p'));
  await claiming.promise;
  try {
    await budget.reconcile({
      action: 'release',
      mediatorRequestId: 'payment',
      reservationId: 'p',
      transitionId: 'released',
      expectedRevision: 1,
      noChargeReceiptRef: 'provider-accounting/release/p',
    });
    expect(await operate(action('another'), reservation('a'))).toMatchObject({
      outcome: 'dispatched',
    });
  } finally {
    resumeClaim.resolve();
  }
  expect(await pending).toMatchObject({ outcome: 'held', reason: 'reservation' });
  expect(effects).toBe(1);
});

test('the approval authority fences revocation that commits while a dispatch claim is in flight', async () => {
  const committed = Promise.withResolvers<void>();
  const acknowledge = Promise.withResolvers<void>();
  class DelayedAcknowledgment extends BunSQLiteStorage {
    #writes = 0;

    override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
      const result = await super.conditionalBatch(...args);
      if (++this.#writes === 2) {
        committed.resolve();
        await acknowledge.promise;
      }
      return result;
    }
  }
  using fixture = database();
  using storage = new DelayedAcknowledgment(fixture.path);
  const budget = budgetFor(storage);
  const proposed = action('payment');
  const staleDecision = approval(proposed);
  const approvalState = createProcessLocalApprovalStateStore(() => 10);
  await approvalState.issue(staleDecision.binding);
  let effects = 0;
  const operate = createMediatedOperation({
    budget,
    now: () => 10,
    resolveApproval: async () => staleDecision,
    approvalState,
    dispatch: async () => ++effects,
  });
  const pending = operate(proposed, reservation('p'));
  await committed.promise;
  try {
    await approvalState.revoke(staleDecision.binding);
  } finally {
    acknowledge.resolve();
  }
  expect(await pending).toMatchObject({ outcome: 'held', reason: 'approval' });
  expect(effects).toBe(0);
  expect(await approvalState.state(staleDecision.binding)).toBe('revoked');
});

test('settles an uncertain dispatched effect using a late receipt after the database reopens', async () => {
  using fixture = database();
  const committed = Promise.withResolvers<void>();
  const network = Promise.withResolvers<string>();
  const identity = { reservationId: 'p', mediatorRequestId: 'payment' };
  const authority = approvalAuthority();
  const makeOperation = (storage: Storage) =>
    createMediatedOperation({
      budget: budgetFor(storage),
      now: () => 10,
      ...authority,
      dispatch: () => {
        committed.resolve();
        return network.promise;
      },
    });
  {
    using storage = new BunSQLiteStorage(fixture.path);
    const abort = new AbortController();
    const pending = makeOperation(storage)(action('payment'), reservation('p'), abort.signal);
    const failed = pending.catch((error: unknown) => error);
    await committed.promise;
    abort.abort();
    network.reject(new Error('receipt lost'));
    expect(await failed).toMatchObject({ message: 'receipt lost' });
    expect(
      await budgetFor(storage).reconcile({
        ...identity,
        action: 'mark-uncertain',
        transitionId: 'uncertain',
        expectedRevision: 1,
        reconciliationRef: 'provider/pending',
      }),
    ).toMatchObject({ state: 'uncertain', revision: 2 });
  }
  using restarted = new BunSQLiteStorage(fixture.path);
  const resumed = budgetFor(restarted);
  const waiting = {
    ...reservation('next', '2'),
    mediatorRequestId: 'waiting',
    runRef: 'run',
    provider: 'provider',
    model: 'model',
    actionDigest: digestMediatedAction(action('waiting')),
  };
  expect(await makeOperation(restarted)(action('payment'), reservation('p'))).toMatchObject({
    outcome: 'replayed',
  });
  expect(await resumed.reserve(waiting)).toEqual({ outcome: 'refused', reason: 'capacity' });
  const settle = {
    ...identity,
    expectedRevision: 2,
    transitionId: 'settled',
    action: 'settle',
    debit: '3',
    authorityReceiptRef: 'provider-accounting/settle/p',
  } as const;
  const receipt = await resumed.reconcile(settle);
  expect(receipt).toMatchObject({ debit: '3', released: '2', state: 'settled', revision: 3 });
  expect(await budgetFor(restarted).reconcile(settle)).toEqual(receipt);
  expect(await throwingRejectionOf(resumed.reconcile({ ...settle, debit: '0' }))).toThrow(
    'identity conflicts',
  );
  expect(await resumed.reserve(waiting)).toMatchObject({ outcome: 'committed' });
  expect(
    await resumed.reserve({
      ...waiting,
      amount: '1',
      mediatorRequestId: 'over',
      reservationId: 'over',
    }),
  ).toEqual({ outcome: 'refused', reason: 'capacity' });
});

test('an authenticated no-charge release and a settlement race to one terminal receipt', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const initialized = budgetFor(storage);
  const record = {
    ...reservation('r'),
    provider: 'provider',
    model: 'model',
    mediatorRequestId: 'dispatch',
    runRef: 'run',
    actionDigest: digestMediatedAction(action('dispatch')),
  };
  expect(await initialized.reserve(record)).toMatchObject({ outcome: 'committed' });
  const release = {
    reservationId: 'r',
    mediatorRequestId: 'dispatch',
    expectedRevision: 1,
    transitionId: 'release',
    action: 'release',
    noChargeReceiptRef: 'provider-accounting/release/r',
  } as const;
  const settle = {
    reservationId: 'r',
    mediatorRequestId: 'dispatch',
    expectedRevision: 1,
    transitionId: 'settle',
    action: 'settle',
    debit: '1',
    authorityReceiptRef: 'provider-accounting/settle/r',
  } as const;
  const bothRead = Promise.withResolvers<void>();
  let authorized = 0;
  const racing = () =>
    budgetFor(storage, {
      verifyReceipt: async () => {
        authorized++;
        if (authorized === 2) bothRead.resolve();
        await bothRead.promise;
        return true;
      },
    });
  const [charge, refund] = await Promise.allSettled([
    racing().reconcile(settle),
    racing().reconcile(release),
  ]);
  expect([charge.status, refund.status].toSorted()).toEqual(['fulfilled', 'rejected']);
  if (refund.status === 'fulfilled') {
    expect(refund.value).toMatchObject({ state: 'released', debit: '0', released: '5' });
    expect(await initialized.reconcile(release)).toEqual(refund.value);
    expect(
      await initialized.reserve({
        ...record,
        mediatorRequestId: 'refund-confirmed',
        reservationId: 'after-refund',
      }),
    ).toMatchObject({ outcome: 'committed' });
  } else {
    expect(charge).toMatchObject({
      status: 'fulfilled',
      value: { state: 'settled', debit: '1', released: '4' },
    });
    expect(
      await initialized.reserve({
        ...record,
        mediatorRequestId: 'charge-confirmed',
        reservationId: 'after-charge',
      }),
    ).toEqual({ outcome: 'refused', reason: 'capacity' });
  }
});

test('audits authorized overrides and does not expose held capacity to an ordinary request', async () => {
  using fixture = database();
  using storage = new BunSQLiteStorage(fixture.path);
  const ledger = budgetFor(storage, {
    authorizeOverride: async (request) => request.override?.actor === 'approver',
  });
  const record = {
    ...reservation('r', '8'),
    provider: 'provider',
    model: 'model',
    mediatorRequestId: 'dispatch',
    runRef: 'run',
    actionDigest: digestMediatedAction(action('dispatch')),
  };
  expect(await ledger.reserve(record)).toEqual({ outcome: 'refused', reason: 'capacity' });
  const audit = { actor: 'viewer', reason: 'approved launch', evidenceRef: 'approval/7' };
  expect(await ledger.reserve({ ...record, override: audit })).toEqual({
    outcome: 'refused',
    reason: 'override',
  });
  const overridden = { ...record, override: { ...audit, actor: 'approver' } };
  const admitted = await ledger.reserve(overridden);
  expect(admitted).toMatchObject({
    outcome: 'committed',
    receipt: { override: overridden.override },
  });
  expect(await budgetFor(storage).reserve(overridden)).toMatchObject({
    outcome: 'replayed',
    receipt: { override: overridden.override },
  });
  expect(
    await ledger.reserve({
      ...record,
      amount: '1',
      reservationId: 'next',
      mediatorRequestId: 'ordinary',
    }),
  ).toEqual({ outcome: 'refused', reason: 'capacity' });
});
