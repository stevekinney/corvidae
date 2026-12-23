import { textValueStore, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { expect, test } from 'bun:test';

// Rows, receipts and results written by the version 1 implementation before it called the shared
// accounting rules. Never regenerate them from the current code: they are what a host has stored.
import recorded from './__fixtures__/mediated-budget-rows-v1.json';

import {
  createMediatedBudget,
  type MediatedBudgetScope,
  type MediatedReservationReceipt,
  type MediatedReservationRequest,
  type MediatedReservationTransition,
} from './mediated-budget';

type Recorded = (typeof recorded)[number];
type RecordedStep = Recorded['steps'][number];

function database() {
  const path = createTemporaryPath('budget-rows', '.sqlite');
  return { path, [Symbol.dispose]: () => removeTemporaryPath(path) };
}

function budgetFor(storage: Storage, scope: Recorded['scope']) {
  return createMediatedBudget({
    storage,
    scope: scope as MediatedBudgetScope,
    authorizeOverride: async () => true,
    verifyReceipt: async () => true,
  });
}

async function perform(storage: Storage, scope: Recorded['scope'], step: RecordedStep) {
  const budget = budgetFor(storage, scope);
  if (step.operation === 'reserve') return budget.reserve(step.input as MediatedReservationRequest);
  if (step.operation === 'claimDispatch') {
    return budget.claimDispatch(step.input as MediatedReservationReceipt);
  }
  return budget.reconcile(step.input as MediatedReservationTransition);
}

async function rows(storage: Storage) {
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  const keys = await store.list('operative:mediated-budget:v1:');
  return Promise.all(keys.toSorted().map(async (key) => [key, (await store.get(key))!]));
}

async function seed(storage: Storage, stored: RecordedStep['rows']) {
  const store = textValueStore(storage, { disposeUnderlyingStorage: false });
  for (const [key, value] of stored) await store.set(key!, value!);
}

/** A repeat of a committed reservation or transition returns its first receipt. */
function replayOf(step: RecordedStep): string {
  const result = JSON.parse(step.result) as { outcome?: string; receipt?: unknown };
  return step.operation === 'reserve'
    ? JSON.stringify({ outcome: 'replayed', receipt: result.receipt })
    : step.result;
}

const cases = recorded.map((entry) => [entry.name, entry] as const);

// A new write on an amount past 38 digits is refused, so that budget's recorded rows are only read.
const writable = cases.filter(([name]) => name !== 'stored-amount-past-38-digits');

test.each(writable)(
  'writes the recorded version 1 bytes for %s',
  async (_name, { scope, steps }) => {
    using file = database();
    using storage = new BunSQLiteStorage(file.path);
    for (const step of steps) {
      expect(JSON.stringify(await perform(storage, scope, step))).toBe(step.result);
      expect(await rows(storage)).toEqual(step.rows);
    }
  },
);

test.each(writable)('continues from the recorded rows of %s', async (_name, { scope, steps }) => {
  for (const [index, step] of steps.entries()) {
    if (index === 0) continue;
    using file = database();
    using storage = new BunSQLiteStorage(file.path);
    await seed(storage, steps[index - 1]!.rows);
    expect(JSON.stringify(await perform(storage, scope, step))).toBe(step.result);
    expect(await rows(storage)).toEqual(step.rows);
  }
});

test.each(cases)('replays every recorded receipt of %s', async (_name, { scope, steps }) => {
  using file = database();
  using storage = new BunSQLiteStorage(file.path);
  const final = steps.at(-1)!.rows;
  await seed(storage, final);
  for (const step of steps) {
    if (step.operation === 'claimDispatch') continue;
    expect(JSON.stringify(await perform(storage, scope, step))).toBe(replayOf(step));
  }
  expect(await rows(storage)).toEqual(final);
});
