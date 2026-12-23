import { textValueStore, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { expect, test } from 'bun:test';

import {
  createMediatedBudget,
  type MediatedBudgetScope,
  type MediatedReservationRequest,
  type MediatedReservationTransition,
} from './mediated-budget';

// Every row of the outcome matrix, with the number of times the host was asked.

const revisionOrState = 'Mediated transition conflicts with the current reservation revision';
const unauthorized = 'no authorized receipt';

function database() {
  const path = createTemporaryPath('budget-matrix', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

function ledger(
  storage: Storage,
  answers: { override?: boolean; receipt?: boolean; onOverride?: () => void | Promise<void> } = {},
  scope: Partial<MediatedBudgetScope> = {},
) {
  const calls = { override: 0, receipt: 0 };
  const budget = createMediatedBudget({
    storage,
    scope: {
      authority: 'matrix',
      budgetScope: 'workspace',
      unit: { kind: 'tokens' },
      limit: '10',
      ...scope,
    },
    authorizeOverride: async () => {
      calls.override++;
      await answers.onOverride?.();
      return answers.override ?? true;
    },
    verifyReceipt: async () => {
      calls.receipt++;
      return answers.receipt ?? true;
    },
  });
  return { budget, calls };
}

async function rows(storage: Storage) {
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  const keys = (await store.list('operative:mediated-budget:v1:')).toSorted();
  return Promise.all(keys.map(async (key) => [key, (await store.get(key))!] as const));
}

async function allocated(storage: Storage): Promise<string | undefined> {
  const balance = (await rows(storage)).find(([key]) => key.endsWith(':balance'));
  return balance && (JSON.parse(balance[1]) as { allocated: string }).allocated;
}

const override = { actor: 'approver', reason: 'launch', evidenceRef: 'approval' };

function request(id: string, amount = '5', extra: Partial<MediatedReservationRequest> = {}) {
  return {
    reservationId: id,
    mediatorRequestId: 'request-' + id,
    transitionId: 'reserve',
    runRef: 'run',
    provider: 'provider',
    model: 'model',
    actionDigest: 'a'.repeat(64),
    amount,
    ...extra,
  };
}

function change(
  id: string,
  action: MediatedReservationTransition['action'],
  expectedRevision: number,
  extra: { transitionId?: string; debit?: string } = {},
): MediatedReservationTransition {
  const identity = {
    reservationId: id,
    mediatorRequestId: 'request-' + id,
    transitionId: extra.transitionId ?? action,
    expectedRevision,
  };
  if (action === 'mark-uncertain') return { ...identity, action, reconciliationRef: 'pending' };
  if (action === 'release') return { ...identity, action, noChargeReceiptRef: 'receipt' };
  return { ...identity, action, debit: extra.debit ?? '1', authorityReceiptRef: 'receipt' };
}

/** Runs one call that must write nothing. */
async function unwritten<Value>(storage: Storage, call: () => Promise<Value>): Promise<Value> {
  const before = await rows(storage);
  const value = await call();
  expect(await rows(storage)).toEqual(before);
  return value;
}

test('the same request again replays the first receipt without asking the host', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  const first = await budget.reserve(request('a', '50', { override }));
  if (first.outcome !== 'committed') throw new Error('Expected a commitment.');
  expect(calls.override).toBe(1);
  expect(await unwritten(storage, () => budget.reserve(request('a', '50', { override })))).toEqual({
    outcome: 'replayed',
    receipt: first.receipt,
  });
  const settled = await budget.reconcile(change('a', 'settle', 1));
  expect(await unwritten(storage, () => budget.reconcile(change('a', 'settle', 1)))).toEqual(
    settled,
  );
  expect(calls).toEqual({ override: 1, receipt: 1 });
});

test('a changed request or transition under the same identity throws without asking the host', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  await budget.reserve(request('a'));
  expect(
    await unwritten(storage, () =>
      throwingRejectionOf(budget.reserve(request('a', '6', { override }))),
    ),
  ).toThrow('Mediated request identity conflicts');
  await budget.reconcile(change('a', 'settle', 1));
  expect(
    await unwritten(storage, () =>
      throwingRejectionOf(budget.reconcile(change('a', 'settle', 1, { debit: '2' }))),
    ),
  ).toThrow('Mediated transition identity conflicts');
  expect(calls).toEqual({ override: 0, receipt: 1 });
});

test('a reservation identifier owned by another request throws without asking the host', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  await budget.reserve(request('a'));
  const second = request('a', '1', { mediatorRequestId: 'other', override });
  expect(await unwritten(storage, () => throwingRejectionOf(budget.reserve(second)))).toThrow(
    'already in use',
  );
  expect(calls.override).toBe(0);
});

test('a request over the limit without an override is refused without asking the host', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  expect(await unwritten(storage, () => budget.reserve(request('a', '11')))).toEqual({
    outcome: 'refused',
    reason: 'capacity',
  });
  expect(calls.override).toBe(0);
});

test('an override the host refuses is refused after asking once', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage, { override: false });
  expect(await unwritten(storage, () => budget.reserve(request('a', '1', { override })))).toEqual({
    outcome: 'refused',
    reason: 'override',
  });
  expect(calls.override).toBe(1);
});

test('an abort before the override check asks nothing and writes nothing', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  for (const proposed of [request('a', '1', { override }), request('b', '11')]) {
    expect(await unwritten(storage, () => budget.reserve(proposed, AbortSignal.abort()))).toEqual({
      outcome: 'refused',
      reason: 'canceled',
    });
  }
  expect(calls.override).toBe(0);
});

test('an abort during the override check writes nothing', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const abort = new AbortController();
  const { budget, calls } = ledger(storage, { onOverride: () => abort.abort() });
  expect(
    await unwritten(storage, () => budget.reserve(request('a', '11', { override }), abort.signal)),
  ).toEqual({ outcome: 'refused', reason: 'canceled' });
  expect(calls.override).toBe(1);
});

test('a transition the state or revision does not allow throws without asking the host', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  await budget.reserve(request('a', '1'));
  await budget.reserve(request('b', '1'));
  await budget.reserve(request('c', '1'));
  await budget.reconcile(change('a', 'mark-uncertain', 1));
  await budget.reconcile(change('b', 'settle', 1));
  await budget.reconcile(change('c', 'release', 1));
  calls.receipt = 0;
  const refused = [
    change('a', 'mark-uncertain', 2, { transitionId: 'again' }),
    change('a', 'settle', 1),
    change('a', 'release', 3),
    change('a', 'settle', Number.MAX_SAFE_INTEGER),
    ...(['b', 'c'] as const).flatMap((id) =>
      (['mark-uncertain', 'settle', 'release'] as const).map((action) =>
        change(id, action, 2, { transitionId: 'again-' + action }),
      ),
    ),
  ];
  for (const command of refused) {
    expect(await unwritten(storage, () => throwingRejectionOf(budget.reconcile(command)))).toThrow(
      revisionOrState,
    );
  }
  expect(calls.receipt).toBe(0);
});

test('a settle or release the host does not verify throws and keeps the hold', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage, { receipt: false });
  await budget.reserve(request('a'));
  for (const action of ['settle', 'release'] as const) {
    expect(
      await unwritten(storage, () => throwingRejectionOf(budget.reconcile(change('a', action, 1)))),
    ).toThrow(unauthorized);
  }
  expect(calls.receipt).toBe(2);
  expect(await allocated(storage)).toBe('5');
});

test('a settlement above the hold commits, releases nothing and may pass the limit', async () => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const { budget, calls } = ledger(storage);
  await budget.reserve(request('a'));
  expect(await budget.reconcile(change('a', 'settle', 1, { debit: '40' }))).toMatchObject({
    debit: '40',
    released: '0',
    state: 'settled',
  });
  expect(await allocated(storage)).toBe('40');
  expect(calls.receipt).toBe(1);
});

/** Lets another writer commit between this ledger's read and its first conditional write. */
class Interrupted extends BunSQLiteStorage {
  interrupt?: (() => Promise<unknown>) | undefined;

  override async conditionalBatch(...args: Parameters<BunSQLiteStorage['conditionalBatch']>) {
    const { interrupt } = this;
    this.interrupt = undefined;
    await interrupt?.();
    return super.conditionalBatch(...args);
  }
}

test('a reservation that loses its write is decided again from what it reads', async () => {
  using file = database();
  using storage = new Interrupted(file.path);
  const { budget, calls } = ledger(storage);
  const competitor = ledger(storage).budget;
  storage.interrupt = () => competitor.reserve(request('other', '8'));
  expect(await budget.reserve(request('a'))).toEqual({ outcome: 'refused', reason: 'capacity' });
  storage.interrupt = () => competitor.reserve(request('third', '2'));
  expect(await budget.reserve(request('b', '5', { override }))).toMatchObject({
    outcome: 'committed',
  });
  expect(calls.override).toBe(2);
  expect(await allocated(storage)).toBe('15');
});

test('a transition that loses its write is decided again from what it reads', async () => {
  using file = database();
  using storage = new Interrupted(file.path);
  const { budget, calls } = ledger(storage);
  const competitor = ledger(storage).budget;
  await budget.reserve(request('a'));
  await budget.reserve(request('b', '2'));
  // Another reservation settles: the hold still settles, from the new total, and is verified again.
  storage.interrupt = () => competitor.reconcile(change('b', 'settle', 1, { debit: '1' }));
  await budget.reconcile(change('a', 'mark-uncertain', 1));
  expect(await allocated(storage)).toBe('6');
  storage.interrupt = () => competitor.reconcile(change('a', 'release', 2));
  expect(await throwingRejectionOf(budget.reconcile(change('a', 'settle', 2)))).toThrow(
    revisionOrState,
  );
  expect(calls.receipt).toBe(1);
  expect(await allocated(storage)).toBe('1');
});
